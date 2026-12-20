import { appendFileSync, mkdirSync, rmSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { NormalizedEvent } from '@shared/events';
import { TranscriptSource, type TranscriptSourceOptions } from '../../../src/main/core/transcript/source';
import { ofType, tempDir, waitFor } from './helpers';

/* ----------------------------------- line builders ----------------------------------- */

let uuidN = 0;
const iso = (at: number): string => new Date(at).toISOString();
const base = (sid: string, at: number) => ({
  parentUuid: null,
  isSidechain: false,
  userType: 'external',
  cwd: '/home/dev/proj',
  sessionId: sid,
  version: '2.1.347',
  gitBranch: 'main',
  entrypoint: 'cli',
  uuid: `u-${++uuidN}`,
  timestamp: iso(at)
});
const userLine = (sid: string, text: string, at: number): string =>
  JSON.stringify({ ...base(sid, at), type: 'user', permissionMode: 'default', message: { role: 'user', content: text } }) + '\n';
const usage = { input_tokens: 5, cache_creation_input_tokens: 10, cache_read_input_tokens: 100, output_tokens: 20 };
const assistantLine = (sid: string, msgId: string, block: object, stop: string, at: number): string =>
  JSON.stringify({
    ...base(sid, at),
    type: 'assistant',
    message: { model: 'claude-x', id: msgId, type: 'message', role: 'assistant', content: [block], stop_reason: stop, usage }
  }) + '\n';
const toolUseLine = (sid: string, id: string, name: string, at: number): string =>
  assistantLine(sid, `msg-${id}`, { type: 'tool_use', id, name, input: { command: 'ls' } }, 'tool_use', at);
const textEndLine = (sid: string, msgId: string, text: string, at: number): string =>
  assistantLine(sid, msgId, { type: 'text', text }, 'end_turn', at);
const thinkingEndLine = (sid: string, msgId: string, at: number): string =>
  assistantLine(sid, msgId, { type: 'thinking', thinking: 'hmm', signature: 'x' }, 'end_turn', at);
const snapshotLine = (): string => JSON.stringify({ type: 'file-history-snapshot', messageId: 'x', snapshot: {} }) + '\n';

/* -------------------------------------- harness -------------------------------------- */

const MIN = 60_000;
const HOUR = 3_600_000;
const SID = 'aaaaaaaa-0000-4000-8000-000000000001';
const SID2 = 'bbbbbbbb-0000-4000-8000-000000000002';
const cleanup: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn();
});

function setAge(path: string, ageMs: number): void {
  const t = new Date(Date.now() - ageMs);
  utimesSync(path, t, t);
}

function setup(opts: Partial<TranscriptSourceOptions> = {}) {
  const root = tempDir('ao-src-');
  const config = join(root, 'claude');
  const project = join(config, 'projects', '-home-dev-proj');
  mkdirSync(project, { recursive: true });
  const batches: NormalizedEvent[][] = [];
  const logs: string[] = [];
  const source = new TranscriptSource({
    configDirs: [config],
    sink: { emit: (e) => batches.push([e]), emitMany: (es) => batches.push([...es]) },
    historyHours: 24,
    activeWindowMinutes: 30,
    fastIntervalMs: 1_000_000,
    slowIntervalMs: 1_000_000,
    log: (m) => logs.push(m),
    ...opts
  });
  cleanup.push(async () => {
    await source.stop();
    rmSync(root, { recursive: true, force: true });
  });
  const all = (): NormalizedEvent[] => batches.flat();
  const take = (): NormalizedEvent[] => batches.splice(0).flat();
  return { root, config, project, source, batches, logs, all, take, main: (sid = SID) => join(project, `${sid}.jsonl`) };
}

/* --------------------------------------- tests --------------------------------------- */

describe('TranscriptSource', () => {
  it('initial load emits existing sessions as one historical batch and skips files beyond the history window', async () => {
    const s = setup();
    const t = Date.now() - 2 * HOUR;
    writeFileSync(s.main(), userLine(SID, 'Hello there', t) + toolUseLine(SID, 't1', 'Bash', t + 1000) + textEndLine(SID, 'm2', 'done', t + 2000));
    setAge(s.main(), 2 * HOUR);
    const old = join(s.project, 'cccccccc-0000-4000-8000-000000000003.jsonl');
    writeFileSync(old, userLine('cccccccc-0000-4000-8000-000000000003', 'ancient', Date.now() - 30 * HOUR));
    setAge(old, 30 * HOUR);
    writeFileSync(join(s.project, 'notes.txt'), 'ignored');

    expect(s.source.initialLoadDone).toBe(false);
    await s.source.start();
    expect(s.source.initialLoadDone).toBe(true);
    expect(s.batches).toHaveLength(1);
    const es = s.all();
    expect(es.every((e) => e.historical === true && e.source === 'transcript' && e.ref.sessionId === SID)).toBe(true);
    expect(es.every((e) => e.configDir === s.config)).toBe(true);
    // meta (cwd/branch/...), meta (firstPrompt), prompt, meta (model), ...
    expect(es.map((e) => e.type)).toEqual(['session.meta', 'session.meta', 'user.prompt', 'session.meta', 'tool.start', 'usage', 'assistant.text', 'usage', 'turn.end']);
    expect(ofType(es, 'session.meta')[0]).toMatchObject({ cwd: '/home/dev/proj', gitBranch: 'main', permissionMode: 'default' });
    expect(s.source.stats()).toEqual([{ path: s.config, exists: true, sessionCount: 1 }]);
    expect(s.source.trackedFiles()).toEqual([s.main()]);
  });

  it('streams appended lines as live events and growth without events as heartbeats', async () => {
    const s = setup();
    writeFileSync(s.main(), userLine(SID, 'go', Date.now() - 5000));
    await s.source.start();
    s.take();
    appendFileSync(s.main(), toolUseLine(SID, 'live1', 'Edit', Date.now()));
    await s.source.pollFast();
    let es = s.take();
    expect(ofType(es, 'tool.start')).toHaveLength(1);
    expect(es.some((e) => e.historical)).toBe(false);

    appendFileSync(s.main(), snapshotLine());
    await s.source.pollFast();
    es = s.take();
    expect(es.map((e) => e.type)).toEqual(['heartbeat']);

    // nothing changed: nothing emitted
    await s.source.pollFast();
    await s.source.pollSlow();
    expect(s.take()).toEqual([]);

    // a partial line is carried until it is complete
    const line = toolUseLine(SID, 'live2', 'Bash', Date.now());
    appendFileSync(s.main(), line.slice(0, 40));
    await s.source.pollFast();
    expect(s.take().map((e) => e.type)).toEqual(['heartbeat']);
    appendFileSync(s.main(), line.slice(40));
    await s.source.pollFast();
    expect(ofType(s.take(), 'tool.start').map((e) => e.toolUseId)).toEqual(['live2']);
  });

  it('flushes a deferred thinking-only end_turn after a quiet period', async () => {
    const s = setup({ pendingFlushMs: 0 });
    writeFileSync(s.main(), userLine(SID, 'go', Date.now() - 5000));
    await s.source.start();
    s.take();
    appendFileSync(s.main(), thinkingEndLine(SID, 'mt', Date.now()));
    await s.source.pollFast();
    expect(s.take().map((e) => e.type)).toEqual(['session.meta', 'assistant.thinking', 'usage']); // meta: model
    await s.source.pollFast();
    expect(ofType(s.take(), 'turn.end')).toMatchObject([{ reason: 'end_turn' }]);
  });

  it('discovers repeated additions with identical directory mtimes on the first fast tick', async () => {
    const stamp = new Date(Math.floor(Date.now() / 1000) * 1000);
    let now = stamp.getTime();
    const s = setup({ now: () => now });
    const projects = join(s.config, 'projects');
    const helpers = join(s.project, SID, 'subagents');
    const restoreTimes = () => {
      for (const path of [projects, s.project, helpers]) utimesSync(path, stamp, stamp);
    };
    mkdirSync(helpers, { recursive: true });
    writeFileSync(s.main(), userLine(SID, 'parent', now));
    restoreTimes();
    await s.source.start();
    s.take();

    for (const n of [1, 2]) {
      const project = join(projects, `-home-dev-new-${n}`);
      mkdirSync(project);
      writeFileSync(s.main(`local-${n}`), userLine(`local-${n}`, 'local', now));
      writeFileSync(join(project, `other-${n}.jsonl`), userLine(`other-${n}`, 'other', now));
      writeFileSync(join(helpers, `agent-help${n}.jsonl`), userLine(SID, 'task', now));
      restoreTimes();
      // The last write can share the prior scan's timestamp even when the next poll is much later.
      if (n === 2) now += 2000;
      await s.source.pollFast();
      const events = s.take();
      expect(ofType(events, 'user.prompt').map((e) => e.ref.sessionId).sort()).toEqual([`local-${n}`, `other-${n}`]);
      expect(ofType(events, 'session.meta').filter((e) => e.firstPrompt && e.ref.subagentId).map((e) => e.ref.subagentId))
        .toEqual([`help${n}`]);
    }
    await s.source.pollFast();
    expect(s.take()).toEqual([]);
    expect(s.logs).toEqual([]);
  });

  it('discovers new sessions, new project dirs and late subagent dirs on the fast tick', async () => {
    const s = setup();
    writeFileSync(s.main(), userLine(SID, 'parent', Date.now() - 2000));
    await s.source.start();
    s.take();

    // a new session file in a known project dir
    writeFileSync(s.main(SID2), userLine(SID2, 'second session', Date.now()));
    await s.source.pollFast();
    let es = s.take();
    expect(ofType(es, 'user.prompt')).toMatchObject([{ ref: { sessionId: SID2 }, text: 'second session' }]);
    expect(es.some((e) => e.historical)).toBe(false);

    // a brand new project dir
    const p2 = join(s.config, 'projects', '-home-dev-other');
    mkdirSync(p2);
    const sid3 = 'dddddddd-0000-4000-8000-000000000004';
    writeFileSync(join(p2, `${sid3}.jsonl`), userLine(sid3, 'other project', Date.now()));
    await s.source.pollFast();
    es = s.take();
    expect(ofType(es, 'user.prompt').map((e) => e.ref.sessionId)).toEqual([sid3]);
    expect(s.source.stats()[0]?.sessionCount).toBe(3);

    // a subagent dir created later for the hot parent session
    const sdir = join(s.project, SID, 'subagents');
    mkdirSync(sdir, { recursive: true });
    writeFileSync(
      join(sdir, 'agent-abc123.meta.json'),
      JSON.stringify({ agentType: 'Explore', description: 'Look around', toolUseId: 'toolu_parent' })
    );
    writeFileSync(join(sdir, 'agent-abc123.jsonl'), userLine(SID, 'sub task', Date.now()) + toolUseLine(SID, 'sub-t', 'Read', Date.now()));
    await s.source.pollFast();
    es = s.take();
    expect(es[0]).toMatchObject({
      type: 'subagent.meta',
      ref: { sessionId: SID, subagentId: 'abc123' },
      description: 'Look around',
      subagentType: 'Explore',
      parentToolUseId: 'toolu_parent'
    });
    expect(es[0]?.at).toBeLessThanOrEqual(es[1]?.at ?? 0);
    expect(es.every((e) => e.ref.subagentId === 'abc123')).toBe(true);
    expect(ofType(es, 'tool.start')).toHaveLength(1);

    // a second subagent file in the now known dir; then a meta change
    writeFileSync(join(sdir, 'agent-def456.jsonl'), userLine(SID, 'sub two', Date.now()));
    await s.source.pollFast();
    // (v0.3.0) a subagent's task is its first prompt, not a prompt the person typed
    const second = s.take();
    expect(ofType(second, 'session.meta').filter((e) => e.firstPrompt).map((e) => e.ref.subagentId)).toEqual(['def456']);
    expect(ofType(second, 'user.prompt')).toEqual([]);
    writeFileSync(
      join(sdir, 'agent-abc123.meta.json'),
      JSON.stringify({ agentType: 'Explore', description: 'Look around more', toolUseId: 'toolu_parent' })
    );
    const future = new Date(Date.now() + 5000);
    utimesSync(join(sdir, 'agent-abc123.meta.json'), future, future);
    await s.source.pollFast();
    expect(ofType(s.take(), 'subagent.meta')).toMatchObject([{ description: 'Look around more' }]);
    expect(s.logs).toEqual([]);
  });

  it('marks old content of newly discovered files as historical', async () => {
    const s = setup();
    await s.source.start();
    const old = Date.now() - 10 * MIN;
    writeFileSync(s.main(), userLine(SID, 'old prompt', old) + textEndLine(SID, 'm', 'old answer', old + 1000) + userLine(SID, 'fresh prompt', Date.now()));
    await s.source.pollSlow();
    const es = s.take();
    const prompts = ofType(es, 'user.prompt');
    expect(prompts.map((p) => [p.text, p.historical === true])).toEqual([
      ['old prompt', true],
      ['fresh prompt', false]
    ]);
  });

  it('re-reads a truncated/replaced file from the start', async () => {
    const s = setup();
    writeFileSync(s.main(), userLine(SID, 'first', Date.now() - 2000) + toolUseLine(SID, 'a', 'Read', Date.now() - 1000));
    await s.source.start();
    s.take();
    truncateSync(s.main(), 0);
    writeFileSync(s.main(), userLine(SID, 'rewritten', Date.now()));
    await s.source.pollFast();
    const es = s.take();
    expect(ofType(es, 'user.prompt').map((e) => e.text)).toEqual(['rewritten']);
    expect(es.some((e) => e.historical)).toBe(false);
  });

  it('forgets deleted files', async () => {
    const s = setup();
    writeFileSync(s.main(), userLine(SID, 'x', Date.now()));
    await s.source.start();
    rmSync(s.main());
    await s.source.pollSlow();
    expect(s.source.trackedFiles()).toEqual([]);
    expect(s.source.stats()[0]?.sessionCount).toBe(0);
  });

  it('handles missing config dirs and config dir changes', async () => {
    const s = setup();
    const missing = join(s.root, 'nope');
    await s.source.setConfigDirs([s.config, missing]);
    await s.source.start();
    expect(s.source.stats()).toEqual([
      { path: s.config, exists: true, sessionCount: 0 },
      { path: missing, exists: false, sessionCount: 0 }
    ]);

    // the missing dir appears later
    const p = join(missing, 'projects', '-x');
    mkdirSync(p, { recursive: true });
    writeFileSync(join(p, `${SID2}.jsonl`), userLine(SID2, 'late dir', Date.now()));
    await s.source.pollFast();
    expect(ofType(s.take(), 'user.prompt').map((e) => [e.text, e.configDir])).toEqual([['late dir', missing]]);

    // an added dir with existing content is loaded as history
    const extra = join(s.root, 'extra');
    const ep = join(extra, 'projects', '-y');
    mkdirSync(ep, { recursive: true });
    const sid = 'eeeeeeee-0000-4000-8000-000000000005';
    writeFileSync(join(ep, `${sid}.jsonl`), userLine(sid, 'extra', Date.now()));
    const res = await s.source.setConfigDirs([s.config, extra, `${s.config}/`]);
    expect(res).toEqual({ added: [extra], removed: [missing] });
    expect(s.source.configDirs()).toEqual([s.config, extra]);
    const es = s.take();
    expect(ofType(es, 'user.prompt')).toMatchObject([{ text: 'extra', historical: true, configDir: extra }]);
    expect(s.source.trackedFiles().some((f) => f.startsWith(missing))).toBe(false);
  });

  it('polls on its own timers once started', async () => {
    const s = setup({ fastIntervalMs: 30, slowIntervalMs: 200 });
    writeFileSync(s.main(), userLine(SID, 'x', Date.now()));
    await s.source.start();
    s.take();
    appendFileSync(s.main(), toolUseLine(SID, 'timer', 'Bash', Date.now()));
    await waitFor(() => s.all().some((e) => e.type === 'tool.start'));
    await s.source.stop();
    appendFileSync(s.main(), toolUseLine(SID, 'after-stop', 'Bash', Date.now()));
    s.take();
    await new Promise((r) => setTimeout(r, 100));
    expect(s.take()).toEqual([]);
  });

  it('parses the real sanitized fixture tree end to end', async () => {
    const s = setup();
    const { cpSync, readdirSync } = await import('node:fs');
    const { FIXTURES } = await import('./helpers');
    cpSync(join(FIXTURES, 'todo-and-subagent'), s.project, { recursive: true });
    for (const f of readdirSync(s.project, { recursive: true, withFileTypes: true })) {
      if (f.isFile()) setAge(join(f.parentPath, f.name), MIN);
    }
    await s.source.start();
    const es = s.all();
    const sub = es.filter((e) => e.ref.subagentId);
    expect(sub[0]).toMatchObject({ type: 'subagent.meta', parentToolUseId: 'toolu_agent_1', subagentType: 'Explore' });
    expect(es.filter((e) => !e.ref.subagentId).some((e) => e.type === 'tool.start' && e.name === 'Agent')).toBe(true);
    // the batch is ordered by time across files while keeping each file's order
    const mainIdx = es.findIndex((e) => e.type === 'tool.start' && e.name === 'Agent');
    expect(es.indexOf(sub[0] as NormalizedEvent)).toBeGreaterThan(mainIdx);
  });
});

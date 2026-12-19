import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentRef, NormalizedEvent, NormalizedEventBody, SourceKind } from '@shared/events';
import type { AgentsUpdate, FeedItem } from '@shared/types';
import { AgentRegistry, REGISTRY_TIMING, localMidnight, projectFromCwd } from '../../../src/main/core/model/registry';
import { EN_NAMES, ZH_NAMES, displayNameFor, hash32, uniqueDisplayName } from '../../../src/main/core/model/names';
import { FakeClock, parseFixture } from './helpers';

const T0 = Date.parse('2026-12-14T10:00:00.000Z');
const SEC = 1000;
const MIN = 60 * SEC;

interface Opts {
  source?: SourceKind;
  historical?: boolean;
  sub?: string;
  session?: string;
}

function setup(start = T0) {
  const clock = new FakeClock(start);
  const reg = new AgentRegistry({ now: clock.now, locale: 'en', timers: { setTimeout: () => 0, clearTimeout: () => {} } });
  const feed: FeedItem[] = [];
  reg.onFeed((f) => feed.push(f));
  const send = (body: NormalizedEventBody, o: Opts = {}): void => {
    const ref: AgentRef = { sessionId: o.session ?? 's1', ...(o.sub ? { subagentId: o.sub } : {}) };
    const e = { ...body, ref, at: clock.t, source: o.source ?? 'transcript' } as NormalizedEvent;
    if (o.historical) e.historical = true;
    reg.ingest(e);
  };
  const tick = (ms: number): void => {
    clock.advance(ms);
    reg.tick(clock.t);
  };
  const get = (id = 's1') => {
    const a = reg.get(id);
    if (!a) throw new Error(`no agent ${id}`);
    return a;
  };
  return { clock, reg, feed, send, tick, get, kinds: () => feed.map((f) => f.kind) };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('AgentRegistry: lifecycle', () => {
  it('working -> done -> idle -> resting -> offline -> revive', () => {
    const { send, tick, get, clock, feed, kinds, reg } = setup();
    reg.finishInitialLoad();
    send({ type: 'session.meta', cwd: '/home/dev/proj/', gitBranch: 'main', model: 'claude-x', permissionMode: 'default' });
    expect(get().status).toBe('idle');
    send({ type: 'user.prompt', text: 'Do the thing' });
    expect(get()).toMatchObject({ status: 'working', activity: 'thinking', lastPrompt: 'Do the thing', firstPrompt: 'Do the thing', turnStartedAt: T0 });
    expect(get().project).toEqual({ key: '/home/dev/proj', cwd: '/home/dev/proj', name: 'proj', gitBranch: 'main' });
    expect(get().counters.turns).toBe(1);

    clock.advance(2 * SEC);
    send({ type: 'assistant.thinking' });
    send({ type: 'tool.start', toolUseId: 't1', name: 'Edit', input: { file_path: '/home/dev/proj/src/App.tsx' } });
    expect(get()).toMatchObject({ status: 'working', activity: 'writing' });
    expect(get().currentTool).toMatchObject({ id: 't1', name: 'Edit', summary: '…/src/App.tsx', activity: 'writing' });
    clock.advance(1 * SEC);
    send({ type: 'tool.end', toolUseId: 't1', isError: false });
    expect(get()).toMatchObject({ status: 'working', activity: 'thinking' });
    expect(get().currentTool).toBeUndefined();
    send({ type: 'tool.start', toolUseId: 't2', name: 'Bash', input: { command: 'npm test' } });
    expect(get().activity).toBe('running');
    clock.advance(3 * SEC);
    send({ type: 'tool.end', toolUseId: 't2', isError: false });
    send({ type: 'assistant.text', text: '  All done.  ' });
    expect(get().lastText).toBe('All done.');
    send({ type: 'turn.end', reason: 'end_turn' });
    expect(get()).toMatchObject({ status: 'done', activity: 'none', statusSince: clock.t });
    expect(get().counters).toMatchObject({ toolCalls: 2, edits: 1, commands: 1, errors: 0, turns: 1 });
    const finished = feed.find((f) => f.kind === 'finished');
    expect(finished?.params).toMatchObject({ durationSec: 6 });

    tick(19 * SEC);
    expect(get().status).toBe('done');
    tick(1 * SEC);
    expect(get().status).toBe('idle');
    tick(5 * MIN - 20 * SEC);
    expect(get().status).toBe('resting');
    // an unseen delivery would keep the agent in the office: the user looks at it
    expect(get().delivery).toBeDefined();
    expect(reg.acknowledge('s1')).toEqual(['s1']);
    tick(25 * MIN - 1 * SEC);
    expect(get().status).toBe('resting');
    tick(1 * SEC);
    expect(get().status).toBe('offline');
    expect(kinds()).toContain('left');

    clock.advance(10 * MIN);
    send({ type: 'user.prompt', text: 'Back again' });
    expect(get().status).toBe('working');
    expect(get().counters.turns).toBe(2);
    expect(kinds().slice(-2)).toEqual(['arrived', 'prompt']);
  });

  it('turn.end(error) -> error until the next activity', () => {
    const { send, tick, get, feed, reg } = setup();
    reg.finishInitialLoad();
    send({ type: 'user.prompt', text: 'go' });
    send({ type: 'turn.end', reason: 'error', error: 'API Error: 529 overloaded' });
    expect(get().status).toBe('error');
    expect(get().counters.errors).toBe(1);
    expect(feed.at(-1)).toMatchObject({ kind: 'error', level: 'error', params: { message: 'API Error: 529 overloaded' } });
    tick(10 * MIN);
    expect(get().status).toBe('error');
    send({ type: 'user.prompt', text: 'retry' });
    expect(get().status).toBe('working');
  });

  it('lastError: set by turn.end(error), kept while error/offline, cleared by the next activity', () => {
    const { send, get, reg, tick } = setup();
    reg.finishInitialLoad();
    send({ type: 'user.prompt', text: 'go' });
    expect(get().lastError).toBeUndefined();
    send({ type: 'turn.end', reason: 'error', error: 'API Error: 529 {"type":"overloaded_error"}\n   retry later' });
    expect(get()).toMatchObject({ status: 'error', lastError: 'API Error: 529 {"type":"overloaded_error"} retry later' });
    tick(5 * MIN);
    expect(get().lastError).toContain('529');
    send({ type: 'assistant.thinking' });
    expect(get().status).toBe('working');
    expect(get().lastError).toBeUndefined();

    send({ type: 'turn.end', reason: 'error', error: 'x'.repeat(1000) });
    expect(get().lastError).toHaveLength(300);
    tick(31 * MIN);
    expect(get().status).toBe('offline');
    expect(get().lastError).toHaveLength(300); // going offline is not activity
    send({ type: 'user.prompt', text: 'again' });
    expect(get()).toMatchObject({ status: 'working' });
    expect(get().lastError).toBeUndefined();
    send({ type: 'turn.end', reason: 'end_turn' });
    expect(get().status).toBe('done');
    expect(get().lastError).toBeUndefined();
  });

  it('(v0.3.0) interrupted turns end as idle — neither "just finished" nor an error — without a finished feed item; short turns too', () => {
    const { send, clock, get, kinds, reg } = setup();
    reg.finishInitialLoad();
    send({ type: 'user.prompt', text: 'long one' });
    clock.advance(30 * SEC);
    send({ type: 'turn.end', reason: 'interrupted' });
    expect(get().status).toBe('idle');
    expect(get().counters.errors).toBe(0);
    expect(kinds()).not.toContain('error');
    // the history still says the turn ended
    expect(reg.timeline('s1').at(-1)).toMatchObject({ kind: 'status', status: 'done', text: 'done (interrupted)' });
    send({ type: 'user.prompt', text: 'quick' });
    clock.advance(2 * SEC);
    send({ type: 'turn.end', reason: 'end_turn' });
    expect(kinds().filter((k) => k === 'finished')).toHaveLength(0);
  });

  it('session.end -> offline with a left feed item', () => {
    const { send, get, kinds, reg } = setup();
    reg.finishInitialLoad();
    send({ type: 'user.prompt', text: 'x' });
    send({ type: 'session.end', reason: 'exit' });
    expect(get().status).toBe('offline');
    expect(kinds()).toEqual(['arrived', 'prompt', 'left']);
  });

  it('AskUserQuestion waits for the user (certain)', () => {
    const { send, get } = setup();
    send({ type: 'user.prompt', text: 'x' });
    send({ type: 'tool.start', toolUseId: 'q1', name: 'AskUserQuestion', input: { questions: [{ question: 'Which DB?' }] } });
    expect(get()).toMatchObject({ status: 'waiting', waiting: { reason: 'question', certain: true, message: 'Which DB?' } });
    send({ type: 'tool.end', toolUseId: 'q1', isError: false });
    expect(get().status).toBe('working');
    expect(get().waiting).toBeUndefined();
  });
});

describe('AgentRegistry: waiting', () => {
  function permissionCase(mode: string | undefined, tool: string, waitMs: number) {
    const s = setup();
    s.reg.finishInitialLoad();
    if (mode) s.send({ type: 'session.meta', permissionMode: mode });
    s.send({ type: 'user.prompt', text: 'x' });
    s.send({ type: 'tool.start', toolUseId: 'p1', name: tool, input: { command: 'rm -rf build' } });
    s.tick(waitMs);
    return s;
  }

  it('infers an uncertain permission wait after 8s in default mode', () => {
    const s = permissionCase('default', 'Bash', 7 * SEC);
    expect(s.get().status).toBe('working');
    s.tick(1 * SEC);
    expect(s.get()).toMatchObject({ status: 'waiting', waiting: { reason: 'permission', certain: false } });
    expect(s.get().waiting?.message).toContain('Bash');
    expect(s.feed.at(-1)).toMatchObject({ kind: 'waiting', level: 'warning', params: { reason: 'permission', tool: 'Bash', certain: 0 } });
    s.send({ type: 'tool.end', toolUseId: 'p1', isError: false });
    expect(s.get()).toMatchObject({ status: 'working', activity: 'thinking' });
    expect(s.get().waiting).toBeUndefined();
  });

  it('(WP9) a guessed wait enters the timeline marked uncertain; a confirmed one does not', () => {
    const s = permissionCase('default', 'Bash', 8 * SEC);
    const waits = () => s.reg.timeline('s1').filter((t) => t.kind === 'status' && t.status === 'waiting');
    expect(waits()).toHaveLength(1);
    expect(waits()[0]).toMatchObject({ status: 'waiting', uncertain: true });
    // the hook confirms it: a new, certain entry (the guess stays a guess in the history)
    s.send({ type: 'waiting', reason: 'permission', certain: true, message: 'Bash: rm' }, { source: 'hook' });
    expect(waits()).toHaveLength(2);
    expect(waits()[1]?.uncertain).toBeUndefined();
    expect(waits()[0]?.uncertain).toBe(true);

    // an uncertain `waiting` event (a source that only suspects it) is marked too
    const h = setup();
    h.reg.finishInitialLoad();
    h.send({ type: 'user.prompt', text: 'x' });
    h.send({ type: 'waiting', reason: 'input', certain: false }, { source: 'hook' });
    expect(h.reg.timeline('s1').filter((t) => t.status === 'waiting')).toEqual([expect.objectContaining({ uncertain: true })]);
    // other status entries carry no flag
    expect(h.reg.timeline('s1').filter((t) => t.status !== 'waiting').every((t) => t.uncertain === undefined)).toBe(true);
  });

  it('a PermissionRequest guess is a "?" wait without a notification; the dialog notice makes it certain; a late guess never downgrades it', () => {
    const s = setup();
    s.reg.finishInitialLoad();
    s.send({ type: 'user.prompt', text: 'x' });
    s.send({ type: 'tool.start', toolUseId: 'tp', name: 'Bash', input: { command: 'npm test' } }, { source: 'hook' });
    const waitFeeds = (): FeedItem[] => s.feed.filter((f) => f.kind === 'waiting');
    // another hook allows it without a dialog: only a guess, and the tool's end clears it before
    // the guess was ever announced (its feed item waits one reorder window)
    s.send({ type: 'waiting', reason: 'permission', certain: false }, { source: 'hook' });
    expect(s.get()).toMatchObject({ status: 'waiting', waiting: { reason: 'permission', certain: false } });
    expect(waitFeeds()).toHaveLength(0);
    s.tick(300);
    s.send({ type: 'tool.end', toolUseId: 'tp', isError: false }, { source: 'hook' });
    expect(s.get().status).toBe('working');
    s.tick(REGISTRY_TIMING.reorderWindowMs * 2);
    expect(waitFeeds()).toHaveLength(0);

    // a guess still standing after the window is announced, as a guess (never notified)
    s.send({ type: 'tool.start', toolUseId: 'tr', name: 'Bash', input: { command: 'npm run lint' } }, { source: 'hook' });
    const guessAt = s.clock.t;
    s.send({ type: 'waiting', reason: 'permission', certain: false, message: 'Bash: npm run lint' }, { source: 'hook' });
    s.tick(REGISTRY_TIMING.reorderWindowMs - 1);
    expect(waitFeeds()).toHaveLength(0);
    s.tick(1);
    expect(waitFeeds()).toEqual([expect.objectContaining({ at: guessAt, params: expect.objectContaining({ certain: 0, message: 'Bash: npm run lint' }) })]);
    s.send({ type: 'tool.end', toolUseId: 'tr', isError: false }, { source: 'hook' });
    s.feed.length = 0;

    // the dialog shows: Notification(permission_prompt) confirms, in either order; one feed
    // item, the certain one, and the guess arriving after it (async hooks race) keeps the
    // confirmed wait
    s.send({ type: 'tool.start', toolUseId: 'tq', name: 'Bash', input: { command: 'rm -rf build' } }, { source: 'hook' });
    s.send({ type: 'waiting', reason: 'permission', certain: false }, { source: 'hook' });
    s.send({ type: 'waiting', reason: 'permission', certain: true, message: 'Bash: rm' }, { source: 'hook' });
    s.send({ type: 'waiting', reason: 'permission', certain: false }, { source: 'hook' });
    expect(s.get().waiting).toMatchObject({ reason: 'permission', certain: true, message: 'Bash: rm' });
    s.tick(REGISTRY_TIMING.reorderWindowMs * 2);
    expect(waitFeeds()).toEqual([expect.objectContaining({ params: expect.objectContaining({ certain: 1 }) })]);
  });

  it('applies the per-mode rules', () => {
    expect(permissionCase(undefined, 'Write', 8 * SEC).get().status).toBe('waiting');
    expect(permissionCase('plan', 'mcp__github__create_issue', 8 * SEC).get().status).toBe('waiting');
    expect(permissionCase('default', 'Read', 60 * SEC).get().status).toBe('working');
    expect(permissionCase('bypassPermissions', 'Bash', 60 * SEC).get().status).toBe('working');
    expect(permissionCase('dontAsk', 'Bash', 60 * SEC).get().status).toBe('working');
    expect(permissionCase('acceptEdits', 'Edit', 60 * SEC).get().status).toBe('working');
    expect(permissionCase('acceptEdits', 'Bash', 8 * SEC).get().status).toBe('waiting');
    const auto = permissionCase('auto', 'Bash', 8 * SEC);
    expect(auto.get().status).toBe('working');
    auto.tick(REGISTRY_TIMING.autoModePermissionWaitMs - 8 * SEC);
    expect(auto.get().status).toBe('waiting');
  });

  it('subagents use the parent permission mode', () => {
    const s = setup();
    s.send({ type: 'session.meta', permissionMode: 'bypassPermissions' });
    s.send({ type: 'user.prompt', text: 'sub task' }, { sub: 'a1' });
    s.send({ type: 'tool.start', toolUseId: 'sb', name: 'Bash', input: {} }, { sub: 'a1' });
    s.tick(60 * SEC);
    expect(s.get('s1/a1').status).toBe('working');
  });

  it('file growth (heartbeat) resets the timer and clears an uncertain wait', () => {
    const s = permissionCase('default', 'Bash', 6 * SEC);
    s.send({ type: 'heartbeat' });
    s.tick(6 * SEC);
    expect(s.get().status).toBe('working');
    s.tick(2 * SEC);
    expect(s.get().status).toBe('waiting');
    s.send({ type: 'heartbeat' });
    expect(s.get().status).toBe('working');
  });

  it('is disabled for sessions that recently produced hook events', () => {
    const s = setup();
    s.send({ type: 'user.prompt', text: 'x' }, { source: 'hook' });
    s.send({ type: 'tool.start', toolUseId: 'h1', name: 'Bash', input: {} }, { source: 'hook' });
    s.tick(60 * SEC);
    expect(s.get().status).toBe('working');
    // 10+ minutes without hook events: heuristic is back
    s.tick(10 * MIN);
    s.send({ type: 'tool.start', toolUseId: 'h2', name: 'Bash', input: {} });
    s.tick(8 * SEC);
    expect(s.get().status).toBe('waiting');
  });

  it('a certain wait outlives the active window: offline after max(120 min, 4 × activeWindowMinutes)', () => {
    const s = setup();
    s.reg.finishInitialLoad();
    s.send({ type: 'user.prompt', text: 'x' }, { source: 'hook' });
    // (a quick call: a command would be "maybe running" after a minute, see below)
    s.send({ type: 'tool.start', toolUseId: 'b1', name: 'Edit', input: { file_path: '/w/a.txt', old_string: 'x', new_string: 'y' } }, { source: 'hook' });
    s.send({ type: 'waiting', reason: 'permission', certain: true, message: 'Edit: a.txt' }, { source: 'hook' });
    s.tick(30 * MIN);
    expect(s.get().status).toBe('waiting');
    s.tick(89 * MIN);
    expect(s.get()).toMatchObject({ status: 'waiting', waiting: { certain: true } });
    s.tick(1 * MIN);
    expect(s.get()).toMatchObject({ status: 'offline', statusSince: T0 + 120 * MIN });
    expect(s.kinds().at(-1)).toBe('left');

    // (v0.3.0) a command's request "maybe running" after a minute (docs/STATE-TABLE.md row
    // wait.long) keeps the seat as long: the dialog may still be open
    const r = setup();
    r.reg.finishInitialLoad();
    r.send({ type: 'user.prompt', text: 'x' }, { source: 'hook' });
    r.send({ type: 'tool.start', toolUseId: 'b1', name: 'Bash', input: { command: 'rm -rf build' } }, { source: 'hook' });
    r.send({ type: 'waiting', reason: 'permission', certain: true, message: 'Bash: rm -rf build' }, { source: 'hook' });
    r.tick(2 * MIN);
    expect(r.get()).toMatchObject({ status: 'working', unconfirmedSince: T0 + 1 * MIN });
    r.tick(117 * MIN);
    expect(r.get().status).toBe('working');
    r.tick(1 * MIN);
    expect(r.get()).toMatchObject({ status: 'offline', statusSince: T0 + 120 * MIN });

    // a longer active window scales it (4 × 60 min)
    const l = setup();
    l.reg.setThresholds({ activeWindowMinutes: 60 });
    l.reg.finishInitialLoad();
    l.send({ type: 'user.prompt', text: 'x' });
    l.send({ type: 'tool.start', toolUseId: 'q1', name: 'AskUserQuestion', input: { questions: [{ question: 'Which DB?' }] } });
    expect(l.get().waiting).toMatchObject({ reason: 'question', certain: true });
    l.tick(239 * MIN);
    expect(l.get().status).toBe('waiting');
    l.tick(1 * MIN);
    expect(l.get().status).toBe('offline');

    // heuristic (uncertain) waits still leave after activeWindowMinutes
    const u = setup();
    u.reg.finishInitialLoad();
    u.send({ type: 'user.prompt', text: 'x' });
    u.send({ type: 'tool.start', toolUseId: 'p1', name: 'Bash', input: { command: 'make' } });
    u.tick(8 * SEC);
    expect(u.get().waiting).toMatchObject({ certain: false });
    u.tick(30 * MIN - 8 * SEC);
    expect(u.get().status).toBe('offline');
  });

  it('certain waits are cleared by newer events or an explicit clear only', () => {
    const s = setup();
    s.reg.finishInitialLoad();
    s.send({ type: 'user.prompt', text: 'x' });
    s.clock.advance(5 * SEC);
    s.send({ type: 'tool.start', toolUseId: 'w1', name: 'Bash', input: {} }, { source: 'hook' });
    s.send({ type: 'waiting', reason: 'permission', certain: true, message: 'Bash: rm' }, { source: 'hook' });
    expect(s.get()).toMatchObject({ status: 'waiting', waiting: { certain: true } });
    expect(s.feed.at(-1)?.params).toMatchObject({ reason: 'permission', certain: 1 });
    // the transcript lags behind: an older record must not clear it
    s.reg.ingest({ type: 'assistant.thinking', ref: { sessionId: 's1' }, at: s.clock.t - 2 * SEC, source: 'transcript' });
    s.send({ type: 'heartbeat' });
    expect(s.get().status).toBe('waiting');
    s.clock.advance(3 * SEC);
    s.send({ type: 'tool.end', toolUseId: 'w1', isError: false }, { source: 'hook' });
    expect(s.get().status).toBe('working');

    s.send({ type: 'waiting', reason: 'permission', certain: true, message: 'Edit: src/a.ts' }, { source: 'hook' });
    expect(s.get().status).toBe('waiting');
    s.send({ type: 'waiting.cleared' }, { source: 'demo' });
    expect(s.get().status).toBe('working');
  });
});

describe('AgentRegistry: idempotency across sources', () => {
  it('ignores duplicate tool starts/ends, prompts within ±10s and repeated usage', () => {
    const { send, get, clock, feed } = setup();
    send({ type: 'user.prompt', text: 'same' }, { source: 'hook' });
    clock.advance(3 * SEC);
    send({ type: 'user.prompt', text: 'same' }, { source: 'transcript' });
    expect(get().counters.turns).toBe(1);
    send({ type: 'tool.start', toolUseId: 'x', name: 'Bash', input: {} }, { source: 'hook' });
    send({ type: 'tool.start', toolUseId: 'x', name: 'Bash', input: {} }, { source: 'transcript' });
    expect(get().counters.toolCalls).toBe(1);
    send({ type: 'tool.end', toolUseId: 'nope', isError: true });
    expect(get().counters.errors).toBe(0);
    send({ type: 'tool.end', toolUseId: 'x', isError: true });
    send({ type: 'tool.end', toolUseId: 'x', isError: true });
    expect(get().counters.errors).toBe(1);
    const u = { input: 10, output: 20, cacheRead: 30, cacheWrite: 40 };
    send({ type: 'usage', messageId: 'm1', usage: u });
    send({ type: 'usage', messageId: 'm1', usage: u }, { source: 'hook' });
    send({ type: 'usage', messageId: 'm2', usage: u });
    expect(get().usage).toEqual({ input: 20, output: 40, cacheRead: 60, cacheWrite: 80 });
    clock.advance(11 * SEC);
    send({ type: 'user.prompt', text: 'same' });
    expect(get().counters.turns).toBe(2);
    // live (non-historical) events give feed even before the initial load finished
    expect(feed.map((f) => f.kind)).toEqual(['arrived', 'prompt', 'prompt']);
  });

  it('never opens a tool whose end already came (async hooks: PostToolUse before PreToolUse), but records it once', () => {
    const { send, get, clock, reg } = setup();
    send({ type: 'user.prompt', text: 'go' }, { source: 'hook' });
    send({ type: 'tool.start', toolUseId: 'slow', name: 'Bash', input: { command: 'npm test' } }, { source: 'hook' });
    clock.advance(200);
    // a fast Read: its PostToolUse hook overtakes the PreToolUse hook
    send({ type: 'tool.end', toolUseId: 'fast', isError: false }, { source: 'hook' });
    send({ type: 'tool.start', toolUseId: 'fast', name: 'Read', input: { file_path: '/p/a.ts' } }, { source: 'hook' });
    expect(get().currentTool?.id).toBe('slow');
    expect(get().activity).toBe('running');
    // the transcript reports the same tool later: still ignored
    send({ type: 'tool.start', toolUseId: 'fast', name: 'Read', input: { file_path: '/p/a.ts' } });
    send({ type: 'tool.end', toolUseId: 'fast', isError: false });
    send({ type: 'tool.end', toolUseId: 'slow', isError: false }, { source: 'hook' });
    expect(get().currentTool).toBeUndefined();
    expect(get().activity).toBe('thinking'); // nothing left open
    // (WP9) recorded once as a finished call, exactly as if the events had come in order
    const fast = reg.timeline('s1').filter((t) => t.tool?.id === 'fast');
    expect(fast).toHaveLength(1);
    expect(fast[0]!.tool).toMatchObject({ name: 'Read', endedAt: expect.any(Number), isError: false });
    expect(get().counters.toolCalls).toBe(2);
    // a small per-agent memory: only the last 64 ended ids are kept
    for (let i = 0; i <= 64; i++) send({ type: 'tool.end', toolUseId: `gone-${i}`, isError: false }, { source: 'hook' });
    send({ type: 'tool.start', toolUseId: 'gone-64', name: 'Glob', input: {} }, { source: 'hook' });
    expect(get().currentTool).toBeUndefined();
    send({ type: 'tool.start', toolUseId: 'gone-0', name: 'Grep', input: {} }, { source: 'hook' });
    expect(get().currentTool?.id).toBe('gone-0'); // forgotten (evicted), so it opens
  });

  it('a second turn.end (hook Stop + transcript end_turn) produces one finished item', () => {
    const s = setup();
    s.reg.finishInitialLoad();
    s.send({ type: 'user.prompt', text: 'x' });
    s.clock.advance(10 * SEC);
    s.send({ type: 'turn.end', reason: 'stop_hook' }, { source: 'hook' });
    // the transcript poller reports the final text (written before the Stop hook) a moment later
    s.reg.ingest({ type: 'assistant.text', text: 'final words', ref: { sessionId: 's1' }, at: s.clock.t - 500, source: 'transcript' });
    s.reg.ingest({ type: 'turn.end', reason: 'end_turn', ref: { sessionId: 's1' }, at: s.clock.t - 500, source: 'transcript' });
    expect(s.get().status).toBe('done');
    expect(s.get().lastText).toBe('final words');
    expect(s.kinds().filter((k) => k === 'finished')).toHaveLength(1);
  });

  it('ignores stale prompts from re-read history', () => {
    const { send, get, clock, reg } = setup();
    send({ type: 'user.prompt', text: 'new' });
    reg.ingest({ type: 'user.prompt', text: 'old', ref: { sessionId: 's1' }, at: clock.t - 5 * MIN, source: 'transcript', historical: true });
    expect(get().lastPrompt).toBe('new');
    expect(get().counters.turns).toBe(1);
  });
});

describe('AgentRegistry: origin', () => {
  it('merges origins and never turns a demo agent into a real one; subagents inherit', () => {
    const { send, get } = setup();
    send({ type: 'user.prompt', text: 'x' });
    expect(get().origin).toBe('cli');
    send({ type: 'session.meta', origin: 'demo' });
    expect(get().origin).toBe('demo');
    send({ type: 'session.meta', cwd: '/x', origin: 'cli' });
    expect(get().origin).toBe('demo');
    send({ type: 'subagent.meta', description: 'helper' }, { sub: 'k1' });
    expect(get('s1/k1')).toMatchObject({ origin: 'demo', kind: 'subagent' });
  });

  it('hook and transcript events create cli agents; demo events demo agents', () => {
    const { send, get } = setup();
    send({ type: 'user.prompt', text: 'x' }, { source: 'hook', session: 'h1' });
    expect(get('h1').origin).toBe('cli');
    send({ type: 'user.prompt', text: 'x' }, { source: 'transcript', session: 't1' });
    expect(get('t1').origin).toBe('cli');
    send({ type: 'session.meta', origin: 'demo' }, { source: 'demo', session: 'd1' });
    expect(get('d1').origin).toBe('demo');
  });
});

describe('AgentRegistry: subagents', () => {
  it('links via meta parentToolUseId and names the child from the description', () => {
    const s = setup();
    s.reg.finishInitialLoad();
    s.send({ type: 'session.meta', cwd: '/home/dev/p' });
    s.send({ type: 'user.prompt', text: 'x' });
    s.send({ type: 'tool.start', toolUseId: 'ag1', name: 'Agent', input: { description: 'From tool input', subagent_type: 'Plan' } });
    s.send({ type: 'tool.start', toolUseId: 'ag2', name: 'Agent', input: { description: 'Second', subagent_type: 'Explore' } });
    s.clock.advance(1 * SEC);
    s.send({ type: 'subagent.meta', description: 'Explore the repo', subagentType: 'Explore', parentToolUseId: 'ag1' }, { sub: 'c1' });
    const c = s.get('s1/c1');
    expect(c).toMatchObject({ kind: 'subagent', parentId: 's1', subagentId: 'c1', title: 'Explore the repo', role: 'Explore', status: 'working' });
    expect(c.displayName).toBe(displayNameFor('s1/c1', 'en'));
    expect(c.project.cwd).toBe('/home/dev/p');
    const sub = s.feed.find((f) => f.kind === 'subagent');
    expect(sub).toMatchObject({ agentId: 's1', params: { child: c.displayName, description: 'Explore the repo' } });
    expect(s.reg.timeline('s1').some((t) => t.kind === 'subagent')).toBe(true);
    // the time-based fallback for another child picks the remaining delegation (ag2)
    s.send({ type: 'user.prompt', text: 'go' }, { sub: 'c2' });
    expect(s.get('s1/c2')).toMatchObject({ title: 'Second', role: 'Explore' });
  });

  it('falls back to pairing with the most recent unmatched Agent/Task call, also when the child appears first', () => {
    const s = setup();
    s.send({ type: 'user.prompt', text: 'x' });
    s.send({ type: 'tool.start', toolUseId: 'old', name: 'Task', input: { description: 'Old task', subagent_type: 'general' } });
    s.clock.advance(1 * SEC);
    s.send({ type: 'tool.start', toolUseId: 'new', name: 'Agent', input: { description: 'Newest task', subagent_type: 'Explore' } });
    s.clock.advance(1 * SEC);
    s.send({ type: 'user.prompt', text: 'child work' }, { sub: 'k' });
    expect(s.get('s1/k')).toMatchObject({ title: 'Newest task', role: 'Explore' });

    const t = setup();
    t.send({ type: 'user.prompt', text: 'x' }, { session: 'p' });
    t.send({ type: 'user.prompt', text: 'child first' }, { session: 'p', sub: 'z' });
    expect(t.get('p/z').title).toBeUndefined();
    t.send({ type: 'tool.start', toolUseId: 'late', name: 'Agent', input: { description: 'Late link', subagent_type: 'X' } }, { session: 'p' });
    expect(t.get('p/z')).toMatchObject({ title: 'Late link', role: 'X' });
  });

  it('goes offline 15s after its final turn.end without growth, and with its parent', () => {
    const s = setup();
    s.reg.finishInitialLoad();
    s.send({ type: 'user.prompt', text: 'x' });
    s.send({ type: 'subagent.meta', description: 'helper' }, { sub: 'a' });
    s.send({ type: 'user.prompt', text: 'task' }, { sub: 'a' });
    s.send({ type: 'turn.end', reason: 'end_turn' }, { sub: 'a' });
    expect(s.get('s1/a').status).toBe('done');
    s.tick(10 * SEC);
    s.send({ type: 'heartbeat' }, { sub: 'a' }); // growth delays the exit
    s.tick(14 * SEC);
    expect(s.get('s1/a').status).toBe('idle');
    s.tick(1 * SEC);
    expect(s.get('s1/a').status).toBe('offline');

    s.send({ type: 'subagent.meta', description: 'second' }, { sub: 'b' });
    s.send({ type: 'tool.start', toolUseId: 'bb', name: 'Read', input: {} }, { sub: 'b' });
    expect(s.get('s1/b').status).toBe('working');
    s.send({ type: 'session.end' });
    expect(s.get('s1').status).toBe('offline');
    expect(s.get('s1/b').status).toBe('offline');
  });
});

describe('AgentRegistry: historical load', () => {
  it('historical events produce no feed; finishInitialLoad applies thresholds silently', () => {
    const { reg, feed, clock } = setup(T0 + 3 * 3_600_000);
    const now = clock.t;
    const h = (sessionId: string, body: NormalizedEventBody, at: number): void =>
      reg.ingest({ ...body, ref: { sessionId }, at, source: 'transcript', historical: true } as NormalizedEvent);
    // interrupted 2 hours ago
    h('old', { type: 'user.prompt', text: 'a' }, now - 2 * 3_600_000 - MIN);
    h('old', { type: 'turn.end', reason: 'interrupted' }, now - 2 * 3_600_000);
    // finished normally 2 hours ago: the unseen delivery keeps it in the office
    h('held', { type: 'user.prompt', text: 'a2' }, now - 2 * 3_600_000 - MIN);
    h('held', { type: 'assistant.text', text: 'r' }, now - 2 * 3_600_000);
    h('held', { type: 'turn.end', reason: 'end_turn' }, now - 2 * 3_600_000);
    // done 1 minute ago
    h('recent', { type: 'user.prompt', text: 'b' }, now - 2 * MIN);
    h('recent', { type: 'turn.end', reason: 'end_turn' }, now - MIN);
    // done 10 minutes ago
    h('nap', { type: 'user.prompt', text: 'c' }, now - 11 * MIN);
    h('nap', { type: 'turn.end', reason: 'error', error: 'x' }, now - 10 * MIN);
    // still working (2s ago)
    h('busy', { type: 'user.prompt', text: 'd' }, now - 5 * SEC);
    h('busy', { type: 'tool.start', toolUseId: 'r', name: 'Read', input: {} }, now - 2 * SEC);
    // crashed mid-turn an hour ago
    h('crash', { type: 'user.prompt', text: 'e' }, now - 60 * MIN);
    h('ended', { type: 'user.prompt', text: 'f' }, now - 5 * MIN);
    h('ended', { type: 'session.end' }, now - 4 * MIN);
    // idle (no turn end) 6 minutes ago
    h('idle6', { type: 'session.meta', cwd: '/x' }, now - 6 * MIN);
    expect(feed).toEqual([]);
    reg.finishInitialLoad();
    const st = (id: string): string | undefined => reg.get(id)?.status;
    expect(st('old')).toBe('offline');
    expect(st('held')).toBe('resting');
    expect(reg.get('held')?.delivery).toMatchObject({ at: now - 2 * 3_600_000, durationSec: 60 });
    expect(st('recent')).toBe('idle');
    expect(st('nap')).toBe('error');
    expect(st('busy')).toBe('working');
    expect(st('crash')).toBe('offline');
    expect(st('ended')).toBe('offline');
    expect(st('idle6')).toBe('resting');
    expect(reg.get('old')?.statusSince).toBe(now - 2 * 3_600_000 + 30 * MIN);
    expect(feed).toEqual([]);
    // live ticks after the load don't replay catch-up transitions as feed
    reg.tick(now + SEC);
    expect(feed).toEqual([]);
  });
});

describe('AgentRegistry: stats', () => {
  it('counts statuses and today usage/tools/sessions, rolling over at local midnight', () => {
    const midnight = localMidnight(T0);
    const start = midnight + 24 * 3_600_000 - 5 * MIN; // 23:55 local
    const s = setup(start);
    const u = { input: 100, output: 50, cacheRead: 1000, cacheWrite: 10 };
    // yesterday's (before local midnight of `start`) events are not counted
    s.reg.ingest({ type: 'usage', messageId: 'y', usage: u, ref: { sessionId: 'y' }, at: localMidnight(start) - MIN, source: 'transcript' });
    s.reg.ingest({ type: 'user.prompt', text: 'y', ref: { sessionId: 'y' }, at: localMidnight(start) - MIN, source: 'transcript' });
    s.send({ type: 'user.prompt', text: 'x' });
    s.send({ type: 'tool.start', toolUseId: 'e', name: 'Edit', input: {} });
    s.send({ type: 'tool.start', toolUseId: 'b', name: 'Bash', input: {} });
    s.send({ type: 'tool.start', toolUseId: 'r', name: 'Read', input: {} });
    // (WP9) edits / commands count once they succeeded
    s.send({ type: 'tool.end', toolUseId: 'e', isError: false });
    s.send({ type: 'tool.end', toolUseId: 'b', isError: false });
    s.send({ type: 'usage', messageId: 'm', usage: u });
    s.send({ type: 'usage', messageId: 'm', usage: u });
    s.send({ type: 'user.prompt', text: 'z' }, { session: 's2' });
    s.send({ type: 'assistant.text', text: 'r' }, { session: 's2' });
    s.send({ type: 'turn.end', reason: 'end_turn' }, { session: 's2' });
    let st = s.reg.stats();
    expect(st).toMatchObject({ working: 2, waiting: 0, idle: 1, offline: 0, total: 3 }); // 'y' is still mid-turn
    expect(st.today).toEqual({ usage: u, toolCalls: 3, sessions: 2, edits: 1, commands: 1, deliveries: 1 });
    s.tick(6 * MIN); // past midnight
    st = s.reg.stats();
    expect(st.today).toEqual({ usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, toolCalls: 0, sessions: 0, edits: 0, commands: 0, deliveries: 0 });
    s.send({ type: 'tool.start', toolUseId: 'e2', name: 'Write', input: {} });
    expect(s.reg.stats().today).toMatchObject({ toolCalls: 1, edits: 0, sessions: 1 });
    s.send({ type: 'tool.end', toolUseId: 'e2', isError: false });
    expect(s.reg.stats().today).toMatchObject({ toolCalls: 1, edits: 1, sessions: 1 });
  });
});

describe('AgentRegistry: updates', () => {
  it('throttles to <=10Hz, coalesces changes and increments seq monotonically', () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const reg = new AgentRegistry({ locale: 'en' });
    const updates: AgentsUpdate[] = [];
    reg.onUpdate((u) => updates.push(u));
    for (let i = 0; i < 50; i++) {
      reg.ingest({ type: 'tool.start', toolUseId: `t${i}`, name: 'Read', input: {}, ref: { sessionId: `s${i % 3}` }, at: Date.now(), source: 'transcript' });
    }
    expect(updates).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(updates).toHaveLength(1);
    expect(updates[0]?.upserts?.map((a) => a.id).sort()).toEqual(['s0', 's1', 's2']);
    expect(updates[0]?.stats.total).toBe(3);
    // the next change waits for the 100ms window
    reg.ingest({ type: 'heartbeat', ref: { sessionId: 's0' }, at: Date.now(), source: 'transcript' });
    reg.ingest({ type: 'heartbeat', ref: { sessionId: 's1' }, at: Date.now(), source: 'transcript' });
    vi.advanceTimersByTime(50);
    expect(updates).toHaveLength(1);
    vi.advanceTimersByTime(50);
    expect(updates).toHaveLength(2);
    expect(updates[1]?.upserts?.map((a) => a.id).sort()).toEqual(['s0', 's1']);
    expect(updates.map((u) => u.seq)).toEqual([1, 2]);
    expect(reg.fullUpdate()).toMatchObject({ seq: 2 });
    expect(reg.fullUpdate().full).toHaveLength(3);
    reg.dispose();
  });

  it('removes offline agents older than historyHours (removed list)', () => {
    const s = setup();
    const updates: AgentsUpdate[] = [];
    s.reg.onUpdate((u) => updates.push(u));
    s.reg.finishInitialLoad();
    s.send({ type: 'user.prompt', text: 'x' });
    s.send({ type: 'session.end' });
    s.tick(23 * 3_600_000);
    expect(s.reg.get('s1')).toBeDefined();
    s.tick(1 * 3_600_000);
    expect(s.reg.get('s1')).toBeUndefined();
    s.reg.flushUpdates();
    expect(updates.at(-1)?.removed).toEqual(['s1']);
    expect(updates.at(-1)?.stats.total).toBe(0);
  });

  it('respects new thresholds', () => {
    const s = setup();
    s.reg.setThresholds({ doneHoldSeconds: 5, activeWindowMinutes: 1 });
    s.send({ type: 'user.prompt', text: 'x' });
    s.send({ type: 'turn.end', reason: 'interrupted' });
    s.tick(5 * SEC);
    expect(s.get().status).toBe('idle');
    s.tick(55 * SEC);
    expect(s.get().status).toBe('offline');
  });
});

describe('AgentRegistry: names, projects, timeline, feed', () => {
  it('names: generated per locale, nickname override', () => {
    const s = setup();
    s.send({ type: 'user.prompt', text: 'x' });
    expect(s.get().displayName).toBe(displayNameFor('s1', 'en'));
    expect(s.get().avatarSeed).toBe(hash32('s1'));
    s.reg.setLocale('zh-CN');
    expect(s.get().displayName).toBe(displayNameFor('s1', 'zh-CN'));
    s.reg.setNicknames({ s1: 'Boss' });
    expect(s.get().displayName).toBe('Boss');
    s.reg.setNicknames({});
    expect(s.get().displayName).toBe(displayNameFor('s1', 'zh-CN'));
  });

  it('name pools are big, distinct and deterministic', () => {
    expect(new Set(ZH_NAMES).size).toBeGreaterThanOrEqual(60);
    expect(new Set(EN_NAMES).size).toBeGreaterThanOrEqual(60);
    expect(ZH_NAMES).toContain('小橙');
    expect(EN_NAMES).toContain('Mochi');
    expect(displayNameFor('abc', 'en')).toBe(displayNameFor('abc', 'en'));
    expect(hash32('')).toBe(0x811c9dc5);
    expect(hash32('a')).toBe(0xe40c292c);
    const spread = new Set(Array.from({ length: 200 }, (_, i) => displayNameFor(`session-${i}`, 'zh-CN')));
    expect(spread.size).toBeGreaterThan(40);
  });

  it('projects: normalized keys', () => {
    expect(projectFromCwd('/a/b/')).toEqual({ key: '/a/b', cwd: '/a/b', name: 'b' });
    expect(projectFromCwd('C:\\Work\\Proj\\', 'win32')).toEqual({ key: 'c:\\work\\proj', cwd: 'C:\\Work\\Proj', name: 'Proj' });
    expect(projectFromCwd('c:/work/proj', 'win32').key).toBe('c:\\work\\proj'); // same project, either slash
    expect(projectFromCwd('D:\\', 'win32')).toMatchObject({ key: 'd:\\', name: 'D:' });
    expect(projectFromCwd('/')).toMatchObject({ key: '/', name: '/' });
  });

  it('timeline: ring buffer of 300 with tool end updates', () => {
    const s = setup();
    s.send({ type: 'user.prompt', text: 'x' });
    s.send({ type: 'tool.start', toolUseId: 'first', name: 'Bash', input: { command: 'ls' } });
    s.send({ type: 'tool.end', toolUseId: 'first', isError: true, preview: 'ls: cannot access' });
    const tl = s.reg.timeline('s1');
    const tool = tl.find((t) => t.kind === 'tool');
    expect(tool?.tool).toMatchObject({ id: 'first', isError: true });
    expect(tool?.text).toContain('cannot access');
    for (let i = 0; i < 400; i++) s.send({ type: 'tool.start', toolUseId: `t${i}`, name: 'Read', input: {} });
    const full = s.reg.timeline('s1');
    expect(full).toHaveLength(300);
    expect(full.at(-1)?.tool?.id).toBe('t399');
    expect(s.reg.timeline('missing')).toEqual([]);
  });

  it('feed: writing tool items throttled to one per agent per 5s; prompt text clipped', () => {
    const s = setup();
    s.reg.finishInitialLoad();
    s.send({ type: 'user.prompt', text: 'y'.repeat(300) });
    expect(String(s.feed.find((f) => f.kind === 'prompt')?.params?.text).length).toBeLessThanOrEqual(120);
    for (let i = 0; i < 5; i++) {
      s.send({ type: 'tool.start', toolUseId: `w${i}`, name: 'Edit', input: { file_path: `/p/f${i}.ts` } });
      s.send({ type: 'tool.start', toolUseId: `r${i}`, name: 'Read', input: {} });
      // (WP9) "edited X" only after the edit succeeded
      expect(s.feed.filter((f) => f.kind === 'tool')).toHaveLength(i === 0 ? 0 : 1);
      s.send({ type: 'tool.end', toolUseId: `w${i}`, isError: false });
      s.send({ type: 'tool.end', toolUseId: `r${i}`, isError: false });
      s.clock.advance(SEC);
    }
    s.clock.advance(5 * SEC);
    s.send({ type: 'tool.start', toolUseId: 'w9', name: 'Write', input: { file_path: '/p/new.ts' } });
    s.send({ type: 'tool.end', toolUseId: 'w9', isError: false });
    const tools = s.feed.filter((f) => f.kind === 'tool');
    expect(tools).toHaveLength(2);
    expect(tools[0]).toMatchObject({ params: { tool: 'Edit', summary: 'p/f0.ts', activity: 'writing' }, level: 'info' });
    for (const f of s.feed) {
      expect(f.agentName).toBe(displayNameFor('s1', 'en'));
      expect(typeof f.text).toBe('string');
      expect(f.text.length).toBeGreaterThan(0);
    }
  });

  it('real fixture: historical ingest builds a plausible snapshot', () => {
    const REAL = '33333333-3333-4333-8333-333333333333';
    const { events } = parseFixture('real-2.1.347-main.jsonl', { sessionId: REAL }, { historical: true });
    const last = Math.max(...events.map((e) => e.at));
    const s = setup(last + 10 * SEC);
    s.reg.ingestMany(events);
    s.reg.finishInitialLoad();
    const a = s.get(REAL);
    expect(s.feed).toEqual([]);
    expect(a.counters.toolCalls).toBeGreaterThan(50);
    expect(a.usage.output).toBeGreaterThan(1000);
    expect(a.title).toBeTruthy();
    expect(a.model).toBe('claude-opus-5-5');
    expect(a.entrypoint).toBe('cli');
    expect(a.project.cwd.startsWith('/home/dev/demo-project')).toBe(true);
  });
});

describe('AgentRegistry: unique generated names', () => {
  it('uniqueDisplayName probes the pool, then numbers', () => {
    const base = displayNameFor('x', 'en');
    expect(uniqueDisplayName('x', 'en', new Set())).toBe(base);
    const next = uniqueDisplayName('x', 'en', new Set([base]));
    expect(next).not.toBe(base);
    expect(EN_NAMES).toContain(next);
    expect(uniqueDisplayName('x', 'en', new Set(EN_NAMES))).toBe(`${base} 2`);
    expect(uniqueDisplayName('x', 'zh-CN', new Set(ZH_NAMES))).toBe(`${displayNameFor('x', 'zh-CN')}2`);
  });

  it('gives present agents distinct names, also after a locale change; nicknames are respected', () => {
    const s = setup();
    for (let i = 0; i < 60; i++) s.send({ type: 'user.prompt', text: 'x' }, { session: `sess-${i}` });
    const names = () => s.reg.list().map((a) => a.displayName);
    expect(new Set(names()).size).toBe(60);
    s.reg.setNicknames({ 'sess-0': displayNameFor('sess-1', 'zh-CN') });
    s.reg.setLocale('zh-CN');
    expect(new Set(names()).size).toBe(60);
    expect(names().every((n) => /[\u4e00-\u9fff]/.test(n))).toBe(true);
  });
});

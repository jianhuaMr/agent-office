/**
 * (v0.3.0) Prompt source classification, docs/STATE-TABLE.md §4: only a prompt typed by a person
 * is "the person asked". One test per source kind, with synthetic transcript lines in the shapes
 * Claude Code writes (see the sanitized real fixtures) run through the real parser, and hook
 * payloads through the real hook mapping.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { NormalizedEvent } from '@shared/events';
import { classifyPrompt, isHumanPrompt, type PromptKind } from '../../../src/main/core/transcript/promptKind';
import { createParseContext, growthSignal, lineCounts, parseLine } from '../../../src/main/core/transcript/parser';
import { mapHookInput } from '../../../src/main/linkage/hooks/mapping';
import { AgentRegistry } from '../../../src/main/core/model/registry';

const TS = '2026-12-14T10:00:00.000Z';

function record(extra: Record<string, unknown>, content: unknown): string {
  return JSON.stringify({
    parentUuid: null,
    isSidechain: false,
    userType: 'external',
    cwd: '/w/demo',
    sessionId: 'sess-pk',
    version: '2.1.0',
    entrypoint: 'cli',
    type: 'user',
    uuid: 'u-1',
    timestamp: TS,
    ...extra,
    message: { role: 'user', content }
  });
}

function parse(line: string, sub?: string): NormalizedEvent[] {
  const ctx = createParseContext(sub ? { sessionId: 'sess-pk', subagentId: sub } : { sessionId: 'sess-pk' });
  return parseLine(line, ctx);
}

/** Drop the `session.meta` the first record of a file carries for cwd / version / entrypoint. */
const signals = (es: NormalizedEvent[]): NormalizedEvent[] =>
  es.filter((e) => !(e.type === 'session.meta' && e.firstPrompt === undefined && e.title === undefined));

const prompts = (es: NormalizedEvent[]): string[] => es.flatMap((e) => (e.type === 'user.prompt' ? [e.text] : []));

describe('classifyPrompt: one kind per source', () => {
  const cases: [string, Parameters<typeof classifyPrompt>[0], PromptKind][] = [
    ['typed in a terminal (recorded origin)', { via: 'transcript', text: 'Placeholder task', originKind: 'human', promptSource: 'cli', turnOrigin: 'human' }, 'human'],
    ['typed, older versions without an origin', { via: 'transcript', text: 'Placeholder task' }, 'human'],
    ['typed in an SDK host', { via: 'transcript', text: 'Placeholder task', originKind: 'sdk' }, 'human'],
    ['queued while busy', { via: 'queued', text: 'Placeholder follow-up', commandMode: 'prompt' }, 'human'],
    ['hook, typed', { via: 'hook', text: 'Placeholder task', hookSource: 'user' }, 'human'],
    ['hook, SDK host (desktop app Code page)', { via: 'hook', text: 'Placeholder task', hookSource: 'sdk' }, 'human'],
    ['hook, no source (older Claude Code)', { via: 'hook', text: 'Placeholder task' }, 'human'],
    ['interruption marker', { via: 'transcript', text: '[Request interrupted by user for tool use]' }, 'interrupt'],
    ['text next to a tool result', { via: 'transcript', text: 'Placeholder note', withToolResult: true }, 'tool_result'],
    ['text a tool produced', { via: 'transcript', text: 'Placeholder skill text', isMeta: true, sourceToolUseId: 'toolu_x' }, 'tool_result'],
    ['system reminder', { via: 'transcript', text: '<system-reminder>placeholder</system-reminder>' }, 'injected'],
    ['meta record (hook output, slash command expansion)', { via: 'transcript', text: 'Placeholder expansion', isMeta: true }, 'injected'],
    ['local command output', { via: 'transcript', text: '<local-command-stdout>x</local-command-stdout>' }, 'injected'],
    ['caveat', { via: 'transcript', text: 'Caveat: placeholder' }, 'injected'],
    ['system prompt source', { via: 'transcript', text: 'Placeholder', promptSource: 'system' }, 'injected'],
    ['hook, system source', { via: 'hook', text: 'Placeholder', hookSource: 'system' }, 'injected'],
    ['slash command record', { via: 'transcript', text: '<command-name>/review</command-name>\n<command-message>review</command-message>' }, 'command'],
    ['bash mode', { via: 'transcript', text: '<bash-input>ls</bash-input>' }, 'command'],
    ['hook, slash command', { via: 'hook', text: '/review the diff' }, 'command'],
    ['queued bash command', { via: 'queued', text: 'ls', commandMode: 'bash' }, 'command'],
    ['subagent task (subagent file)', { via: 'transcript', text: 'Placeholder subtask', inSubagentFile: true }, 'sidechain'],
    ['subagent task (inline sidechain)', { via: 'transcript', text: 'Placeholder subtask', isSidechain: true }, 'sidechain'],
    ['compaction summary', { via: 'transcript', text: 'This session is being continued…', isCompactSummary: true, isVisibleInTranscriptOnly: true }, 'compaction'],
    ['background task notification', { via: 'transcript', text: '<task-notification>placeholder</task-notification>', originKind: 'task-notification', promptSource: 'system' }, 'automation'],
    ['another session (peer)', { via: 'transcript', text: 'Another session sent a message', originKind: 'peer', promptSource: 'system' }, 'automation'],
    ['queued task notification', { via: 'queued', text: '<task-notification>x</task-notification>', commandMode: 'task-notification' }, 'automation'],
    ['hook, loop wake-up', { via: 'hook', text: 'Placeholder', hookSource: 'loop_wakeup' }, 'automation'],
    ['hook, scheduled wake-up', { via: 'hook', text: 'Placeholder', hookSource: 'schedule_wakeup' }, 'automation'],
    ['hook, poll event', { via: 'hook', text: 'Placeholder', hookSource: 'poll_event' }, 'automation'],
    ['an origin we do not know', { via: 'transcript', text: 'Placeholder', originKind: 'brand-new-origin' }, 'unknown'],
    ['a hook source we do not know', { via: 'hook', text: 'Placeholder', hookSource: 'brand_new_source' }, 'unknown'],
    ['blank', { via: 'transcript', text: '   ' }, 'empty']
  ];
  for (const [name, signal, kind] of cases) {
    it(`${name} → ${kind}`, () => {
      expect(classifyPrompt(signal)).toBe(kind);
      expect(isHumanPrompt(classifyPrompt(signal))).toBe(kind === 'human');
    });
  }
});

describe('the parser emits a prompt only for the person (synthetic transcript lines)', () => {
  it('a typed prompt (recorded human origin) is a prompt', () => {
    expect(prompts(parse(record({ origin: { kind: 'human' }, promptSource: 'cli', turnOrigin: 'human' }, 'Placeholder task')))).toEqual(['Placeholder task']);
  });

  it('a tool result (with a text block) is not', () => {
    const es = parse(record({}, [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }, { type: 'text', text: 'Placeholder note' }]));
    expect(signals(es).map((e) => e.type)).toEqual(['tool.end']);
  });

  it('a hook / system injected message is not', () => {
    expect(prompts(parse(record({ isMeta: true }, '<system-reminder>placeholder</system-reminder>')))).toEqual([]);
    expect(prompts(parse(record({ isMeta: true, sourceToolUseID: 'toolu_1' }, [{ type: 'text', text: 'Placeholder skill text' }])))).toEqual([]);
  });

  it('a slash command and its expansion are not', () => {
    expect(prompts(parse(record({}, '<command-name>/review</command-name>\n<command-message>review</command-message>\n<command-args></command-args>')))).toEqual([]);
    expect(prompts(parse(record({ isMeta: true }, [{ type: 'text', text: 'Placeholder expanded command text' }])))).toEqual([]);
  });

  it("a subagent's task is not (it is kept as the subagent's first prompt)", () => {
    const es = parse(record({ isSidechain: true, agentId: 'a1' }, 'Placeholder subtask'), 'a1');
    expect(prompts(es)).toEqual([]);
    expect(signals(es)).toMatchObject([{ type: 'session.meta', firstPrompt: 'Placeholder subtask' }]);
    // an inline sidechain record in a main file does not even set the main agent's first prompt
    expect(parse(record({ isSidechain: true }, 'Placeholder subtask')).filter((e) => e.type === 'session.meta' && e.firstPrompt)).toEqual([]);
  });

  it('a compaction summary is not', () => {
    expect(prompts(parse(record({ isCompactSummary: true, isVisibleInTranscriptOnly: true }, 'This session is being continued from a previous conversation…')))).toEqual([]);
  });

  it('messages from scheduled / remote / other sources are not', () => {
    expect(prompts(parse(record({ origin: { kind: 'task-notification' }, promptSource: 'system', turnOrigin: 'task_notification' }, '<task-notification>placeholder</task-notification>')))).toEqual([]);
    expect(prompts(parse(record({ isMeta: true, origin: { kind: 'peer' }, promptSource: 'system', turnOrigin: 'peer' }, 'Placeholder message from another session')))).toEqual([]);
    expect(prompts(parse(record({ origin: { kind: 'brand-new-origin' } }, 'Placeholder')))).toEqual([]);
    const att = JSON.stringify({ type: 'attachment', timestamp: TS, attachment: { type: 'queued_command', prompt: 'Placeholder wake-up', commandMode: 'brand-new-mode' } });
    expect(prompts(parse(att))).toEqual([]);
  });

  it('one record is one prompt, however many text blocks it has', () => {
    const es = parse(record({}, [{ type: 'text', text: 'Placeholder part one' }, { type: 'image', source: {} }, { type: 'text', text: 'Placeholder part two' }]));
    expect(prompts(es)).toEqual(['Placeholder part one\n\nPlaceholder part two']);
  });

  it('context blocks the harness puts before the typed text are not part of the prompt', () => {
    const ctx = createParseContext({ sessionId: 'sess-pk' });
    const es = parseLine(
      record({ entrypoint: 'claude-vscode' }, [
        { type: 'text', text: '<ide_opened_file>The user opened the file /w/demo/src/a.ts in the IDE. This may or may not be related to the current task.</ide_opened_file>' },
        { type: 'text', text: '<ide_selection>The user selected the lines 1 to 2 from /w/demo/src/a.ts:\nplaceholder</ide_selection>' },
        { type: 'text', text: '<system-reminder>Placeholder reminder</system-reminder>' },
        { type: 'text', text: 'Placeholder typed request' }
      ]),
      ctx
    );
    expect(prompts(es)).toEqual(['Placeholder typed request']);
    expect(ctx.meta.firstPrompt).toBe('Placeholder typed request');
    // a record of context blocks only is no prompt of the person
    expect(prompts(parse(record({}, [{ type: 'text', text: '<ide_opened_file>The user opened the file /w/demo/b.ts in the IDE.</ide_opened_file>' }])))).toEqual([]);
    // a tag the person typed inside their text stays theirs
    expect(prompts(parse(record({}, [{ type: 'text', text: 'Explain <ide_selection> tags' }])))).toEqual(['Explain <ide_selection> tags']);
  });

  it('a line that only carries a non-human prompt reads as "alive" growth; unreadable lines as "unknown"', () => {
    const ctx = createParseContext({ sessionId: 'sess-pk' });
    let before = lineCounts(ctx);
    expect(signals(parseLine(record({ origin: { kind: 'task-notification' } }, '<task-notification>x</task-notification>'), ctx))).toEqual([]);
    expect(growthSignal(ctx, before)).toBe('alive');
    before = lineCounts(ctx);
    parseLine('{not json', ctx);
    parseLine(JSON.stringify({ type: 'brand-new-record', timestamp: TS }), ctx);
    expect(growthSignal(ctx, before)).toBe('unknown');
    before = lineCounts(ctx);
    parseLine(JSON.stringify({ type: 'brand-new-record', timestamp: TS }), ctx);
    parseLine(JSON.stringify({ type: 'last-prompt', timestamp: TS }), ctx);
    expect(growthSignal(ctx, before)).toBe('alive');
    // a prompt from a source we do not recognise is a signal we do not understand
    before = lineCounts(ctx);
    expect(signals(parseLine(record({ origin: { kind: 'brand-new-origin' } }, 'Placeholder'), ctx))).toEqual([]);
    expect(growthSignal(ctx, before)).toBe('unknown');
    before = lineCounts(ctx);
    parseLine(JSON.stringify({ type: 'attachment', timestamp: TS, attachment: { type: 'queued_command', prompt: 'Placeholder', commandMode: 'brand-new-mode' } }), ctx);
    expect(growthSignal(ctx, before)).toBe('unknown');
  });

  it('a hook prompt from a source we do not recognise is an "unknown" heartbeat', () => {
    const es = mapHookInput({ session_id: 'sess-pk', cwd: '/w/demo', hook_event_name: 'UserPromptSubmit', prompt: 'Placeholder', source: 'brand_new_source' }, Date.parse(TS));
    expect(es).toMatchObject([{ type: 'heartbeat', signal: 'unknown' }]);
    expect(es).toHaveLength(1);
  });
});

describe('a non-human prompt never starts a turn "from me" nor clears a wait', () => {
  const T0 = Date.parse(TS);
  function setup() {
    let now = T0;
    const reg = new AgentRegistry({ now: () => now, locale: 'en', timers: { setTimeout: () => 0, clearTimeout: () => {} } });
    reg.finishInitialLoad(now);
    const hook = (payload: Record<string, unknown>): void => reg.ingestMany(mapHookInput({ session_id: 'sess-pk', cwd: '/w/demo', ...payload }, now));
    return { reg, hook, advance: (ms: number) => (now += ms), get: () => reg.get('sess-pk')! };
  }

  it('hook wake-ups while the person is asked to approve: the wait stays, no turn is counted', () => {
    const s = setup();
    s.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Placeholder task', source: 'user' });
    s.hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'b1', tool_input: { command: 'make' } });
    s.hook({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' });
    s.advance(10_000);
    for (const source of ['loop_wakeup', 'schedule_wakeup', 'poll_event', 'system']) {
      s.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Placeholder wake-up', source });
      s.advance(5_000);
    }
    s.hook({ hook_event_name: 'UserPromptSubmit', prompt: '/compact' });
    expect(s.get()).toMatchObject({ status: 'waiting', waiting: { certain: true, reason: 'permission' }, lastPrompt: 'Placeholder task' });
    expect(s.get().counters.turns).toBe(1);
  });

  it('after the turn: a wake-up does not count as a new task; the automated turn that follows still shows as work', () => {
    const s = setup();
    s.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Placeholder task' });
    s.advance(5_000);
    s.hook({ hook_event_name: 'Stop' });
    s.advance(60_000);
    s.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Placeholder wake-up', source: 'schedule_wakeup' });
    expect(s.get().status).toBe('done');
    expect(s.get().counters.turns).toBe(1);
    s.advance(1_000);
    s.hook({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_use_id: 'r1', tool_input: { file_path: '/w/demo/a.ts' } });
    expect(s.get()).toMatchObject({ status: 'working', lastPrompt: 'Placeholder task' });
    expect(s.get().counters.turns).toBe(1);
  });
});

describe('docs/STATE-TABLE.md §4 says what classifyPrompt does', () => {
  const doc = readFileSync(fileURLToPath(new URL('../../../docs/STATE-TABLE.md', import.meta.url)), 'utf8');
  const row = (kind: string): string => doc.split('\n').find((l) => l.startsWith(`| \`${kind}\` |`)) ?? '';

  it('every queued command mode the automation row names as automated is classified so', () => {
    const text = row('automation');
    const sentence = text.slice(text.indexOf('排队命令'));
    const named = [...sentence.matchAll(/`([a-z][a-z_-]*)`/g)].map((m) => m[1] as string);
    const automated = named.slice(0, named.indexOf('prompt') < 0 ? named.length : named.indexOf('prompt'));
    expect(automated.length).toBeGreaterThan(0);
    for (const mode of automated) expect(classifyPrompt({ via: 'queued', text: 'x', commandMode: mode }), mode).toBe('automation');
    // and the modes it sends elsewhere
    expect(sentence).toMatch(/`prompt` 或缺省算 `human`，`bash` 算 `command`，其余算 `unknown`/);
    expect(classifyPrompt({ via: 'queued', text: 'x', commandMode: 'prompt' })).toBe('human');
    expect(classifyPrompt({ via: 'queued', text: 'x' })).toBe('human');
    expect(classifyPrompt({ via: 'queued', text: 'x', commandMode: 'bash' })).toBe('command');
    expect(classifyPrompt({ via: 'queued', text: 'x', commandMode: 'something-new' })).toBe('unknown');
    expect(row('command')).toContain('`commandMode` 为 `bash`');
  });
});

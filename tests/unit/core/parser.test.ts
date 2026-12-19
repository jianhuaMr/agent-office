import { describe, expect, it } from 'vitest';
import type { NormalizedEvent } from '@shared/events';
import {
  createParseContext,
  flushPending,
  isRealPromptText,
  parseLine,
  parseLine as parseLineRaw,
  toolResultPreview
} from '../../../src/main/core/transcript/parser';
import { fixtureLines, ofType, parseAll, parseFixture } from './helpers';

const S1 = '11111111-1111-4111-8111-111111111111';
const S2 = '22222222-2222-4222-8222-222222222222';
const REAL = '33333333-3333-4333-8333-333333333333';

const line = (o: Record<string, unknown>): string => JSON.stringify(o);
const asst = (id: string, block: Record<string, unknown>, stop: string | null, extra: Record<string, unknown> = {}): string =>
  line({
    type: 'assistant',
    timestamp: '2026-12-14T10:00:00.000Z',
    sessionId: 's',
    message: { id, model: 'claude-x', role: 'assistant', content: [block], stop_reason: stop, usage: { input_tokens: 1, output_tokens: 2 } },
    ...extra
  });
const user = (content: unknown, extra: Record<string, unknown> = {}): string =>
  line({ type: 'user', timestamp: '2026-12-14T10:00:01.000Z', sessionId: 's', message: { role: 'user', content }, ...extra });

describe('parser: basic-cli fixture', () => {
  const { events, ctx } = parseFixture('basic-cli.jsonl', { sessionId: S1 }, { configDir: '/cfg' });

  it('emits session meta once (on change) with the common fields', () => {
    const metas = ofType(events, 'session.meta');
    const withCwd = metas.filter((m) => m.cwd);
    expect(withCwd).toHaveLength(1);
    expect(withCwd[0]).toMatchObject({
      cwd: '/home/dev/demo-project',
      gitBranch: 'main',
      version: '2.1.347',
      entrypoint: 'cli',
      permissionMode: 'default'
    });
    expect(metas.find((m) => m.firstPrompt)?.firstPrompt).toBe('Fix the failing date parser test');
    expect(metas.find((m) => m.title)?.title).toBe('Fix date parser test');
    expect(metas.filter((m) => m.model).map((m) => m.model)).toEqual(['claude-opus-4-5']);
  });

  it('emits prompts, tools, results and turn ends in order', () => {
    expect(ofType(events, 'user.prompt').map((e) => e.text)).toEqual(['Fix the failing date parser test', 'Now also handle time zones']);
    expect(ofType(events, 'tool.start').map((e) => e.name)).toEqual(['Read', 'Edit', 'Bash', 'Read']);
    const ends = ofType(events, 'tool.end');
    expect(ends.map((e) => e.toolUseId)).toEqual(['toolu_basic_read', 'toolu_basic_edit', 'toolu_basic_bash', 'toolu_basic_read2']);
    expect(ends.map((e) => e.isError)).toEqual([false, false, false, true]);
    expect(ends[2]?.preview).toContain('PASS src/date/parse.test.ts');
    expect(ofType(events, 'turn.end').map((e) => e.reason)).toEqual(['end_turn', 'interrupted']);
    // the end_turn message has a thinking line and a text line: one turn.end, after the text
    const types = events.map((e) => e.type);
    expect(types.indexOf('turn.end')).toBeGreaterThan(types.indexOf('assistant.text'));
  });

  it('trims assistant text and tags every event', () => {
    expect(ofType(events, 'assistant.text').map((e) => e.text)).toEqual([
      'Fixed `parseDate` to honour the UTC offset; all 4 date tests pass.'
    ]);
    for (const e of events) {
      expect(e.ref).toEqual({ sessionId: S1 });
      expect(e.source).toBe('transcript');
      expect(e.configDir).toBe('/cfg');
      expect(Number.isFinite(e.at)).toBe(true);
    }
  });

  it('reports usage per line (registry dedupes by message id)', () => {
    const usage = ofType(events, 'usage');
    expect(usage.length).toBe(9);
    expect(new Set(usage.map((u) => u.messageId)).size).toBe(5);
    expect(usage[0]).toMatchObject({ messageId: 'msg_basic_01', usage: { input: 10, output: 120, cacheRead: 5000, cacheWrite: 2000 } });
  });

  it('ignores metadata records silently', () => {
    expect(ctx.malformed).toBe(0);
    expect(ctx.ignored).toBeGreaterThanOrEqual(5); // queue-operation x2, attachment, last-prompt, tools-used, stop hook summary
  });
});

describe('parser: todo-and-subagent fixture', () => {
  it('emits todos for TodoWrite and the Agent delegation', () => {
    const { events } = parseFixture(`todo-and-subagent/${S2}.jsonl`, { sessionId: S2 });
    const todos = ofType(events, 'todos');
    expect(todos).toHaveLength(2);
    expect(todos[0]?.todos).toEqual([
      { content: 'Collect merged PRs', status: 'in_progress', activeForm: 'Collecting merged PRs' },
      { content: 'Explore the changelog', status: 'pending', activeForm: 'Exploring the changelog' },
      { content: 'Write the release notes', status: 'pending', activeForm: 'Writing the release notes' }
    ]);
    expect(todos[1]?.todos.map((t) => t.status)).toEqual(['completed', 'completed', 'in_progress']);
    const agent = ofType(events, 'tool.start').find((e) => e.name === 'Agent');
    expect(agent?.toolUseId).toBe('toolu_agent_1');
    expect(agent?.input).toMatchObject({ description: 'Explore changelog', subagent_type: 'Explore' });
    expect(ofType(events, 'session.meta').find((m) => m.permissionMode)?.permissionMode).toBe('acceptEdits');
    expect(ofType(events, 'turn.end')).toHaveLength(1);
  });

  it('parses the subagent file with the subagent ref', () => {
    const ref = { sessionId: S2, subagentId: 'a1b2c3d4e5f6a7b8c' };
    const { events } = parseFixture(`todo-and-subagent/${S2}/subagents/agent-a1b2c3d4e5f6a7b8c.jsonl`, ref);
    expect(events.every((e) => e.ref.subagentId === 'a1b2c3d4e5f6a7b8c' && e.ref.sessionId === S2)).toBe(true);
    // (v0.3.0) the task the lead gave is the subagent's first prompt, not a prompt from the person
    expect(ofType(events, 'user.prompt')).toHaveLength(0);
    expect(ofType(events, 'session.meta').filter((m) => m.firstPrompt)).toHaveLength(1);
    expect(ofType(events, 'tool.start').map((e) => e.name)).toEqual(['Glob', 'Read']);
    expect(ofType(events, 'turn.end').map((e) => e.reason)).toEqual(['end_turn']);
  });
});

describe('parser: api-error fixture', () => {
  const { events } = parseFixture('api-error.jsonl', { sessionId: 's3' });
  it('turns the synthetic API error message into turn.end(error)', () => {
    const ends = ofType(events, 'turn.end');
    expect(ends).toHaveLength(1);
    expect(ends[0]?.reason).toBe('error');
    expect(ends[0]?.error).toMatch(/^API Error: 529/);
    expect(ofType(events, 'assistant.text')).toHaveLength(0);
  });
  it('treats api_error retry notices as heartbeats and ignores the synthetic model', () => {
    expect(ofType(events, 'heartbeat')).toHaveLength(2);
    expect(ofType(events, 'session.meta').filter((m) => m.model).map((m) => m.model)).toEqual(['claude-opus-4-5']);
    expect(ofType(events, 'usage').every((u) => u.model !== '<synthetic>')).toBe(true);
    expect(ofType(events, 'session.meta').find((m) => m.permissionMode)?.permissionMode).toBe('bypassPermissions');
  });
});

describe('parser: legacy-summary fixture', () => {
  const { events, ctx } = parseFixture('legacy-summary.jsonl', { sessionId: 's4' });
  it('applies title priority custom-title > ai-title > summary', () => {
    expect(ofType(events, 'session.meta').filter((m) => m.title).map((m) => m.title)).toEqual(['Refactor auth middleware', 'Auth refactor']);
  });
  it('filters harness-generated user text', () => {
    expect(ofType(events, 'user.prompt').map((e) => e.text)).toEqual([
      'Refactor the auth middleware to use async/await',
      'Add a unit test for the middleware'
    ]);
  });
  it('handles stop_reason null lines, turn_duration, compact boundaries and junk', () => {
    expect(ofType(events, 'tool.start').map((e) => e.name)).toEqual(['Read', 'MultiEdit']);
    expect(ofType(events, 'turn.end').map((e) => e.reason)).toEqual(['end_turn', 'end_turn', 'end_turn']);
    expect(ofType(events, 'heartbeat')).toHaveLength(1);
    expect(ctx.malformed).toBe(2);
    expect(ofType(events, 'session.meta').find((m) => m.version)?.version).toBe('1.0.98');
    expect(ofType(events, 'session.meta').filter((m) => m.permissionMode).map((m) => m.permissionMode)).toEqual(['default', 'plan']);
  });
});

describe('parser: permission-wait fixture', () => {
  it('ends on an open Bash tool_use without a turn end', () => {
    const { events } = parseFixture('permission-wait.jsonl', { sessionId: 's5' });
    const last = events.filter((e) => e.type !== 'usage').at(-1);
    expect(last).toMatchObject({ type: 'tool.start', name: 'Bash', toolUseId: 'toolu_perm_bash' });
    expect(ofType(events, 'turn.end')).toHaveLength(0);
  });
});

describe('parser: real sanitized 2.1.347 transcripts', () => {
  it('parses the main session with zero errors and plausible counts', () => {
    const lines = fixtureLines('real-2.1.347-main.jsonl');
    let toolUseBlocks = 0;
    for (const l of lines) {
      const o = JSON.parse(l) as { type: string; message?: { content?: { type?: string }[] } };
      if (o.type === 'assistant') toolUseBlocks += (o.message?.content ?? []).filter((b) => b.type === 'tool_use').length;
    }
    const { events, ctx } = parseAll(lines, { sessionId: REAL });
    expect(ctx.malformed).toBe(0);
    expect(ctx.lines).toBe(lines.length);
    const starts = ofType(events, 'tool.start');
    expect(starts.length).toBe(toolUseBlocks);
    expect(starts.length).toBeGreaterThan(50);
    const startIds = new Set(starts.map((e) => e.toolUseId));
    const ends = ofType(events, 'tool.end');
    expect(ends.length).toBeGreaterThan(50);
    expect(ends.filter((e) => startIds.has(e.toolUseId)).length / ends.length).toBeGreaterThan(0.95);
    const prompts = ofType(events, 'user.prompt');
    expect(prompts.length).toBeGreaterThanOrEqual(1);
    expect(prompts.length).toBeLessThan(10); // meta / peer / task notifications are filtered
    // (v0.3.0) exactly the one prompt recorded with a human origin; the system reminder, the other
    // session's message, the tool-made text and both task notifications are not the person asking
    expect(prompts).toHaveLength(1);
    expect(ctx.nonHumanPrompts).toBe(5);
    // every record type of this version is known (none is read as an unknown signal)
    expect(ctx.unknown).toBe(0);
    expect(ofType(events, 'turn.end').length).toBeGreaterThanOrEqual(2);
    expect(ofType(events, 'session.meta').some((m) => m.title)).toBe(true);
    expect(ofType(events, 'session.meta').find((m) => m.entrypoint)?.entrypoint).toBe('cli');
  });

  it('parses the real subagent transcript and detects its hand-back turn end', () => {
    const ref = { sessionId: REAL, subagentId: 'a0000000000000001' };
    const { events, ctx } = parseFixture('real-2.1.347-main/subagents/agent-a0000000000000001.jsonl', ref);
    expect(ctx.malformed).toBe(0);
    expect(ofType(events, 'user.prompt')).toHaveLength(0);
    expect(ofType(events, 'session.meta').filter((m) => m.firstPrompt)).toHaveLength(1);
    expect(ofType(events, 'tool.start').length).toBeGreaterThan(100);
    expect(ofType(events, 'tool.start').at(-1)?.name).toBe('SubagentHandback');
    expect(events.filter((e) => e.type !== 'usage').at(-1)).toMatchObject({ type: 'turn.end', reason: 'end_turn' });
  });
});

describe('parser: rules and edge cases', () => {
  const ctxOf = (): ReturnType<typeof createParseContext> => createParseContext({ sessionId: 's' });

  it('never throws on garbage', () => {
    const ctx = ctxOf();
    const junk = [
      '',
      '   ',
      'null',
      '[]',
      '42',
      '"str"',
      '{',
      '{"type":5}',
      '{"type":"user","message":5}',
      '{"type":"user","message":{"content":[null,1,"x",{"type":"tool_result"}]}}',
      '{"type":"assistant","message":{"content":"plain"}}',
      '{"type":"assistant","message":{"content":[{"type":"tool_use"}]}}',
      '{"type":"system"}',
      '{"type":"attachment","attachment":null}',
      '{"type":"ai-title","aiTitle":42}',
      '{"type":"whatever-new","x":1}',
      'x'.repeat(100_000)
    ];
    for (const l of junk) expect(() => parseLine(l, ctx)).not.toThrow();
    expect(ctx.malformed).toBe(7); // null, [], 42, "str", {, {"type":5} and the long junk line
  });

  it('defers turn.end of a thinking-only end_turn line until the message continues or is flushed', () => {
    const ctx = ctxOf();
    const parseLine = (l: string, c: typeof ctx): NormalizedEvent[] => parseLineRaw(l, c).filter((e) => e.type !== 'session.meta');
    const a = parseLine(asst('m1', { type: 'thinking', thinking: 'x' }, 'end_turn'), ctx);
    expect(a.map((e) => e.type)).toEqual(['assistant.thinking', 'usage']);
    // an interleaved attachment does not flush
    expect(parseLine(line({ type: 'attachment', timestamp: '2026-12-14T10:00:00.500Z', attachment: { type: 'x' } }), ctx)).toEqual([]);
    const b = parseLine(asst('m1', { type: 'text', text: 'done' }, 'end_turn'), ctx);
    expect(b.map((e) => e.type)).toEqual(['assistant.text', 'usage', 'turn.end']);
    // thinking-only message, then the file goes quiet
    parseLine(asst('m2', { type: 'thinking', thinking: 'x' }, 'end_turn'), ctx);
    expect(flushPending(ctx).map((e) => e.type)).toEqual(['turn.end']);
    expect(flushPending(ctx)).toEqual([]);
    // ... or the next conversation record arrives
    parseLine(asst('m3', { type: 'thinking', thinking: 'x' }, 'end_turn'), ctx);
    const c = parseLine(user('next prompt'), ctx);
    expect(c.map((e) => e.type)).toEqual(['turn.end', 'user.prompt']);
  });

  it('re-closes the turn when a late block of an already ended message arrives', () => {
    const ctx = ctxOf();
    parseLine(asst('m1', { type: 'thinking', thinking: 'x' }, 'end_turn'), ctx);
    parseLine(user('interrupting prompt'), ctx); // flushes turn.end for m1
    const late = parseLine(asst('m1', { type: 'text', text: 'late' }, 'end_turn'), ctx);
    expect(late.map((e) => e.type)).toEqual(['assistant.text', 'usage', 'turn.end']);
  });

  it('filters meta prompts and detects interrupts', () => {
    const ctx = ctxOf();
    const types = (l: string): string[] => parseLine(l, ctx).map((e) => e.type);
    expect(types(user('hello', { isMeta: true }))).toEqual([]);
    expect(types(user('<system-reminder>x</system-reminder>'))).toEqual([]);
    expect(types(user('<local-command-stderr>x</local-command-stderr>'))).toEqual([]);
    expect(types(user('summary', { isCompactSummary: true }))).toEqual([]);
    expect(types(user([{ type: 'text', text: 'Caveat: generated' }]))).toEqual([]);
    expect(types(user([{ type: 'tool_result', tool_use_id: 't1', content: 'x', is_error: true }, { type: 'text', text: '[Request interrupted by user for tool use]' }]))).toEqual([
      'tool.end',
      'turn.end'
    ]);
    const real = parseLine(user('a real prompt'), ctx);
    expect(real.map((e) => e.type)).toEqual(['session.meta', 'user.prompt']); // firstPrompt meta
    expect(isRealPromptText('  [Request interrupted by user]')).toBe(false);
    expect(isRealPromptText('<command-name>/x</command-name>')).toBe(false);
    expect(isRealPromptText('fix it')).toBe(true);
  });

  it('handles queued prompts, task notifications, synthetic messages and toolEndsTurn', () => {
    const ctx = ctxOf();
    const att = (a: Record<string, unknown>): NormalizedEvent[] =>
      parseLine(line({ type: 'attachment', timestamp: '2026-12-14T10:00:00.000Z', attachment: a }), ctx);
    expect(att({ type: 'queued_command', prompt: 'also update docs', commandMode: 'prompt' })).toMatchObject([{ type: 'user.prompt', text: 'also update docs' }]);
    expect(att({ type: 'queued_command', prompt: '<task-notification>x</task-notification>', commandMode: 'task-notification' })).toEqual([]);
    expect(att({ type: 'queued_command', prompt: 'from coordinator', isMeta: true })).toEqual([]);
    expect(parseLine(asst('syn', { type: 'text', text: 'No response requested.' }, 'stop_sequence', { message: undefined }), ctx).length).toBeGreaterThanOrEqual(0);
    const syn = parseLine(
      line({ type: 'assistant', timestamp: '2026-12-14T10:00:00.000Z', message: { id: 'syn2', model: '<synthetic>', content: [{ type: 'text', text: 'No response requested.' }], stop_reason: 'stop_sequence' } }),
      ctx
    );
    expect(syn).toEqual([]);
    const handback = parseLine(user([{ type: 'tool_result', tool_use_id: 'h1', content: 'ok' }], { toolEndsTurn: true, uuid: 'u-h1' }), ctx);
    expect(handback.map((e) => e.type)).toEqual(['tool.end', 'turn.end']);
    expect(parseLine(user([{ type: 'tool_result', tool_use_id: 'h1', content: 'ok' }], { toolEndsTurn: true, uuid: 'u-h1' }), ctx).map((e) => e.type)).toEqual(['tool.end']);
  });

  it('builds short tool result previews', () => {
    expect(toolResultPreview('a\n  b')).toBe('a b');
    expect(toolResultPreview('x'.repeat(500))).toHaveLength(200);
    expect(toolResultPreview([{ type: 'text', text: 'one' }, { type: 'image', source: {} }, { type: 'tool_reference', tool_name: 'Grep' }])).toBe('one [image] [Grep]');
    expect(toolResultPreview(undefined)).toBe('');
  });

  it('closes server tool calls from their in-message results', () => {
    const ctx = ctxOf();
    const es = parseLine(
      line({
        type: 'assistant',
        timestamp: '2026-12-14T10:00:00.000Z',
        message: { id: 'w1', content: [{ type: 'server_tool_use', id: 'srv1', name: 'web_search', input: { query: 'x' } }, { type: 'web_search_tool_result', tool_use_id: 'srv1', content: [] }], stop_reason: null }
      }),
      ctx
    );
    expect(es.map((e) => e.type)).toEqual(['tool.start', 'tool.end']);
  });

  it('uses the last timestamp (or fallbackAt) for records without one and marks historical events', () => {
    const ctx = createParseContext({ sessionId: 's' }, { historical: true, fallbackAt: 1234 });
    const t0 = parseLine(line({ type: 'ai-title', aiTitle: 'T' }), ctx);
    expect(t0[0]).toMatchObject({ at: 1234, historical: true, type: 'session.meta', title: 'T' });
    parseLine(user('p'), ctx);
    const t1 = parseLine(line({ type: 'custom-title', customTitle: 'C' }), ctx);
    expect(t1[0]?.at).toBe(Date.parse('2026-12-14T10:00:01.000Z'));
    // unchanged title -> no event
    expect(parseLine(line({ type: 'custom-title', customTitle: 'C' }), ctx)).toEqual([]);
  });
});

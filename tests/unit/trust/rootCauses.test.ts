/**
 * (WP9) One reproduction per root cause in docs/TRUST.md §1. Each of these failed before its fix
 * (see the delivery report for the fixing commits) and must keep passing.
 */
import { describe, expect, it } from 'vitest';
import { attentionOf } from '@shared/attention';
import type { AgentRef, NormalizedEvent, NormalizedEventBody, SourceKind } from '@shared/events';
import type { FeedItem } from '@shared/types';
import { AgentRegistry } from '../../../src/main/core/model/registry';
import { createParseContext, parseLine } from '../../../src/main/core/transcript/parser';
import { FakeClock } from '../core/helpers';

const T0 = Date.parse('2026-12-14T10:00:00.000Z');
const SEC = 1000;
const MIN = 60 * SEC;

function setup() {
  const clock = new FakeClock(T0);
  const reg = new AgentRegistry({ now: clock.now, locale: 'en', timers: { setTimeout: () => 0, clearTimeout: () => {} } });
  reg.finishInitialLoad();
  const feed: FeedItem[] = [];
  reg.onFeed((f) => feed.push(f));
  const send = (body: NormalizedEventBody, source: SourceKind = 'transcript', ref: AgentRef = { sessionId: 's1' }): void => {
    reg.ingest({ ...body, ref, at: clock.t, source } as NormalizedEvent);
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
  return { clock, reg, feed, send, tick, get };
}

describe('TRUST §1 root cause 1: "edited X" while the edit still awaits permission', () => {
  it('no edit feed at tool start; it comes only after a successful tool.end', () => {
    const { send, tick, feed } = setup();
    send({ type: 'session.meta', cwd: '/w/proj', permissionMode: 'default' });
    send({ type: 'user.prompt', text: 'fix it' });
    send({ type: 'tool.start', toolUseId: 'e1', name: 'Edit', input: { file_path: '/w/proj/src/App.tsx' } });
    tick(30 * SEC); // the user takes 30 s to approve
    expect(feed.filter((f) => f.kind === 'tool')).toEqual([]);
    send({ type: 'tool.end', toolUseId: 'e1', isError: false });
    const edits = feed.filter((f) => f.kind === 'tool');
    expect(edits).toHaveLength(1);
    expect(edits[0]!.params).toMatchObject({ tool: 'Edit', activity: 'writing' });
  });
});

describe('TRUST §1 root cause 2: refused / failed edits counted as changes', () => {
  it('a denied edit is not counted: no edit, no file in the delivery, today unchanged', () => {
    const { send, get, reg, feed } = setup();
    send({ type: 'session.meta', cwd: '/w/proj' });
    send({ type: 'user.prompt', text: 'fix it' });
    send({ type: 'tool.start', toolUseId: 'e1', name: 'Write', input: { file_path: '/w/proj/report.xlsx' } });
    send({ type: 'tool.end', toolUseId: 'e1', isError: true, denied: true });
    send({ type: 'tool.start', toolUseId: 'b1', name: 'Bash', input: { command: 'npm test' } });
    send({ type: 'tool.end', toolUseId: 'b1', isError: true, preview: 'exit 1' });
    send({ type: 'assistant.text', text: 'Stopped.' });
    send({ type: 'turn.end', reason: 'end_turn' });
    const a = get();
    expect(a.counters).toMatchObject({ toolCalls: 2, edits: 0, commands: 0 });
    expect(reg.stats().today).toMatchObject({ edits: 0, commands: 0, toolCalls: 2 });
    expect(a.delivery).toMatchObject({ edits: 0, commands: 0 });
    expect(a.delivery?.files).toBeUndefined();
    expect(feed.filter((f) => f.kind === 'tool')).toEqual([]);
    const tl = reg.timeline('s1').filter((e) => e.kind === 'tool');
    expect(tl[0]!.tool).toMatchObject({ name: 'Write', denied: true, isError: true });
    expect(tl[1]!.tool).toMatchObject({ name: 'Bash', isError: true });
    expect(tl[1]!.tool?.denied).toBeUndefined();
  });

  it('the transcript parser recognises the CLI\'s refusal texts as denied', () => {
    const ctx = createParseContext({ sessionId: 's1' });
    const line = (content: unknown, isError = true): string =>
      JSON.stringify({ type: 'user', timestamp: '2026-12-14T10:00:00.000Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', is_error: isError, content }] } });
    const end = (l: string) => parseLine(l, ctx).find((e) => e.type === 'tool.end') as Extract<NormalizedEvent, { type: 'tool.end' }>;
    expect(end(line("The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.")).denied).toBe(true);
    expect(end(line([{ type: 'text', text: 'Permission to use Bash has been denied.' }])).denied).toBe(true);
    expect(end(line('Exit code 1\nnpm ERR!')).denied).toBeUndefined();
    // a successful result that merely quotes the text is not a denial
    expect(end(line('Permission to use Bash has been denied.', false)).denied).toBeUndefined();
  });
});

describe('TRUST §1 root cause 3: "session ended" but the agent comes back thinking', () => {
  it('after session.end, late transcript lines (assistant / tool / waiting) do not revive it; a new prompt does', () => {
    const { send, tick, get, feed } = setup();
    send({ type: 'session.meta', cwd: '/w/proj', sessionStart: true }, 'hook');
    send({ type: 'user.prompt', text: 'reconcile december' }, 'hook');
    send({ type: 'tool.start', toolUseId: 'e1', name: 'Edit', input: { file_path: '/w/proj/a.csv' } }, 'transcript');
    send({ type: 'waiting', reason: 'permission', certain: true }, 'hook');
    tick(5 * SEC);
    send({ type: 'turn.end', reason: 'interrupted' }, 'hook');
    send({ type: 'session.end', reason: 'other' }, 'hook');
    expect(get().status).toBe('offline');
    feed.length = 0;
    // the CLI got the refusal before it was killed and wrote a few more lines
    tick(2 * SEC);
    send({ type: 'assistant.thinking', text: 'The user denied the edit, let me try another way' });
    send({ type: 'assistant.text', text: 'I will try a different approach.' });
    send({ type: 'tool.start', toolUseId: 'e2', name: 'Write', input: { file_path: '/w/proj/b.csv' } });
    send({ type: 'waiting', reason: 'permission', certain: false });
    send({ type: 'heartbeat' });
    tick(10 * MIN);
    const a = get();
    expect(a.status).toBe('offline');
    expect(a.liveText).toBeUndefined();
    expect(feed.map((f) => f.kind)).toEqual([]);
    // the user continues the session: it comes back
    send({ type: 'user.prompt', text: 'go on' });
    expect(get().status).toBe('working');
  });
});

describe('TRUST §1 root cause 4: "still working" minutes after the evidence stopped', () => {
  it('a working agent without new evidence for 3 minutes becomes unconfirmed', () => {
    const { send, tick, get } = setup();
    send({ type: 'user.prompt', text: 'think hard' });
    send({ type: 'assistant.thinking' });
    tick(2 * MIN + 59 * SEC);
    expect(attentionOf(get())).toBe('working');
    tick(2 * SEC);
    expect(get().unconfirmedSince).toBe(T0 + 3 * MIN);
    expect(attentionOf(get())).toBe('unconfirmed');
  });
});

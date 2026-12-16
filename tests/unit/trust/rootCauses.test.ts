/**
 * (WP9) One reproduction per root cause in docs/TRUST.md §1. Each of these failed before its fix
 * (see the delivery report for the fixing commits) and must keep passing.
 */
import { describe, expect, it } from 'vitest';
import type { AgentRef, NormalizedEvent, NormalizedEventBody, SourceKind } from '@shared/events';
import type { FeedItem } from '@shared/types';
import { AgentRegistry } from '../../../src/main/core/model/registry';
import { createParseContext, parseLine } from '../../../src/main/core/transcript/parser';
import { FakeClock } from '../core/helpers';

const T0 = Date.parse('2026-12-14T10:00:00.000Z');
const SEC = 1000;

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

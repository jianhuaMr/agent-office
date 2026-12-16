/**
 * (WP8) Widget data core: live text, deliveries + acknowledgement, the stay-in-office rule and
 * today's delivery count. Synthetic data only.
 */
import { describe, expect, it } from 'vitest';
import type { AgentRef, NormalizedEvent, NormalizedEventBody } from '@shared/events';
import { DELIVERY_KEEP_HOURS, type AgentsUpdate } from '@shared/types';
import {
  AgentRegistry,
  DELIVERY_KEEP_MS,
  LIVE_TEXT_MAX,
  deliverySummary,
  localMidnight,
  type DeliveryAcks
} from '../../../src/main/core/model/registry';
import { THINKING_TEXT_MAX, thinkingText } from '../../../src/main/core/transcript/parser';
import { FakeClock, ofType, parseFixture } from './helpers';

const T0 = Date.parse('2026-12-14T10:00:00.000Z');
const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const FIXTURE_SID = '33333333-3333-4333-8333-333333333333';

class FakeAcks implements DeliveryAcks {
  firstRunAt = 0;
  acks = new Map<string, number>();
  records: [string, number][] = [];
  isAcked(sessionId: string, endedAt: number): boolean {
    if (endedAt < this.firstRunAt) return true;
    const a = this.acks.get(sessionId);
    return a !== undefined && endedAt <= a;
  }
  record(sessionId: string, at: number): void {
    this.records.push([sessionId, at]);
    this.acks.set(sessionId, Math.max(at, this.acks.get(sessionId) ?? 0));
  }
}

interface SendOpts {
  session?: string;
  sub?: string;
  historical?: boolean;
  source?: NormalizedEvent['source'];
  at?: number;
}

function setup(opts: { start?: number; acks?: DeliveryAcks; loaded?: boolean } = {}) {
  const clock = new FakeClock(opts.start ?? T0);
  const reg = new AgentRegistry({
    now: clock.now,
    locale: 'en',
    timers: { setTimeout: () => 0, clearTimeout: () => {} },
    ...(opts.acks ? { acks: opts.acks } : {})
  });
  if (opts.loaded !== false) reg.finishInitialLoad();
  const send = (body: NormalizedEventBody, o: SendOpts = {}): void => {
    const ref: AgentRef = { sessionId: o.session ?? 's1', ...(o.sub ? { subagentId: o.sub } : {}) };
    const e = { ...body, ref, at: o.at ?? clock.t, source: o.source ?? 'transcript' } as NormalizedEvent;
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
  return { clock, reg, send, tick, get };
}

/** prompt -> some tools -> text -> turn.end */
function turn(
  s: ReturnType<typeof setup>,
  o: { session?: string; reason?: 'end_turn' | 'interrupted' | 'error' | 'stop_hook' | 'result'; text?: string; ms?: number } = {}
): void {
  const session = o.session ?? 's1';
  s.send({ type: 'user.prompt', text: `task for ${session} at ${s.clock.t}` }, { session });
  s.clock.advance(1 * SEC);
  s.send({ type: 'tool.start', toolUseId: `${session}-e-${s.clock.t}`, name: 'Edit', input: { file_path: '/w/src/one.ts' } }, { session });
  s.send({ type: 'tool.start', toolUseId: `${session}-b-${s.clock.t}`, name: 'Bash', input: { command: 'npm test' } }, { session });
  s.clock.advance((o.ms ?? 10 * SEC) - 1 * SEC);
  // (WP10) a turn without a reply and without a written file delivers nothing: reply by default
  if (o.text !== '') s.send({ type: 'assistant.text', text: o.text ?? `result of ${session}` }, { session });
  s.send(
    o.reason === 'error' ? { type: 'turn.end', reason: 'error', error: 'API Error: 500' } : { type: 'turn.end', reason: o.reason ?? 'end_turn' },
    { session }
  );
}

/* ------------------------------------------------------------------------------------ */

describe('thinking text extraction (parser)', () => {
  it('reads block.thinking, collapses whitespace, degrades to no text when empty / redacted', () => {
    const { events } = parseFixture('thinking-delivery.jsonl', { sessionId: FIXTURE_SID });
    const thinking = ofType(events, 'assistant.thinking');
    expect(thinking.map((e) => e.text)).toEqual([
      'Placeholder thought one: read the module first.',
      undefined, // redacted_thinking
      undefined, // empty thinking
      'Placeholder thought two: tests pass.'
    ]);
    // events without text carry no `text` key at all
    expect('text' in (thinking[1] as object)).toBe(false);
  });

  it('thinkingText edge cases', () => {
    expect(thinkingText({ type: 'thinking', thinking: '  a\n\n b  ' })).toBe('a b');
    expect(thinkingText({ type: 'thinking', thinking: '' })).toBeUndefined();
    expect(thinkingText({ type: 'thinking', thinking: '   \n ' })).toBeUndefined();
    expect(thinkingText({ type: 'thinking', thinking: '...' })).toBeUndefined();
    expect(thinkingText({ type: 'thinking', thinking: '…' })).toBeUndefined();
    expect(thinkingText({ type: 'thinking' })).toBeUndefined();
    expect(thinkingText({ type: 'redacted_thinking', data: 'x' })).toBeUndefined();
    expect(thinkingText({ type: 'text', thinking: 'x' })).toBeUndefined();
    expect(thinkingText(null)).toBeUndefined();
    const long = thinkingText({ type: 'thinking', thinking: 'x'.repeat(5000) });
    expect(long).toHaveLength(THINKING_TEXT_MAX);
    expect(long?.endsWith('…')).toBe(true);
  });

  it('historical replay of the fixture rebuilds liveText (last segment only) and the delivery', () => {
    const s = setup({ start: T0 + 1 * MIN, loaded: false });
    const { events } = parseFixture('thinking-delivery.jsonl', { sessionId: FIXTURE_SID }, { historical: true });
    s.reg.ingestMany(events);
    s.reg.finishInitialLoad();
    const a = s.get(FIXTURE_SID);
    expect(a.liveText).toEqual({
      kind: 'text',
      text: 'Placeholder summary Line one of the result. Line two of the result. Line three. Line four.',
      at: Date.parse('2026-12-14T10:00:21.200Z')
    });
    expect(a.delivery).toEqual({
      at: Date.parse('2026-12-14T10:00:21.200Z'),
      durationSec: 21,
      summary: 'Placeholder summary Line one of the result. Line two of the result.',
      edits: 3,
      commands: 1,
      files: ['alpha.ts', 'beta.ts'],
      // (WP10) no verifier in this test: nothing verified on disk -> a note with the full reply
      kind: 'note',
      text: '## Placeholder summary\n\nLine one of the result.\nLine two of the result.\n\nLine three.\nLine four.'
    });
    expect(s.reg.stats().today.deliveries).toBe(1);
  });
});

describe('liveText', () => {
  it('latest non-empty thinking or text of the turn; empty thinking keeps no text', () => {
    const s = setup();
    s.send({ type: 'user.prompt', text: 'go' });
    s.send({ type: 'assistant.thinking' });
    expect(s.get().liveText).toBeUndefined(); // UI shows "activity · elapsed", never "…"
    s.send({ type: 'assistant.thinking', text: '...' });
    expect(s.get().liveText).toBeUndefined();
    s.clock.advance(SEC);
    s.send({ type: 'assistant.thinking', text: 'first   look\n at the parser' });
    expect(s.get().liveText).toEqual({ text: 'first look at the parser', kind: 'thinking', at: s.clock.t });
    s.clock.advance(SEC);
    s.send({ type: 'assistant.thinking' }); // empty: keeps the previous thought
    expect(s.get().liveText?.text).toBe('first look at the parser');
    s.send({ type: 'assistant.text', text: 'Now editing.' });
    expect(s.get().liveText).toMatchObject({ text: 'Now editing.', kind: 'text' });
    // an older record from a lagging source does not overwrite a newer one
    s.send({ type: 'assistant.thinking', text: 'stale thought' }, { at: s.clock.t - 1500 });
    expect(s.get().liveText?.text).toBe('Now editing.');
  });

  it('is truncated to 240 chars on one line', () => {
    const s = setup();
    s.send({ type: 'user.prompt', text: 'go' });
    s.send({ type: 'assistant.thinking', text: `${'word '.repeat(100)}\n\nend` });
    const t = s.get().liveText?.text ?? '';
    expect(t).toHaveLength(LIVE_TEXT_MAX);
    expect(t).not.toMatch(/\s{2}|\n/);
    expect(t.endsWith('…')).toBe(true);
  });

  it('is cleared when a new prompt starts a new turn, and survives the turn end', () => {
    const s = setup();
    s.send({ type: 'user.prompt', text: 'one' });
    s.send({ type: 'assistant.text', text: 'Result one.' });
    s.send({ type: 'turn.end', reason: 'end_turn' });
    expect(s.get().liveText?.text).toBe('Result one.');
    s.clock.advance(MIN);
    s.send({ type: 'user.prompt', text: 'two' });
    expect(s.get().liveText).toBeUndefined();
    // a lagging record of the previous turn does not come back
    s.send({ type: 'assistant.text', text: 'Result one.' }, { at: s.clock.t - 30 * SEC });
    expect(s.get().liveText).toBeUndefined();
  });

  it('subagents get liveText too', () => {
    const s = setup();
    s.send({ type: 'user.prompt', text: 'lead' });
    s.send({ type: 'subagent.meta', description: 'explore' }, { sub: 'a1' });
    s.send({ type: 'assistant.thinking', text: 'scan src first' }, { sub: 'a1' });
    expect(s.get('s1/a1').liveText?.text).toBe('scan src first');
  });
});

describe('delivery: production', () => {
  it('a normal turn end produces a delivery with duration, summary, counts and files', () => {
    const s = setup();
    s.send({ type: 'user.prompt', text: 'Refactor' });
    s.clock.advance(2 * SEC);
    s.send({ type: 'tool.start', toolUseId: 'r', name: 'Read', input: { file_path: '/w/a.ts' } });
    s.send({ type: 'tool.start', toolUseId: 'e1', name: 'Edit', input: { file_path: '/w/src/a.ts' } });
    s.send({ type: 'tool.start', toolUseId: 'e2', name: 'MultiEdit', input: { file_path: 'C:\\w\\src\\b.ts' } });
    s.send({ type: 'tool.start', toolUseId: 'nb', name: 'NotebookEdit', input: { notebook_path: '/w/n.ipynb' } });
    s.send({ type: 'tool.start', toolUseId: 'b1', name: 'Bash', input: { command: 'npm test' } });
    s.send({ type: 'tool.start', toolUseId: 'b2', name: 'Bash', input: { command: 'npm run lint' } });
    s.clock.advance(250 * SEC);
    // (WP9) only tools that ended successfully count: everything here succeeded
    for (const id of ['r', 'e1', 'e2', 'nb', 'b1', 'b2']) s.send({ type: 'tool.end', toolUseId: id, isError: false });
    s.send({ type: 'assistant.text', text: 'Refactored the parser.\nAll tests pass.\n\n- detail one\n- detail two' });
    s.clock.advance(SEC);
    expect(s.get().delivery).toBeUndefined();
    s.send({ type: 'turn.end', reason: 'end_turn' });
    expect(s.get().delivery).toEqual({
      at: s.clock.t,
      durationSec: 253,
      summary: 'Refactored the parser. All tests pass. detail one',
      edits: 3,
      commands: 2,
      files: ['n.ipynb', 'b.ts', 'a.ts'],
      kind: 'note',
      text: 'Refactored the parser.\nAll tests pass.\n\n- detail one\n- detail two'
    });
    // the agent is "done" -> idle with a delivery (attention 'delivered')
    expect(s.get().status).toBe('done');
  });

  it('stop_hook / result ends deliver; interrupted and error ends do not', () => {
    for (const reason of ['stop_hook', 'result', 'end_turn'] as const) {
      const s = setup();
      turn(s, { reason, text: 'ok' });
      expect(s.get().delivery, reason).toBeDefined();
    }
    for (const reason of ['interrupted', 'error'] as const) {
      const s = setup();
      turn(s, { reason, text: 'partial' });
      expect(s.get().delivery, reason).toBeUndefined();
      expect(s.reg.stats().today.deliveries, reason).toBe(0);
    }
  });

  it('an interrupted turn keeps an earlier delivery of the same work; a duplicate turn.end is ignored', () => {
    const s = setup();
    turn(s, { text: 'first' });
    const d = s.get().delivery;
    s.send({ type: 'turn.end', reason: 'end_turn' }); // second source reporting the same end
    expect(s.get().delivery).toEqual(d);
    expect(s.reg.stats().today.deliveries).toBe(1);
  });

  it('(WP10) a turn with neither a reply nor a written file delivers nothing; a late reply delivers it', () => {
    const s = setup();
    s.send({ type: 'user.prompt', text: 'q' });
    s.clock.advance(3 * SEC);
    s.send({ type: 'turn.end', reason: 'end_turn' });
    expect(s.get().delivery).toBeUndefined();
    expect(s.reg.stats().today.deliveries).toBe(0);
    // the transcript catches up with the Stop hook: the reply of that turn
    const endedAt = s.clock.t;
    s.clock.advance(SEC);
    s.send({ type: 'assistant.text', text: 'Answer only.' }, { at: endedAt - 100 });
    expect(s.get().delivery).toEqual({ at: endedAt, durationSec: 3, edits: 0, commands: 0, kind: 'note', summary: 'Answer only.', text: 'Answer only.' });
    expect(s.reg.stats().today.deliveries).toBe(1);
  });

  it('(WP10) a successful write without a reply still delivers (no summary key)', () => {
    const s = setup();
    s.send({ type: 'user.prompt', text: 'q' });
    s.send({ type: 'tool.start', toolUseId: 'w', name: 'Write', input: { file_path: '/w/a.md' } });
    s.send({ type: 'tool.end', toolUseId: 'w', isError: false });
    s.clock.advance(3 * SEC);
    s.send({ type: 'turn.end', reason: 'end_turn' });
    expect(s.get().delivery).toEqual({ at: s.clock.t, durationSec: 3, edits: 1, commands: 0, files: ['a.md'], kind: 'note' });
  });

  it('subagents never deliver; their edits count into the parent turn', () => {
    const s = setup();
    s.send({ type: 'user.prompt', text: 'lead the work' });
    s.send({ type: 'tool.start', toolUseId: 'ag', name: 'Agent', input: { description: 'helper', subagent_type: 'general' } });
    s.send({ type: 'subagent.meta', description: 'helper', parentToolUseId: 'ag' }, { sub: 'k1' });
    s.send({ type: 'user.prompt', text: 'sub task' }, { sub: 'k1' });
    s.send({ type: 'tool.start', toolUseId: 'k-e', name: 'Write', input: { file_path: '/w/sub.ts' } }, { sub: 'k1' });
    s.send({ type: 'tool.start', toolUseId: 'k-b', name: 'Bash', input: { command: 'ls' } }, { sub: 'k1' });
    s.send({ type: 'tool.end', toolUseId: 'k-e', isError: false }, { sub: 'k1' });
    s.send({ type: 'tool.end', toolUseId: 'k-b', isError: false }, { sub: 'k1' });
    s.send({ type: 'assistant.text', text: 'Report: done' }, { sub: 'k1' });
    s.send({ type: 'turn.end', reason: 'end_turn' }, { sub: 'k1' });
    expect(s.get('s1/k1').delivery).toBeUndefined();
    expect(s.get('s1').delivery).toBeUndefined();
    s.send({ type: 'tool.end', toolUseId: 'ag', isError: false });
    s.send({ type: 'assistant.text', text: 'Lead summary.' });
    s.send({ type: 'turn.end', reason: 'end_turn' });
    expect(s.get('s1').delivery).toMatchObject({ summary: 'Lead summary.', edits: 1, commands: 1, files: ['sub.ts'] });
    expect(s.reg.stats().today.deliveries).toBe(1);
  });

  it('files: distinct basenames, most recent first, at most 5', () => {
    const s = setup();
    s.send({ type: 'user.prompt', text: 'many files' });
    const names = ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts', 'g.ts', 'c.ts'];
    names.forEach((n, i) => {
      s.send({ type: 'tool.start', toolUseId: `e${i}`, name: i % 2 ? 'Write' : 'Edit', input: { file_path: `/w/${i}/${n}` } });
      s.send({ type: 'tool.end', toolUseId: `e${i}`, isError: false });
    });
    s.send({ type: 'turn.end', reason: 'end_turn' });
    expect(s.get().delivery?.files).toEqual(['c.ts', 'g.ts', 'f.ts', 'e.ts', 'd.ts']);
    expect(s.get().delivery?.edits).toBe(8);
  });

  it('summary: first lines, markdown markers dropped, whitespace collapsed, <= 200 chars', () => {
    expect(deliverySummary('# Title\n\n```\ncode\n```')).toBe('Title code');
    expect(deliverySummary('   \n  ')).toBeUndefined();
    const long = deliverySummary('x'.repeat(500)) ?? '';
    expect(long).toHaveLength(200);
    expect(long.endsWith('…')).toBe(true);
  });

  it('a final text that arrives after the Stop hook updates the delivery summary', () => {
    const s = setup();
    s.send({ type: 'user.prompt', text: 'go' }, { source: 'hook' });
    s.clock.advance(5 * SEC);
    s.send({ type: 'turn.end', reason: 'stop_hook' }, { source: 'hook' });
    expect(s.get().delivery?.summary).toBeUndefined();
    // transcript poller catches up: the final text has an earlier record timestamp
    s.clock.advance(1 * SEC);
    s.send({ type: 'assistant.text', text: 'Final answer.' }, { at: s.clock.t - 2 * SEC });
    expect(s.get().delivery?.summary).toBe('Final answer.');
    expect(s.get().status).toBe('done'); // did not reopen the turn
  });
});

describe('delivery: acknowledgement', () => {
  it('acknowledge(id) clears one delivery, records the ack and emits an upsert', () => {
    const acks = new FakeAcks();
    const s = setup({ acks });
    turn(s, { session: 's1', text: 'one' });
    turn(s, { session: 's2', text: 'two' });
    const at1 = s.get('s1').delivery?.at ?? 0;
    s.reg.flushUpdates();
    const updates: AgentsUpdate[] = [];
    s.reg.onUpdate((u) => updates.push(u));
    s.clock.advance(MIN);
    expect(s.reg.acknowledge('s1')).toEqual(['s1']);
    expect(s.get('s1').delivery).toBeUndefined();
    expect(s.get('s2').delivery).toBeDefined();
    expect(acks.records).toEqual([['s1', at1]]); // the cleared turn's end, not the click time
    expect(s.clock.t).toBeGreaterThan(at1);
    s.reg.flushUpdates();
    expect(updates.at(-1)?.upserts?.map((a) => a.id)).toEqual(['s1']);
    expect(updates.at(-1)?.upserts?.[0]?.delivery).toBeUndefined();
    // nothing to acknowledge: no-op
    expect(s.reg.acknowledge('s1')).toEqual([]);
    expect(s.reg.acknowledge('unknown')).toEqual([]);
    expect(acks.records).toHaveLength(1);
  });

  it('(WP10) acknowledge(id, at): a newer delivery than the one the user saw stays unseen', () => {
    const acks = new FakeAcks();
    const s = setup({ acks });
    turn(s, { text: 'one' });
    const seen = s.get().delivery!.at; // the renderer's snapshot
    s.clock.advance(MIN);
    s.send({ type: 'assistant.text', text: 'auto-continued' });
    s.send({ type: 'turn.end', reason: 'end_turn' });
    const newer = s.get().delivery!.at;
    expect(newer).toBeGreaterThan(seen);
    s.clock.advance(MIN);
    // the card showed the older delivery: the newer one is not cleared, nothing is recorded
    expect(s.reg.acknowledge('s1', seen)).toEqual([]);
    expect(s.get().delivery?.at).toBe(newer);
    expect(acks.records).toEqual([]);
    expect(s.reg.acknowledge('all', seen)).toEqual([]);
    expect(s.get().delivery?.at).toBe(newer);
    // the one on screen: cleared, and acks.json records exactly that turn (not "now")
    expect(s.reg.acknowledge('s1', newer)).toEqual(['s1']);
    expect(s.get().delivery).toBeUndefined();
    expect(acks.records).toEqual([['s1', newer]]);
    // without `at`: whatever is there now; still only that turn is recorded
    s.clock.advance(MIN);
    turn(s, { text: 'three' });
    const third = s.get().delivery!.at;
    s.clock.advance(MIN);
    expect(s.reg.acknowledge('s1')).toEqual(['s1']);
    expect(acks.records.at(-1)).toEqual(['s1', third]);
  });

  it("acknowledge('all') clears every delivery; ackAt is never before the turn end", () => {
    const acks = new FakeAcks();
    const s = setup({ acks });
    turn(s, { session: 's1' });
    turn(s, { session: 's2' });
    turn(s, { session: 's3', reason: 'interrupted' });
    // a turn end stamped in the future (clock skew between sources)
    s.send({ type: 'user.prompt', text: 'skew' }, { session: 's4' });
    s.send({ type: 'assistant.text', text: 'ok' }, { session: 's4' });
    s.send({ type: 'turn.end', reason: 'end_turn' }, { session: 's4', at: s.clock.t + 5 * SEC });
    expect(s.reg.acknowledge('all').sort()).toEqual(['s1', 's2', 's4']);
    expect(s.reg.list().every((a) => !a.delivery)).toBe(true);
    expect(new Map(acks.records).get('s4')).toBe(s.clock.t + 5 * SEC);
    expect(s.reg.stats().today.deliveries).toBe(3); // not affected by acknowledgement
  });

  it('a new prompt clears the delivery (the user saw the result in the terminal)', () => {
    const s = setup();
    turn(s, { text: 'one' });
    expect(s.get().delivery).toBeDefined();
    s.clock.advance(MIN);
    s.send({ type: 'user.prompt', text: 'next' });
    expect(s.get().delivery).toBeUndefined();
    expect(s.get().status).toBe('working');
  });

  it('activity without a prompt continues the same work: the delivery stays until the next end', () => {
    const s = setup();
    turn(s, { text: 'one' });
    s.clock.advance(MIN);
    s.send({ type: 'assistant.text', text: 'auto-continued' });
    expect(s.get().delivery).toBeDefined();
    s.send({ type: 'turn.end', reason: 'end_turn' });
    expect(s.get().delivery?.summary).toBe('auto-continued');
    expect(s.reg.stats().today.deliveries).toBe(1);
  });

  it('demo agents are acknowledged in memory only', () => {
    const acks = new FakeAcks();
    const s = setup({ acks });
    s.send({ type: 'user.prompt', text: 'demo' }, { session: 'demo-x', source: 'demo' });
    s.send({ type: 'assistant.text', text: 'done' }, { session: 'demo-x', source: 'demo' });
    s.send({ type: 'turn.end', reason: 'end_turn' }, { session: 'demo-x', source: 'demo' });
    expect(s.get('demo-x').delivery).toBeDefined();
    expect(s.reg.acknowledge('demo-x')).toEqual(['demo-x']);
    expect(acks.records).toEqual([]);
  });

  it('replayed turns already acknowledged (or before the first run) do not deliver again, but still count today', () => {
    const acks = new FakeAcks();
    acks.firstRunAt = T0 - 10 * MIN;
    acks.acks.set('acked', T0 - 2 * MIN);
    const s = setup({ acks, loaded: false });
    const h = (session: string, body: NormalizedEventBody, at: number): void => s.send(body, { session, at, historical: true });
    // before the first run
    h('old', { type: 'user.prompt', text: 'a' }, T0 - 20 * MIN);
    h('old', { type: 'assistant.text', text: 'r' }, T0 - 15 * MIN);
    h('old', { type: 'turn.end', reason: 'end_turn' }, T0 - 15 * MIN);
    // after the first run but acknowledged
    h('acked', { type: 'user.prompt', text: 'b' }, T0 - 5 * MIN);
    h('acked', { type: 'assistant.text', text: 'r' }, T0 - 3 * MIN);
    h('acked', { type: 'turn.end', reason: 'end_turn' }, T0 - 3 * MIN);
    // after the acknowledgement: restored
    h('fresh', { type: 'user.prompt', text: 'c' }, T0 - 5 * MIN);
    h('fresh', { type: 'assistant.text', text: 'r' }, T0 - 1 * MIN);
    h('fresh', { type: 'turn.end', reason: 'end_turn' }, T0 - 1 * MIN);
    h('acked2', { type: 'user.prompt', text: 'd' }, T0 - 90 * SEC);
    h('acked2', { type: 'assistant.text', text: 'r' }, T0 - 1 * MIN);
    h('acked2', { type: 'turn.end', reason: 'end_turn' }, T0 - 1 * MIN);
    acks.acks.set('acked2', T0 - 2 * MIN); // acked an earlier turn only
    s.reg.finishInitialLoad();
    expect(s.reg.get('old')?.delivery).toBeUndefined();
    expect(s.reg.get('acked')?.delivery).toBeUndefined();
    expect(s.reg.get('fresh')?.delivery).toMatchObject({ at: T0 - MIN, durationSec: 240 });
    expect(s.reg.get('acked2')?.delivery).toBeDefined();
    expect(s.reg.stats().today.deliveries).toBe(4);
  });

  it(`turns older than ${DELIVERY_KEEP_HOURS} h are not restored`, () => {
    const s = setup({ start: T0 + 13 * HOUR, loaded: false });
    s.send({ type: 'user.prompt', text: 'a' }, { at: T0 - MIN, historical: true });
    s.send({ type: 'assistant.text', text: 'r' }, { at: T0, historical: true });
    s.send({ type: 'turn.end', reason: 'end_turn' }, { at: T0, historical: true });
    s.send({ type: 'user.prompt', text: 'b' }, { session: 's2', at: T0 + 2 * HOUR - MIN, historical: true });
    s.send({ type: 'assistant.text', text: 'r' }, { session: 's2', at: T0 + 2 * HOUR, historical: true });
    s.send({ type: 'turn.end', reason: 'end_turn' }, { session: 's2', at: T0 + 2 * HOUR, historical: true });
    s.reg.finishInitialLoad();
    expect(s.reg.get('s1')?.delivery).toBeUndefined();
    expect(s.reg.get('s1')?.status).toBe('offline');
    expect(s.reg.get('s2')?.delivery).toBeDefined();
    expect(s.reg.get('s2')?.status).toBe('resting');
  });
});

describe('stay-in-office rule', () => {
  it(`an unseen delivery keeps the agent (resting) until delivery.at + ${DELIVERY_KEEP_HOURS} h`, () => {
    const s = setup();
    turn(s);
    const at = s.get().delivery?.at ?? 0;
    s.tick(31 * MIN); // past activeWindowMinutes (30)
    expect(s.get().status).toBe('resting');
    s.clock.t = at + DELIVERY_KEEP_MS - SEC;
    s.reg.tick(s.clock.t);
    expect(s.get().status).toBe('resting');
    expect(s.get().delivery).toBeDefined();
    s.tick(SEC);
    expect(s.get().status).toBe('offline');
    expect(s.get().delivery).toBeUndefined();
    expect(s.get().statusSince).toBe(at + DELIVERY_KEEP_MS);
  });

  it('without a delivery the agent leaves after activeWindowMinutes; acknowledging later lets it leave', () => {
    const s = setup();
    turn(s, { session: 'a', reason: 'interrupted' });
    turn(s, { session: 'b' });
    s.tick(31 * MIN);
    expect(s.get('a').status).toBe('offline');
    expect(s.get('b').status).toBe('resting');
    s.tick(HOUR);
    expect(s.get('b').status).toBe('resting');
    s.reg.acknowledge('b');
    s.tick(SEC);
    expect(s.get('b').status).toBe('offline');
  });

  it('a delivery expires even while the agent is busy', () => {
    const s = setup();
    turn(s);
    s.clock.advance(MIN);
    s.send({ type: 'assistant.thinking' }); // continues without a prompt
    for (let i = 0; i < 13; i++) {
      s.clock.advance(HOUR);
      s.send({ type: 'heartbeat' });
      s.send({ type: 'tool.start', toolUseId: `t${i}`, name: 'Read', input: {} });
      s.reg.tick(s.clock.t);
    }
    expect(s.get().status).toBe('working');
    expect(s.get().delivery).toBeUndefined();
  });

  it('session.end drops the delivery with the agent', () => {
    const s = setup();
    turn(s);
    s.send({ type: 'session.end' });
    expect(s.get().status).toBe('offline');
    expect(s.get().delivery).toBeUndefined();
  });

  it('a certain wait keeps its own (longer) rule', () => {
    const s = setup();
    s.send({ type: 'user.prompt', text: 'deploy' });
    s.send({ type: 'waiting', reason: 'permission', certain: true, message: 'Bash: deploy' });
    s.tick(119 * MIN);
    expect(s.get().status).toBe('waiting');
    s.tick(MIN);
    expect(s.get().status).toBe('offline');
  });
});

describe('today deliveries', () => {
  it('counts normal ends of main agents today, resets at local midnight', () => {
    const midnight = localMidnight(T0);
    const start = midnight + 24 * HOUR - 5 * MIN; // 23:55 local
    const s = setup({ start });
    // yesterday's replayed turn is not counted
    s.send({ type: 'user.prompt', text: 'y' }, { session: 'y', at: localMidnight(start) - 2 * MIN, historical: true });
    s.send({ type: 'turn.end', reason: 'end_turn' }, { session: 'y', at: localMidnight(start) - MIN, historical: true });
    expect(s.reg.stats().today.deliveries).toBe(0);
    turn(s, { session: 'a' });
    turn(s, { session: 'b' });
    turn(s, { session: 'c', reason: 'error' });
    turn(s, { session: 'd', reason: 'interrupted' });
    s.reg.acknowledge('all');
    expect(s.reg.stats().today.deliveries).toBe(2);
    s.tick(6 * MIN); // past midnight
    expect(s.reg.stats().today.deliveries).toBe(0);
    turn(s, { session: 'a' });
    expect(s.reg.stats().today.deliveries).toBe(1);
  });
});

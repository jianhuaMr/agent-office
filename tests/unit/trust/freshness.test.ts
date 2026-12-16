/** (WP9) Evidence freshness — "unconfirmed" instead of a confident "still working", docs/TRUST.md §2.3. */
import { describe, expect, it } from 'vitest';
import type { AgentRef, NormalizedEvent, NormalizedEventBody, SourceKind } from '@shared/events';
import { attentionOf } from '@shared/attention';
import { AgentRegistry } from '../../../src/main/core/model/registry';
import { FakeClock } from '../core/helpers';

const T0 = Date.parse('2026-12-14T10:00:00.000Z');
const SEC = 1000;
const MIN = 60 * SEC;

function setup() {
  const clock = new FakeClock(T0);
  const reg = new AgentRegistry({ now: clock.now, locale: 'en', timers: { setTimeout: () => 0, clearTimeout: () => {} } });
  reg.finishInitialLoad();
  const send = (body: NormalizedEventBody, o: { source?: SourceKind; ref?: AgentRef } = {}): void => {
    reg.ingest({ ...body, ref: o.ref ?? { sessionId: 's1' }, at: clock.t, source: o.source ?? 'transcript' } as NormalizedEvent);
  };
  const tick = (ms: number): void => {
    clock.advance(ms);
    reg.tick(clock.t);
  };
  const get = (id = 's1') => reg.get(id)!;
  return { clock, reg, send, tick, get };
}

describe('evidence freshness', () => {
  it('thinking: unconfirmed after 3 minutes without evidence; any new evidence clears it at once', () => {
    const s = setup();
    s.send({ type: 'user.prompt', text: 'go' });
    s.send({ type: 'assistant.thinking' });
    s.tick(3 * MIN);
    expect(attentionOf(s.get())).toBe('unconfirmed');
    expect(s.get().status).toBe('working');
    // the transcript grew without a parsed event: still evidence
    s.send({ type: 'heartbeat' });
    expect(s.get().unconfirmedSince).toBeUndefined();
    expect(attentionOf(s.get())).toBe('working');
  });

  it('a long command (hooks live) stays working for 10 minutes, then unconfirmed; its end brings it back', () => {
    const s = setup();
    s.send({ type: 'user.prompt', text: 'test' }, { source: 'hook' });
    s.send({ type: 'tool.start', toolUseId: 'b1', name: 'Bash', input: { command: 'npm test' } }, { source: 'hook' });
    s.tick(9 * MIN);
    expect(attentionOf(s.get())).toBe('working');
    s.tick(2 * MIN);
    expect(s.get().status).toBe('working');
    expect(attentionOf(s.get())).toBe('unconfirmed');
    expect(s.get().unconfirmedSince).toBe(T0 + 10 * MIN);
    s.send({ type: 'tool.end', toolUseId: 'b1', isError: false }, { source: 'hook' });
    expect(attentionOf(s.get())).toBe('working');
  });

  it('a quick tool that stays open is unconfirmed after 3 minutes', () => {
    const s = setup();
    s.send({ type: 'user.prompt', text: 'read' }, { source: 'hook' });
    s.send({ type: 'tool.start', toolUseId: 'r1', name: 'Read', input: { file_path: '/w/a.ts' } }, { source: 'hook' });
    s.tick(3 * MIN + SEC);
    expect(attentionOf(s.get())).toBe('unconfirmed');
  });

  it("a subagent's evidence counts for its lead: 15 minutes of delegation never make the lead unconfirmed", () => {
    const s = setup();
    const kid = { sessionId: 's1', subagentId: 'k1' };
    s.send({ type: 'user.prompt', text: 'delegate' }, { source: 'hook' });
    s.send({ type: 'tool.start', toolUseId: 'a1', name: 'Agent', input: { description: 'look around', prompt: 'p' } }, { source: 'hook' });
    s.send({ type: 'subagent.meta', description: 'look around' }, { ref: kid });
    for (let i = 0; i < 15; i++) {
      s.tick(MIN);
      s.send({ type: 'assistant.thinking' }, { ref: kid });
      expect(attentionOf(s.get())).toBe('working');
    }
    expect(s.get().unconfirmedSince).toBeUndefined();
  });

  it('an unconfirmed agent that the lead waits for turns back when a subagent reports', () => {
    const s = setup();
    const kid = { sessionId: 's1', subagentId: 'k1' };
    s.send({ type: 'user.prompt', text: 'go' });
    s.send({ type: 'assistant.thinking' });
    s.tick(4 * MIN);
    expect(attentionOf(s.get())).toBe('unconfirmed');
    s.send({ type: 'assistant.thinking' }, { ref: kid });
    expect(attentionOf(s.get())).toBe('working');
  });

  it('unconfirmedSince is only ever set while working, and leaves with the status', () => {
    const s = setup();
    s.send({ type: 'user.prompt', text: 'go' });
    s.tick(5 * MIN);
    expect(s.get().unconfirmedSince).toBeDefined();
    s.send({ type: 'turn.end', reason: 'end_turn' });
    expect(s.get().status).not.toBe('working');
    expect(s.get().unconfirmedSince).toBeUndefined();
    s.tick(10 * MIN);
    expect(s.get().unconfirmedSince).toBeUndefined();
  });

  it('office agents report whether their process still runs; its stop is not evidence', () => {
    const s = setup();
    s.send({ type: 'session.meta', origin: 'office', sessionStart: true, processRunning: true }, { source: 'sdk' });
    s.send({ type: 'user.prompt', text: 'go' }, { source: 'sdk' });
    s.tick(4 * MIN);
    expect(s.get().processRunning).toBe(true);
    expect(attentionOf(s.get())).toBe('unconfirmed');
    s.send({ type: 'session.meta', processRunning: false }, { source: 'sdk' });
    expect(s.get().processRunning).toBe(false);
    expect(attentionOf(s.get())).toBe('unconfirmed');
  });
});

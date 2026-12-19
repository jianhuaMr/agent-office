/** (WP9) "Ended means ended", docs/TRUST.md §2.2. */
import { describe, expect, it } from 'vitest';
import type { AgentRef, NormalizedEvent, NormalizedEventBody, SourceKind } from '@shared/events';
import type { FeedItem } from '@shared/types';
import { AgentRegistry } from '../../../src/main/core/model/registry';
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
  const send = (body: NormalizedEventBody, o: { source?: SourceKind; ref?: AgentRef; at?: number } = {}): void => {
    reg.ingest({ ...body, ref: o.ref ?? { sessionId: 's1' }, at: o.at ?? clock.t, source: o.source ?? 'transcript' } as NormalizedEvent);
  };
  const tick = (ms: number): void => {
    clock.advance(ms);
    reg.tick(clock.t);
  };
  const get = (id = 's1') => reg.get(id)!;
  return { clock, reg, feed, send, tick, get };
}

describe('ended means ended', () => {
  it('a SessionStart (resume) brings an ended agent back idle; a prompt older than the end does not', () => {
    const s = setup();
    s.send({ type: 'session.meta', cwd: '/w/p' });
    s.send({ type: 'user.prompt', text: 'first' });
    s.tick(10 * SEC);
    s.send({ type: 'session.end', reason: 'prompt_input_exit' }, { source: 'hook' });
    expect(s.get().status).toBe('offline');
    // the transcript poller reports the first prompt late (older than the end): no revival
    s.send({ type: 'user.prompt', text: 'first' }, { at: T0 });
    expect(s.get().status).toBe('offline');
    s.tick(MIN);
    s.send({ type: 'session.meta', sessionStart: true, cwd: '/w/p' }, { source: 'hook' });
    expect(s.get().status).toBe('idle');
    expect(s.feed.at(-1)?.kind).toBe('arrived');
    // back to normal: any activity counts again
    s.send({ type: 'assistant.thinking' });
    expect(s.get().status).toBe('working');
  });

  it('after the end, late lines may add usage and history but never status, turns or subagents', () => {
    const s = setup();
    s.send({ type: 'user.prompt', text: 'go' });
    s.send({ type: 'tool.start', toolUseId: 'e1', name: 'Edit', input: { file_path: '/w/a.ts' } });
    s.send({ type: 'session.end' }, { source: 'hook' });
    const turns = s.get().counters.turns;
    s.tick(SEC);
    s.send({ type: 'tool.end', toolUseId: 'e1', isError: false }); // approved just before the end: it did happen
    s.send({ type: 'usage', messageId: 'm9', usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 } });
    s.send({ type: 'assistant.text', text: 'Late words.' });
    s.send({ type: 'turn.end', reason: 'end_turn' });
    s.send({ type: 'subagent.meta', description: 'late helper' }, { ref: { sessionId: 's1', subagentId: 'k9' } });
    s.send({ type: 'assistant.thinking' }, { ref: { sessionId: 's1', subagentId: 'k9' } });
    const a = s.get();
    expect(a.status).toBe('offline');
    expect(a.counters.turns).toBe(turns);
    expect(a.counters.edits).toBe(1);
    expect(a.usage.input).toBe(10);
    expect(a.delivery).toBeUndefined();
    expect(s.reg.get('s1/k9')).toBeUndefined();
    expect(s.reg.timeline('s1').some((e) => e.kind === 'text' && e.text === 'Late words.')).toBe(true);
  });

  it('an agent that only went offline for inactivity comes back on any activity (its session is alive)', () => {
    const s = setup();
    s.send({ type: 'user.prompt', text: 'go' });
    s.send({ type: 'turn.end', reason: 'interrupted' }); // no delivery holding it in the office
    s.tick(31 * MIN);
    expect(s.get().status).toBe('offline');
    s.send({ type: 'assistant.thinking' });
    expect(s.get().status).toBe('working');
  });

  it('a session end after an inactivity timeout still counts: late lines do not revive', () => {
    const s = setup();
    s.send({ type: 'user.prompt', text: 'go' });
    s.send({ type: 'turn.end', reason: 'interrupted' }); // no delivery holding it in the office
    s.tick(31 * MIN);
    s.send({ type: 'session.end' }, { source: 'hook' });
    s.tick(SEC);
    s.send({ type: 'assistant.thinking' });
    expect(s.get().status).toBe('offline');
  });

  it('subagents of an ended session stay gone too', () => {
    const s = setup();
    s.send({ type: 'user.prompt', text: 'go' });
    s.send({ type: 'tool.start', toolUseId: 'ag', name: 'Agent', input: { description: 'helper' } });
    s.send({ type: 'subagent.meta', description: 'helper', parentToolUseId: 'ag' }, { ref: { sessionId: 's1', subagentId: 'k1' } });
    s.send({ type: 'session.end' }, { source: 'hook' });
    expect(s.get('s1/k1').status).toBe('offline');
    s.tick(SEC);
    s.send({ type: 'tool.start', toolUseId: 'k-t', name: 'Grep', input: {} }, { ref: { sessionId: 's1', subagentId: 'k1' } });
    expect(s.get('s1/k1').status).toBe('offline');
  });
});

/**
 * (v0.3.0) The renderer hands the collaboration record's moments to an office engine as beats
 * (src/renderer/src/store/beats.ts): each at most once, acted out only when new to the page and
 * playable, otherwise only its end state (docs/COLLAB.md §3, docs/OFFICE.md §8.3).
 */
import { describe, expect, it } from 'vitest';
import { COLLAB_TIMING, type CollabKind, type CollabMoment, type CollabState } from '@shared/collab';
import type { OfficeBeat } from '../../../../src/renderer/src/engine/api';
import { BeatFeed, feedBeats } from '../../../../src/renderer/src/store/beats';

const T0 = 1_765_000_000_000;
let nextId = 1;

function moment(kind: CollabKind, at: number, extra: Partial<CollabMoment> = {}): CollabMoment {
  return {
    id: `collab-${nextId++}`,
    kind,
    agentId: 'a1',
    startAt: at,
    certainty: 'certain',
    evidence: [{ signal: 'permission.dialog', source: 'hook', at }],
    live: true,
    ...extra
  };
}

function state(moments: CollabMoment[], seq = moments.length): CollabState {
  return { seq, me: { presence: 'present' }, moments };
}

/** an engine that records the beats and acts out every live one (or none) */
function recorder(plays = true): { beats: OfficeBeat[]; beat: (b: OfficeBeat) => boolean } {
  const beats: OfficeBeat[] = [];
  return {
    beats,
    beat: (b) => {
      beats.push(b);
      return plays && b.live;
    }
  };
}

describe('BeatFeed', () => {
  it('treats what a page first finds as history: only end states, never acted out', () => {
    const ask = moment('asksMe', T0, { reason: 'permission' });
    const handover = moment('handover', T0 - 5_000);
    const feed = new BeatFeed();
    // the record as a window opened (or reloaded) mid-way finds it: all recent and live
    const out = feed.next(state([handover, ask]), T0 + 1_000);
    expect(out.map((f) => f.beat)).toEqual([{ kind: 'asksMe', agentId: 'a1', live: false, reason: 'permission' }]);
    expect(out[0]!.endState).toBe(true);
  });

  it('acts out a new playable moment exactly once, however often the record arrives', () => {
    const feed = new BeatFeed();
    expect(feed.next(state([]), T0)).toEqual([]);
    const ask = moment('asksMe', T0, { reason: 'permission' });
    const s1 = state([ask]);
    expect(feed.next(s1, T0 + 500).map((f) => f.beat)).toEqual([{ kind: 'asksMe', agentId: 'a1', live: true, reason: 'permission' }]);
    // the same record again (a reconnect, the next update), and a copy of it
    expect(feed.next(s1, T0 + 600)).toEqual([]);
    expect(feed.next(structuredClone(s1), T0 + 700)).toEqual([]);
    // the request ends: the moment is closed (same id), the approval is new
    const closed = { ...ask, endAt: T0 + 2_000 };
    const ok = moment('approved', T0 + 2_000, { reason: 'permission' });
    const out = feed.next(state([closed, ok]), T0 + 2_100);
    expect(out.map((f) => f.beat)).toEqual([{ kind: 'approved', agentId: 'a1', live: true, reason: 'permission' }]);
    expect(feed.next(state([closed, ok]), T0 + 2_200)).toEqual([]);
  });

  it('never acts out a moment that is not playable: replayed, or arriving after the fact', () => {
    const feed = new BeatFeed();
    feed.next(state([]), T0);
    const replayed = moment('approved', T0, { live: false });
    const late = moment('notApproved', T0 - COLLAB_TIMING.playableMs - 1_000);
    const lateDelivery = moment('delivery', T0 - COLLAB_TIMING.playableMs - 1_000, { files: 1 });
    const out = feed.next(state([replayed, late, lateDelivery]), T0);
    // no walk at all; the delivery still leaves its copy on the desk
    expect(out.map((f) => f.beat)).toEqual([{ kind: 'delivery', agentId: 'a1', live: false, at: T0 - COLLAB_TIMING.playableMs - 1_000 }]);
  });

  it('a request that already ended leaves nothing; one still open leaves the colleague at the desk', () => {
    const feed = new BeatFeed();
    const ended = moment('asksMe', T0, { endAt: T0 + 1_000, agentId: 'a1' });
    const open = moment('asksMe', T0, { agentId: 'a2' });
    const out = feed.next(state([ended, open]), T0 + 2_000);
    expect(out.map((f) => [f.beat.agentId, f.beat.live])).toEqual([['a2', false]]);
  });

  it('a delivery beat carries the delivery time (its copy is matched to it)', () => {
    const feed = new BeatFeed();
    feed.next(state([]), T0);
    const d = moment('delivery', T0, { files: 2 });
    expect(feed.next(state([d]), T0 + 100)[0]!.beat).toEqual({ kind: 'delivery', agentId: 'a1', live: true, at: T0 });
  });

  it('skips moments that are not beats (working together, the away summary)', () => {
    const feed = new BeatFeed();
    feed.next(state([]), T0);
    const ww = moment('workingWith', T0);
    const away = moment('awaySummary', T0, { agentId: null });
    expect(feed.next(state([ww, away]), T0 + 100)).toEqual([]);
  });

  it('a second feed (another window) decides on its own: the board gets the same beats', () => {
    const office = new BeatFeed();
    const board = new BeatFeed();
    office.next(state([]), T0);
    board.next(state([]), T0);
    const s = state([moment('handover', T0)]);
    expect(office.next(s, T0 + 100).map((f) => f.beat.live)).toEqual([true]);
    expect(board.next(s, T0 + 100).map((f) => f.beat.live)).toEqual([true]);
  });

  it('no state: nothing, and the page is not primed by it', () => {
    const feed = new BeatFeed();
    expect(feed.next(null, T0)).toEqual([]);
    expect(feed.next(undefined, T0)).toEqual([]);
    // the first record that does arrive is still history
    expect(feed.next(state([moment('asksMe', T0)]), T0 + 100).map((f) => f.beat.live)).toEqual([false]);
  });
});

describe('feedBeats', () => {
  it('hands each beat to the engine once', () => {
    const feed = new BeatFeed();
    const engine = recorder();
    feedBeats(engine, feed, state([]), T0);
    const s = state([moment('asksMe', T0, { reason: 'question' })]);
    feedBeats(engine, feed, s, T0 + 100);
    feedBeats(engine, feed, s, T0 + 200);
    expect(engine.beats).toEqual([{ kind: 'asksMe', agentId: 'a1', live: true, reason: 'question' }]);
  });

  it('a live beat the engine cannot act out still leaves its end state', () => {
    const feed = new BeatFeed();
    const engine = recorder(false);
    feedBeats(engine, feed, state([]), T0);
    feedBeats(engine, feed, state([moment('delivery', T0, { files: 1 }), moment('approved', T0)]), T0 + 100);
    expect(engine.beats).toEqual([
      { kind: 'delivery', agentId: 'a1', live: true, at: T0 },
      { kind: 'delivery', agentId: 'a1', live: false, at: T0 },
      // an approval leaves nothing of its own: no second call
      { kind: 'approved', agentId: 'a1', live: true }
    ]);
  });

  it('no engine (not started yet): nothing is consumed', () => {
    const feed = new BeatFeed();
    feedBeats(null, feed, state([moment('asksMe', T0)]), T0);
    const engine = recorder();
    feedBeats(engine, feed, state([moment('asksMe', T0)]), T0 + 100);
    expect(engine.beats).toHaveLength(1);
  });
});

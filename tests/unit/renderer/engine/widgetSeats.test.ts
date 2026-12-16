import { describe, expect, it } from 'vitest';
import { planWidgetSeats, SEAT_MIN_HOLD_MS, type SeatCandidate, type SeatState } from '../../../../src/renderer/src/engine/sim/widgetSeats';

// ranks: 0 waiting, 1 error, 2 maybeWaiting, 3 delivered, 4 working, 5 calm
const c = (id: string, rank: number): SeatCandidate => ({ id, rank });
const tiers = (m: Map<string, SeatState>): Record<string, string | null> => Object.fromEntries([...m].map(([id, s]) => [id, s.tier]));
const opts = (now: number) => ({ desks: 2, lounge: 1, now });

describe('planWidgetSeats (priority seating, WIDGET.md §2.1)', () => {
  it('fills desks in roster order, then the lounge, then folds the rest', () => {
    const order = [c('a', 0), c('b', 4), c('c', 4), c('d', 5)];
    expect(tiers(planWidgetSeats(order, new Map(), opts(0)))).toEqual({ a: 'desk', b: 'desk', c: 'lounge', d: null });
  });

  it('a newcomer who needs me takes a desk at once; the displaced one moves to the lounge, not away', () => {
    const first = planWidgetSeats([c('w1', 4), c('w2', 4), c('w3', 4)], new Map(), opts(0));
    expect(tiers(first)).toEqual({ w1: 'desk', w2: 'desk', w3: 'lounge' });
    // 1 s later (well inside the hold time) somebody starts waiting for the user
    const next = planWidgetSeats([c('need', 0), c('w1', 4), c('w2', 4), c('w3', 4)], first, opts(1000));
    const t = tiers(next);
    expect(t.need).toBe('desk');
    expect([t.w1, t.w2].filter((x) => x === 'desk')).toHaveLength(1);
    // the one that lost its desk sits in the lounge, the lounge's previous holder is folded
    const loser = t.w1 === 'desk' ? 'w2' : 'w1';
    expect(t[loser]).toBe('lounge');
    expect(t.w3).toBeNull();
  });

  it('hysteresis: one level more urgent is not enough before the holder had its desk 10 s', () => {
    const first = planWidgetSeats([c('a', 4), c('b', 4)], new Map(), opts(0));
    // a delivery (rank 3) outranks working (rank 4) but does not need me → waits for the hold time
    const early = planWidgetSeats([c('d', 3), c('a', 4), c('b', 4)], first, opts(SEAT_MIN_HOLD_MS - 1));
    expect(tiers(early).d).toBe('lounge');
    const late = planWidgetSeats([c('d', 3), c('a', 4), c('b', 4)], early, opts(SEAT_MIN_HOLD_MS));
    expect(tiers(late).d).toBe('desk');
  });

  it('equal urgency never swaps (no musical chairs)', () => {
    let prev = planWidgetSeats([c('a', 4), c('b', 4), c('c', 4)], new Map(), opts(0));
    for (let t = 1; t < 10; t++) prev = planWidgetSeats([c('c', 4), c('b', 4), c('a', 4)], prev, opts(t * 60_000));
    expect(tiers(prev)).toEqual({ a: 'desk', b: 'desk', c: 'lounge' });
  });

  it('with many agents, everyone who needs me is seated at a desk first', () => {
    const working = Array.from({ length: 20 }, (_, i) => c(`w${i}`, 4));
    let prev = planWidgetSeats(working, new Map(), { desks: 6, lounge: 3, now: 0 });
    const order = [c('n0', 0), c('n1', 1), c('n2', 2), ...working];
    prev = planWidgetSeats(order, prev, { desks: 6, lounge: 3, now: 500 });
    for (const id of ['n0', 'n1', 'n2']) expect(prev.get(id)!.tier).toBe('desk');
    expect([...prev.values()].filter((s) => s.tier === 'desk')).toHaveLength(6);
    expect([...prev.values()].filter((s) => s.tier === 'lounge')).toHaveLength(3);
  });

  it('drops agents that left and keeps the since clock of unchanged seats', () => {
    const first = planWidgetSeats([c('a', 4), c('b', 4)], new Map(), opts(0));
    const next = planWidgetSeats([c('a', 4)], first, opts(5000));
    expect([...next.keys()]).toEqual(['a']);
    expect(next.get('a')).toEqual({ tier: 'desk', since: 0 });
  });
});

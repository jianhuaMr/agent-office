/**
 * (WP8) Priority seating for the widget island (WIDGET.md §2.1). Pure, unit-tested.
 *
 * Two visible tiers: the 6 desks, then the lounge (sofa / coffee spot). Everyone else is folded
 * into the "+N" chip. Candidates arrive in roster order (`buildRoster`: needs-me first).
 *
 * - a free desk goes to the best candidate without one, immediately;
 * - otherwise a candidate takes the desk of the lowest-ranked desk holder only when it is at least
 *   one attention level more urgent (rank difference >= 1) AND that holder has had the desk for
 *   at least `minHoldMs` (10 s) — hysteresis, so nobody plays musical chairs. A candidate that
 *   needs the user skips the 10 s wait against a holder that does not ("needs me always has a
 *   desk");
 * - whoever loses a desk goes to the lounge (it does not vanish), taking the place of the
 *   lowest-ranked lounge holder of the same or a lower urgency if the lounge is full;
 * - the lounge follows the same swap rule for everybody else.
 */
export type SeatTier = 'desk' | 'lounge';

export interface SeatCandidate {
  id: string;
  /** ATTENTION_RANK of the candidate's (rolled-up) level: 0 = most urgent */
  rank: number;
}

export interface SeatState {
  tier: SeatTier | null;
  /** clock (ms) when the tier was taken */
  since: number;
}

export interface SeatPlanOptions {
  desks: number;
  lounge: number;
  /** current clock, same unit as `SeatState.since` */
  now: number;
  /** hysteresis: minimum time on a seat before a more urgent agent may take it (default 10 s) */
  minHoldMs?: number;
}

export const SEAT_MIN_HOLD_MS = 10_000;

/** rank <= 2 = waiting / error / maybeWaiting ("needs me") */
const needsMeRank = (rank: number): boolean => rank <= 2;

/**
 * Next seat states for `order` (best first). Agents missing from `order` are dropped; agents new
 * to `prev` start unseated. Returns a fresh map (prev is not modified).
 */
export function planWidgetSeats(order: readonly SeatCandidate[], prev: ReadonlyMap<string, SeatState>, o: SeatPlanOptions): Map<string, SeatState> {
  const hold = o.minHoldMs ?? SEAT_MIN_HOLD_MS;
  const now = o.now;
  const next = new Map<string, SeatState>();
  const pos = new Map<string, number>();
  order.forEach((c, i) => {
    pos.set(c.id, i);
    const p = prev.get(c.id);
    next.set(c.id, p ? { tier: p.tier, since: p.since } : { tier: null, since: now });
  });
  const cap: Record<SeatTier, number> = { desk: Math.max(0, o.desks), lounge: Math.max(0, o.lounge) };
  const holders = (tier: SeatTier): SeatCandidate[] => order.filter((c) => next.get(c.id)!.tier === tier);
  const set = (id: string, tier: SeatTier | null): void => {
    next.set(id, { tier, since: now });
  };
  /** the holder that would give its seat up first: highest rank, then latest in the order */
  const worst = (list: SeatCandidate[]): SeatCandidate | undefined => {
    let w: SeatCandidate | undefined;
    for (const c of list) if (!w || c.rank > w.rank || (c.rank === w.rank && pos.get(c.id)! > pos.get(w.id)!)) w = c;
    return w;
  };
  const mayTake = (c: SeatCandidate, holder: SeatCandidate): boolean => {
    if (c.rank >= holder.rank) return false;
    if (needsMeRank(c.rank) && !needsMeRank(holder.rank)) return true;
    return now - next.get(holder.id)!.since >= hold;
  };

  // over capacity (e.g. fewer desks than before): the worst holders give their seat up
  const demoted = new Set<string>();
  for (const tier of ['desk', 'lounge'] as const) {
    let list = holders(tier);
    while (list.length > cap[tier]) {
      const w = worst(list)!;
      set(w.id, null);
      if (tier === 'desk') demoted.add(w.id);
      list = list.filter((c) => c !== w);
    }
  }

  // desks
  let free = cap.desk - holders('desk').length;
  for (const c of order) {
    if (next.get(c.id)!.tier === 'desk') continue;
    if (free > 0) {
      set(c.id, 'desk');
      free--;
      continue;
    }
    const w = worst(holders('desk'));
    if (w && mayTake(c, w)) {
      set(w.id, null);
      demoted.add(w.id);
      set(c.id, 'desk');
    }
  }

  // lounge: whoever just lost a desk first (they stay visible), then everybody else
  free = cap.lounge - holders('lounge').length;
  const rest = order.filter((c) => next.get(c.id)!.tier === null);
  rest.sort((a, b) => Number(demoted.has(b.id)) - Number(demoted.has(a.id)) || pos.get(a.id)! - pos.get(b.id)!);
  for (const c of rest) {
    if (next.get(c.id)!.tier !== null) continue;
    if (free > 0) {
      set(c.id, 'lounge');
      free--;
      continue;
    }
    const w = worst(holders('lounge'));
    if (!w) continue;
    const ok = demoted.has(c.id) ? c.rank < w.rank || (c.rank === w.rank && !demoted.has(w.id)) : mayTake(c, w);
    if (ok) {
      set(w.id, null);
      set(c.id, 'lounge');
    }
  }
  return next;
}

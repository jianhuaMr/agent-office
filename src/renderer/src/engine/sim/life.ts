/**
 * (WP12) Personality in motion (docs/OFFICE.md §1.4), pure and unit-tested: how fast and how
 * bouncy a person walks, where they go on a break, and which small habit they show there. Traits
 * come from the staff directory (`StaffInfo.traits`) or, for demo agents and agents without a
 * person, from `traitsOf(avatarSeed)` — the same function, so both behave alike.
 *
 * Life only ever happens to idle people (docs/TRUST.md): the sim asks for a break spot or a
 * habit gesture only while the director says the person is calm.
 */
import type { BreakSpot, RestHabit, WalkStyle } from '../../../../shared/staff';
import type { Pose } from './director';

/** walking speed multiplier per style: visible, not cartoonish */
export const WALK_SPEED_MUL: Record<WalkStyle, number> = { brisk: 1.28, steady: 1, bouncy: 1.1, leisurely: 0.74 };

/** the walk animation of a style (characters.ts: frame rate and how much the body bobs) */
export const WALK_POSE: Record<WalkStyle, Pose> = { brisk: 'walkBrisk', steady: 'walk', bouncy: 'walkBouncy', leisurely: 'walkSlow' };

/** share of breaks spent at the person's favourite kind of place */
export const PREFERRED_BREAK_SHARE = 0.6;

/**
 * Pick a break spot among the free ones: with `share` probability one of the person's favourite
 * kind (`preferred`), otherwise one of the others — so the favourite gets ~60% of the breaks
 * whenever both are free. Falls back to whatever is free.
 */
export function pickBreakSpot<T extends { id: string }>(free: readonly T[], preferred: ReadonlySet<string>, rnd: () => number, share = PREFERRED_BREAK_SHARE): T | undefined {
  let mine = 0;
  for (const s of free) if (preferred.has(s.id)) mine++;
  const other = free.length - mine;
  if (free.length === 0) return undefined;
  const wantMine = mine > 0 && (other === 0 || rnd() < share);
  let k = Math.floor(rnd() * (wantMine ? mine : other));
  for (const s of free) {
    if (preferred.has(s.id) !== wantMine) continue;
    if (k-- === 0) return s;
  }
  return free[0];
}

/** the spots of a break preference (world.breakSpots), as a set */
export function preferredSpots(breakSpots: Readonly<Record<BreakSpot, readonly string[]>>, pref: BreakSpot): ReadonlySet<string> {
  return new Set(breakSpots[pref] ?? []);
}

/** habit gestures at a break spot (short ones; a long break holds read / phone) */
export type Gesture = 'none' | 'stretch' | 'book' | 'phone';

/** how long a habit gesture lasts (ms) at a break spot: [min, spread] */
export const GESTURE_MS: Record<Exclude<Gesture, 'none'>, readonly [number, number]> = {
  stretch: [1600, 600],
  book: [6000, 4000],
  phone: [4500, 3500]
};

/**
 * The next small thing a person does at a break spot: their own habit about half the time (a
 * napper only sips and looks around until the long break, when they nap), otherwise a sip or a
 * look around ('none' = the caller's plain micro gesture).
 */
export function nextGesture(habit: RestHabit, r: number): Gesture {
  if (habit === 'nap') return 'none';
  if (habit === 'stretch') return r < 0.4 ? 'stretch' : 'none';
  if (r >= 0.55) return 'none';
  return habit === 'read' ? 'book' : 'phone';
}


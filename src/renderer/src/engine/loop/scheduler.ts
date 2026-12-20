/**
 * (v0.3.0) On-demand frame scheduling — pure logic, no DOM, no timers (docs/DESIGN.md §5.6).
 *
 * The engine asks this scheduler, on every wake of its loop, whether to paint a frame and when
 * to wake next. A frame is painted only for a reason:
 *
 *   - something the engine was told or saw changed: `state` (agents, staff, stats, selection,
 *     locale), `input` (pointer, wheel), `resize`, `visibility` (shown again), `options`,
 *     `start` — painted on the loop's next frame: at once from rest, at most one motion-cap
 *     interval after the previous frame (a burst of updates is coalesced, never dropped);
 *   - `motion`: someone walks / fades, the door swings, the camera glides → up to `motionFps`;
 *   - `ambient`: a continuous in-place effect is on screen (the room's own animations while
 *     someone works, confetti, a fading bubble) → up to `ambientFps`;
 *   - `change`: advancing the simulation changed what a frame would show (a sprite frame, a
 *     gesture, a bubble) — the engine compares a signature of the scene;
 *   - `deadline`: a declared moment arrived (the next blink / breath frame, a bubble's fade, a
 *     caption rotation, a "3 分钟" that becomes "4 分钟", the next minute's daylight, the next
 *     step of the slow clock of a long wait or a nap: ring, sprite, markers, "zZ", render/scene.ts).
 *
 * With none of these the loop sleeps: a static visible scene paints nothing. It still wakes at
 * least every `probeMs` to advance the simulation without painting (people decide on their own
 * to stand up; a missed timer then shows up at most `probeMs` late, never as a jump). A hidden
 * window neither paints nor wakes.
 *
 * Times are on the loop clock (requestAnimationFrame / performance.now() milliseconds).
 */

export type WakeReason = 'start' | 'state' | 'input' | 'resize' | 'visibility' | 'options' | 'motion' | 'ambient' | 'change' | 'deadline';

export const WAKE_REASONS: readonly WakeReason[] = ['start', 'state', 'input', 'resize', 'visibility', 'options', 'motion', 'ambient', 'change', 'deadline'];

/** reasons that come from outside the scene (never throttled) */
const EXTERNAL: ReadonlySet<WakeReason> = new Set(['start', 'state', 'input', 'resize', 'visibility', 'options']);

const BIT: Record<WakeReason, number> = {
  start: 1,
  state: 2,
  input: 4,
  resize: 8,
  visibility: 16,
  options: 32,
  motion: 64,
  ambient: 128,
  change: 256,
  deadline: 512
};

/** a frame due within this many ms counts as due now (an animation frame lands a little early or late) */
export const FRAME_SLACK_MS = 8;

/** What the scene needs from the loop right now (the engine computes it after each wake). */
export interface FrameDemand {
  /** something moves continuously (walk, fade, door, camera) */
  motion: boolean;
  /** a continuous in-place effect is shown (no discrete next change to wait for) */
  ambient: boolean;
  /** loop-clock ms of the next declared discrete change (Infinity: none known) */
  nextAt: number;
}

export interface SchedulerRates {
  /** frame cap while something moves */
  motionFps: number;
  /** frame cap for in-place animation; also the shortest gap between two deadline frames */
  ambientFps: number;
  /** longest sleep at rest (ms): the simulation is advanced, without painting, at least this often */
  probeMs: number;
}

export type FrameTier = 'hidden' | 'motion' | 'ambient' | 'rest';

export interface FrameDecision {
  paint: boolean;
  /** bit set of the reasons for this frame (0 when not painting), see `hasReason` */
  reasons: number;
  /** loop-clock ms of the next wake (Infinity: hidden — wake only when shown or invalidated) */
  next: number;
  tier: FrameTier;
}

export function hasReason(mask: number, r: WakeReason): boolean {
  return (mask & BIT[r]) !== 0;
}

export function reasonsOf(mask: number): WakeReason[] {
  return WAKE_REASONS.filter((r) => hasReason(mask, r));
}

export interface FrameCounters {
  /** frames painted */
  frames: number;
  /** loop wakes (painted or not) */
  ticks: number;
  /** frames painted per reason (a frame with several reasons counts for each) */
  byReason: Record<WakeReason, number>;
}

export function newCounters(): FrameCounters {
  const byReason = {} as Record<WakeReason, number>;
  for (const r of WAKE_REASONS) byReason[r] = 0;
  return { frames: 0, ticks: 0, byReason };
}

export class FrameScheduler {
  private rates: SchedulerRates;
  private pending = 0;
  private lastPaint = -Infinity;
  private visible = true;
  private lastTier: FrameTier = 'rest';
  readonly counters: FrameCounters = newCounters();

  constructor(rates: SchedulerRates) {
    this.rates = { ...rates };
    this.pending = BIT.start;
  }

  setRates(r: Partial<SchedulerRates>): void {
    this.rates = { ...this.rates, ...r };
  }

  get currentRates(): Readonly<SchedulerRates> {
    return this.rates;
  }

  /** the window was hidden / shown (or the host paused it); shown again → a frame at once */
  setVisible(visible: boolean): void {
    if (visible === this.visible) return;
    this.visible = visible;
    if (visible) this.invalidate('visibility');
    else this.lastTier = 'hidden';
  }

  get isVisible(): boolean {
    return this.visible;
  }

  /** something outside the scene changed: the next wake paints (call `decide` as soon as possible) */
  invalidate(reason: WakeReason): void {
    this.pending |= BIT[reason];
  }

  /**
   * (v0.3.0) the engine painted a frame outside `decide` (a resize, a drag or zoom following the
   * pointer): it is counted, and whatever was owed is on screen with it
   */
  paintedOutside(now: number, reason: WakeReason): void {
    this.recordPaint(now, this.pending | BIT[reason]);
  }

  private recordPaint(now: number, mask: number): void {
    this.pending = 0;
    this.lastPaint = now;
    this.counters.frames++;
    for (const r of WAKE_REASONS) if (mask & BIT[r]) this.counters.byReason[r]++;
  }

  /** a frame is owed: the loop must wake now (not at its planned time) */
  get dirty(): boolean {
    return this.pending !== 0;
  }

  get tier(): FrameTier {
    return this.visible ? this.lastTier : 'hidden';
  }

  /** when the last frame was painted (loop clock) */
  get lastPaintAt(): number {
    return this.lastPaint;
  }

  /**
   * One wake of the loop at `now`, after the simulation was advanced. `changed`: the scene's
   * signature differs from the last painted frame. Returns whether to paint now and when to wake.
   */
  decide(now: number, demand: FrameDemand, changed: boolean): FrameDecision {
    this.counters.ticks++;
    if (!this.visible) {
      this.lastTier = 'hidden';
      return { paint: false, reasons: 0, next: Infinity, tier: 'hidden' };
    }
    const motionDt = 1000 / Math.max(1, this.rates.motionFps);
    const ambientDt = Math.max(motionDt, 1000 / Math.max(1, this.rates.ambientFps));
    const since = now - this.lastPaint;
    const due = demand.nextAt <= now + FRAME_SLACK_MS;
    // no two frames closer than the motion cap allows: whatever is owed waits for that moment
    const tooSoon = since < motionDt - FRAME_SLACK_MS;
    let mask = 0;
    if (!tooSoon) {
      mask = this.pending;
      if (demand.motion) mask |= BIT.motion;
      if (demand.ambient && since >= ambientDt - FRAME_SLACK_MS) mask |= BIT.ambient;
      if (changed) mask |= BIT.change;
      // declared moments are paced like in-place animation
      if (due && since >= ambientDt - FRAME_SLACK_MS) mask |= BIT.deadline;
    }
    const paint = mask !== 0;
    if (paint) this.recordPaint(now, mask);
    const base = this.lastPaint;
    let next: number;
    let tier: FrameTier;
    if (!paint && (this.pending !== 0 || changed)) {
      // a frame is owed but came too soon after the last one
      next = base + motionDt;
      tier = demand.motion ? 'motion' : demand.ambient ? 'ambient' : 'rest';
    } else if (demand.motion) {
      next = base + motionDt;
      tier = 'motion';
    } else if (demand.ambient) {
      next = base + ambientDt;
      tier = 'ambient';
    } else {
      // a declared deadline, but never sooner than the ambient gap after the last frame, and at
      // least one probe of the simulation per `probeMs`
      next = Math.min(Math.max(demand.nextAt, base + ambientDt), now + this.rates.probeMs);
      tier = 'rest';
    }
    // never plan a wake in the past (a busy loop): the earliest is the next frame
    if (next < now + 1) next = now + 1;
    this.lastTier = tier;
    return { paint, reasons: mask, next, tier };
  }
}

/** whether a reason set includes something from outside the scene (never throttled) */
export function externalReason(mask: number): boolean {
  for (const r of EXTERNAL) if (mask & BIT[r]) return true;
  return false;
}

/**
 * The next time (same clock as `t`) at which `floor(t / period)` changes: the next frame of a
 * periodic marker (a bobbing "!", the "…" dots).
 */
export function nextBoundary(t: number, period: number): number {
  if (!(period > 0) || !Number.isFinite(t)) return Infinity;
  return (Math.floor(t / period) + 1) * period;
}

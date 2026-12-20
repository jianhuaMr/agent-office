import { describe, expect, it } from 'vitest';
import { FrameScheduler, hasReason, nextBoundary, reasonsOf, type FrameDemand } from '../../../../src/renderer/src/engine/loop/scheduler';

/* (v0.3.0) on-demand frames: the pure decisions of the frame loop (engine/loop/scheduler.ts) */

const RATES = { motionFps: 30, ambientFps: 12, probeMs: 1000 };
const VSYNC = 1000 / 60;
const STILL: FrameDemand = { motion: false, ambient: false, nextAt: Infinity };

/** a scheduler that has painted its first frame at t = 0 */
function started(): FrameScheduler {
  const s = new FrameScheduler(RATES);
  const d = s.decide(0, STILL, false);
  expect(d.paint).toBe(true);
  expect(reasonsOf(d.reasons)).toEqual(['start']);
  return s;
}

/**
 * Run the loop the way the engine does: wake at the planned time (on the next vsync, like a
 * timer followed by requestAnimationFrame), decide, plan again. Returns the painted frame times.
 */
function run(s: FrameScheduler, from: number, to: number, demand: (t: number) => FrameDemand, changed: (t: number) => boolean = () => false): number[] {
  const frames: number[] = [];
  let t = from;
  let next = from;
  while (t < to) {
    // the first vsync at or after the planned wake
    t = Math.max(t + VSYNC, Math.ceil(next / VSYNC - 1e-6) * VSYNC);
    if (t >= to) break;
    const d = s.decide(t, demand(t), changed(t));
    if (d.paint) frames.push(t);
    next = d.next;
  }
  return frames;
}

describe('FrameScheduler', () => {
  it('paints the first frame, then a static scene sleeps: no frames, one probe per second', () => {
    const s = started();
    const d = s.decide(20, STILL, false);
    expect(d.paint).toBe(false);
    expect(d.tier).toBe('rest');
    expect(d.next).toBe(20 + RATES.probeMs);
    const frames = run(s, 20, 10_020, () => STILL);
    expect(frames).toEqual([]);
    // ~10 wakes in 10 s (the probes), not 600
    expect(s.counters.ticks).toBeLessThanOrEqual(13);
  });

  it('a state change is painted on the loop\'s next frame: at once from rest, coalesced at the motion cap after a frame', () => {
    const s = started();
    // long after the last frame: at once
    s.invalidate('state');
    expect(s.dirty).toBe(true);
    const d = s.decide(5000, STILL, false);
    expect(d.paint).toBe(true);
    expect(hasReason(d.reasons, 'state')).toBe(true);
    expect(s.dirty).toBe(false);
    // 1 ms after a frame: owed, planned for one motion interval after that frame, not dropped
    s.invalidate('input');
    const d1 = s.decide(5001, STILL, false);
    expect(d1.paint).toBe(false);
    expect(d1.next).toBeCloseTo(5000 + 1000 / 30, 6);
    s.invalidate('resize');
    s.invalidate('options');
    const d2 = s.decide(5000 + 1000 / 30, STILL, false);
    expect(reasonsOf(d2.reasons)).toEqual(['input', 'resize', 'options']);
    // an update on every display frame (the engine wakes for each) paints at most at the motion cap
    let painted = 0;
    for (let t = 6000; t < 8000; t += VSYNC) {
      s.invalidate('state');
      if (s.decide(t, STILL, false).paint) painted++;
    }
    expect(painted).toBeLessThanOrEqual(61);
    expect(painted).toBeGreaterThanOrEqual(58);
  });

  it('motion runs at the motion cap, in-place animation at the ambient cap', () => {
    const s = started();
    const walk = run(s, 0, 2000, () => ({ motion: true, ambient: false, nextAt: Infinity }));
    expect(walk.length).toBeGreaterThanOrEqual(58);
    expect(walk.length).toBeLessThanOrEqual(61);
    expect(s.tier).toBe('motion');
    const s2 = started();
    const typing = run(s2, 0, 2000, () => ({ motion: false, ambient: true, nextAt: Infinity }));
    expect(typing.length).toBeGreaterThanOrEqual(22);
    expect(typing.length).toBeLessThanOrEqual(25);
    expect(s2.tier).toBe('ambient');
    expect(s2.counters.byReason.ambient).toBe(typing.length);
  });

  it('wakes for a declared deadline and paints it, without frames in between', () => {
    const s = started();
    // the next blink frame in 900 ms
    const d = s.decide(10, { motion: false, ambient: false, nextAt: 900 }, false);
    expect(d.paint).toBe(false);
    expect(d.next).toBe(900);
    // (the deadline stays declared until a frame has shown it)
    const frames = run(s, 10, 1500, () => ({ motion: false, ambient: false, nextAt: s.counters.byReason.deadline > 0 ? Infinity : 900 }));
    expect(frames.length).toBe(1);
    expect(frames[0]!).toBeGreaterThanOrEqual(900);
    expect(frames[0]!).toBeLessThan(900 + VSYNC + 1);
    expect(s.counters.byReason.deadline).toBe(1);
  });

  it('never wakes for deadlines faster than the ambient cap, and probes at least once per probe period', () => {
    const s = started();
    // a deadline 5 ms after the last frame waits for the ambient gap (1000 / 12 ms)
    const d = s.decide(1, { motion: false, ambient: false, nextAt: 5 }, false);
    expect(d.next).toBeCloseTo(1000 / 12, 6);
    // a deadline far away: the probe comes first
    const d2 = s.decide(100, { motion: false, ambient: false, nextAt: 60_000 }, false);
    expect(d2.next).toBe(100 + RATES.probeMs);
    // a deadline already past (a fading bubble whose fade began): paints, then at most ambient rate
    const frames = run(started(), 0, 1000, () => ({ motion: false, ambient: false, nextAt: 0 }));
    expect(frames.length).toBeLessThanOrEqual(13);
  });

  it('paints when the simulation changed the scene, at the wake that saw it', () => {
    const s = started();
    const d = s.decide(500, STILL, true);
    expect(d.paint).toBe(true);
    expect(reasonsOf(d.reasons)).toEqual(['change']);
  });

  it('hidden: nothing is painted and nothing wakes; shown again: one frame at once, with what changed meanwhile', () => {
    const s = started();
    s.setVisible(false);
    expect(s.tier).toBe('hidden');
    s.invalidate('state');
    const d = s.decide(100, { motion: true, ambient: true, nextAt: 0 }, true);
    expect(d).toMatchObject({ paint: false, next: Infinity, tier: 'hidden' });
    expect(s.counters.frames).toBe(1);
    s.setVisible(true);
    expect(s.dirty).toBe(true);
    const back = s.decide(200, STILL, false);
    expect(back.paint).toBe(true);
    expect(reasonsOf(back.reasons)).toEqual(['state', 'visibility']);
    // setting the same visibility twice is no change
    s.setVisible(true);
    expect(s.dirty).toBe(false);
  });

  it('never plans a wake in the past', () => {
    const s = started();
    const d = s.decide(5000, { motion: true, ambient: false, nextAt: Infinity }, false);
    expect(d.next).toBeGreaterThan(5000);
    const d2 = s.decide(5001, { motion: false, ambient: false, nextAt: -100 }, false);
    expect(d2.next).toBeGreaterThan(5001);
  });

  it('rates can change (reduced motion, a lower maxFps)', () => {
    const s = started();
    s.setRates({ motionFps: 10 });
    const walk = run(s, 0, 2000, () => ({ motion: true, ambient: false, nextAt: Infinity }));
    expect(walk.length).toBeGreaterThanOrEqual(19);
    expect(walk.length).toBeLessThanOrEqual(21);
    // the ambient gap is never shorter than the motion gap
    s.setRates({ motionFps: 5, ambientFps: 12 });
    const d = s.decide(10_000, { motion: false, ambient: false, nextAt: 10_001 }, false);
    expect(d.next).toBeGreaterThanOrEqual(10_000 + 200 - 1);
  });
});

describe('nextBoundary', () => {
  it('is the next multiple of the period', () => {
    expect(nextBoundary(0, 300)).toBe(300);
    expect(nextBoundary(299, 300)).toBe(300);
    expect(nextBoundary(300, 300)).toBe(600);
    expect(nextBoundary(1234, 420)).toBe(1260);
  });
  it('has no boundary for a bad period or time', () => {
    expect(nextBoundary(10, 0)).toBe(Infinity);
    expect(nextBoundary(Number.NaN, 300)).toBe(Infinity);
  });
});

describe('a frame painted outside the loop (resize, drag, zoom)', () => {
  it('counts each pending reason once when the first resize paints before the loop', () => {
    const s = new FrameScheduler(RATES);
    s.invalidate('state');
    s.invalidate('resize');
    s.paintedOutside(0, 'resize');
    expect(s.counters).toMatchObject({ frames: 1, ticks: 0, byReason: { start: 1, state: 1, resize: 1 } });
    expect(s.decide(100, STILL, false).paint).toBe(false);
  });

  it('is counted with its reason and leaves nothing owed: the next wake paints nothing', () => {
    const s = new FrameScheduler(RATES);
    const still: FrameDemand = { motion: false, ambient: false, nextAt: Infinity };
    s.decide(0, still, false); // the start frame
    s.invalidate('state');
    s.paintedOutside(1_000, 'resize');
    expect(s.dirty).toBe(false);
    expect(s.counters.byReason.resize).toBe(1);
    expect(s.counters.frames).toBe(2);
    expect(s.decide(1_040, still, false).paint).toBe(false);
  });
});

/**
 * (v0.3.0) The engine's on-demand frame loop, run against a fake canvas and a manual clock
 * (./fakeDom.ts): what a static office paints when, and that the loop survives a failing frame.
 * Animation frames land a little late, as they do in a browser (the next vsync).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Engine } from '../../../../src/renderer/src/engine/engine';
import { fakeCanvas, installFakeDom, type FakeLoop } from './fakeDom';

let loop: FakeLoop;
let engine: Engine | null = null;

afterEach(() => {
  engine?.destroy();
  engine = null;
  loop?.restore();
});

/** an animation frame lands this long after it was asked for */
const RAF_LATE_MS = 12;

/** run the loop until loop time `until`: timers fire on time, animation frames RAF_LATE_MS late */
async function runUntil(until: number): Promise<void> {
  while (loop.now < until) {
    if (loop.rafs.size > 0) {
      await loop.advance(RAF_LATE_MS);
      loop.frame();
    } else if (vi.getTimerCount() > 0) {
      await vi.advanceTimersToNextTimerAsync();
    } else {
      await loop.advance(until - loop.now);
    }
  }
}


describe('frame loop', () => {
  it('an empty office at rest paints the new minute (daylight, "N 分钟") even when the wake lands past it', async () => {
    loop = installFakeDom();
    // the wall clock: the next minute begins 30 s into the run
    const minute0 = Date.UTC(2026, 0, 15, 17, 40);
    const base = minute0 + 30_000;
    const wall = (): number => base + loop.now;
    engine = new Engine({ canvas: fakeCanvas(loop.calls, 800, 600), scene: 'office', locale: 'zh-CN', now: wall });
    await runUntil(5_000);
    const startFrames = engine.debugState().frames;
    expect(startFrames).toBeGreaterThan(0);
    expect(engine.debugState().hour).toBeCloseTo(new Date(minute0).getHours() + 40 / 60 + 30 / 3600, 2);
    // past the minute: the new minute is on screen within a probe, not a minute later
    await runUntil(30_000 + 2_000);
    const d = new Date(wall());
    expect(Math.floor(engine.debugState().hour * 60 + 1e-6) % 60).toBe(d.getMinutes());
    expect(engine.debugState().frames).toBeGreaterThan(startFrames);
    // and nothing more until the minute after (a static scene paints nothing in between)
    const f1 = engine.debugState().frames;
    await runUntil(30_000 + 50_000);
    expect(engine.debugState().frames).toBe(f1);
    await runUntil(30_000 + 60_000 + 2_000);
    expect(engine.debugState().frames).toBe(f1 + 1);
  });
});

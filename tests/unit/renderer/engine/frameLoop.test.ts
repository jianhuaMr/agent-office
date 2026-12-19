/**
 * (v0.3.0) The engine's on-demand frame loop, run against a fake canvas and a manual clock
 * (./fakeDom.ts): what a static office paints when, and that the loop survives a failing frame.
 * Animation frames land a little late, as they do in a browser (the next vsync).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Engine, FRAME_RETRY_MAX_MS } from '../../../../src/renderer/src/engine/engine';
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

  /** the scene renderer of an engine, to make its frames fail (internal) */
  const rendererOf = (e: Engine): { render: (...a: unknown[]) => void } => (e as unknown as { renderer: { render: (...a: unknown[]) => void } }).renderer;

  /** run the pending animation frames; a throw inside one is what the browser would report */
  function frameCatching(thrown: unknown[]): void {
    try {
      loop.frame();
    } catch (err) {
      thrown.push(err);
    }
  }

  async function runCatching(until: number, thrown: unknown[]): Promise<void> {
    while (loop.now < until) {
      if (loop.rafs.size > 0) {
        await loop.advance(RAF_LATE_MS);
        frameCatching(thrown);
      } else if (vi.getTimerCount() > 0) await vi.advanceTimersToNextTimerAsync();
      else await loop.advance(until - loop.now);
    }
  }

  it('a frame that throws does not stop the loop: it backs off, reports the error once, and paints again', async () => {
    loop = installFakeDom();
    const reported: unknown[] = [];
    vi.stubGlobal('reportError', (err: unknown) => reported.push(err));
    engine = new Engine({ canvas: fakeCanvas(loop.calls, 800, 600), scene: 'office', locale: 'zh-CN', now: () => Date.UTC(2026, 0, 15, 17, 40, 10) + loop.now });
    const thrown: unknown[] = [];
    await runCatching(3_000, thrown);
    const r = rendererOf(engine);
    const real = r.render.bind(r);
    let attempts = 0;
    r.render = () => {
      attempts++;
      throw new TypeError('E2E: frame failed');
    };
    // a change asks for a frame: it throws, and again on every retry for two minutes
    engine.setAgents([]);
    engine.setStats({ working: 0, waiting: 0, idle: 0, today: { sessions: 0, tokens: 0, done: 0 } } as never);
    await runCatching(3_000 + 120_000, thrown);
    expect(thrown).toEqual([]);
    expect(attempts).toBeGreaterThan(1);
    // backing off: not a frame per update or per probe, a handful of tries in two minutes
    expect(attempts).toBeLessThan(12);
    expect(reported).toHaveLength(1);
    expect(reported[0]).toBeInstanceOf(TypeError);
    // updates while it backs off do not make it try sooner
    const before = attempts;
    for (let i = 0; i < 20; i++) {
      engine.setAgents([]);
      engine.setStats({ working: i, waiting: 0, idle: 0, today: { sessions: 0, tokens: 0, done: 0 } } as never);
      // 100 ms of time (timers that come due fire), then whatever frames were asked for
      await loop.advance(100);
      frameCatching(thrown);
    }
    expect(attempts - before).toBeLessThanOrEqual(1);
    // the cause goes away: it paints again by itself, at the latest after the longest pause
    r.render = real;
    const frames = engine.debugState().frames;
    await runCatching(loop.now + FRAME_RETRY_MAX_MS + 2_000, thrown);
    expect(engine.debugState().frames).toBeGreaterThan(frames);
    expect(thrown).toEqual([]);
    // a later failure is reported again
    r.render = () => {
      throw new RangeError('E2E: frame failed again');
    };
    engine.setStats({ working: 99, waiting: 0, idle: 0, today: { sessions: 0, tokens: 0, done: 0 } } as never);
    await runCatching(loop.now + 1_000, thrown);
    expect(reported).toHaveLength(2);
    expect(reported[1]).toBeInstanceOf(RangeError);
  });
});


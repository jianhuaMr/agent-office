/**
 * (v0.3.0) The engine's on-demand frame loop, run against a fake canvas and a manual clock
 * (./fakeDom.ts): what a static office paints when, and that the loop survives a failing frame.
 * Animation frames land a little late, as they do in a browser (the next vsync).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Engine, FRAME_RETRY_MAX_MS } from '../../../../src/renderer/src/engine/engine';
import type { AgentSnapshot } from '@shared/types';
import { spritesFor } from '../../../../src/renderer/src/engine/render/characters';
import { isLongWait, newVisual, resolveVisual } from '../../../../src/renderer/src/engine/render/scene';
import type { Actor } from '../../../../src/renderer/src/engine/sim/sim';
import { fakeCanvas, installFakeDom, type FakeLoop } from './fakeDom';

let loop: FakeLoop;
let engine: Engine | null = null;

afterEach(() => {
  RAF_LATE_MS = 12;
  engine?.destroy();
  engine = null;
  loop?.restore();
});

/** an animation frame lands this long after it was asked for (the next vsync) */
let RAF_LATE_MS = 12;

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
  it.each([false, true])('counts startup once even after settling (resize before first animation frame: %s)', async (resize) => {
    loop = installFakeDom();
    const canvas = fakeCanvas(loop.calls, 800, 600);
    engine = new Engine({ canvas, scene: 'office', locale: 'zh-CN' });
    if (resize) {
      Object.assign(canvas, { clientWidth: 900 });
      engine.resize();
    }
    await runUntil(5000);
    expect(engine.debugState().wakes.start).toBe(1);
  });

  // a timer wakes the loop a few ms early and the animation frame follows up to a vsync later: a
  // wake lands just before or just after the planned moment
  it.each([0, 2, 12, 16])('an empty office at rest paints each new minute (daylight, "N 分钟") exactly once (animation frames %i ms late)', async (late) => {
    RAF_LATE_MS = late;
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
    expect(engine.debugState().frames).toBe(startFrames + 1);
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

  it("a long wait's sprite is drawn on the slow clock of sim time, the frame the loop declared (not the frozen room clock)", async () => {
    loop = installFakeDom();
    const T0 = Date.UTC(2026, 0, 15, 17, 40, 10);
    const now = (): number => T0 + loop.now;
    engine = new Engine({ canvas: fakeCanvas(loop.calls, 800, 600), scene: 'office', locale: 'zh-CN', now, seed: 7 });
    const agent: AgentSnapshot = {
      id: 'w1',
      sessionId: 'w1',
      kind: 'main',
      origin: 'cli',
      displayName: 'w1',
      avatarSeed: 4242,
      project: { key: '/work/demo-a', cwd: '/work/demo-a', name: 'demo-a' },
      status: 'waiting',
      activity: 'none',
      statusSince: T0 - 10 * 60_000,
      waiting: { reason: 'permission', certain: true },
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      counters: { toolCalls: 0, edits: 0, commands: 0, errors: 0, turns: 0 },
      createdAt: T0 - 20 * 60_000,
      lastActivityAt: T0 - 10 * 60_000
    };
    engine.setAgents([agent]);
    const thrown: unknown[] = [];
    // walks in and sits down; then only the long wait moves (the room is at rest)
    await runCatching(60_000, thrown);
    expect(thrown).toEqual([]);
    const internals = engine as unknown as { sim: { time: number; actors: Map<string, Actor> }; roomLive: boolean };
    const a = internals.sim.actors.get('w1')!;
    expect(a.atSpot).toBe(true);
    expect(isLongWait(a, internals.sim.time)).toBe(true);
    expect(internals.roomLive).toBe(false);
    const sprites = spritesFor(a.app, a.accent);
    let checked = 0;
    const until = loop.now + 10_000;
    while (loop.now < until) {
      if (loop.rafs.size > 0) {
        await loop.advance(RAF_LATE_MS);
        const frames = engine.debugState().frames;
        loop.drawn.length = 0;
        frameCatching(thrown);
        if (engine.debugState().frames === frames) continue;
        const v = resolveVisual(a, false, newVisual(), false, false, internals.sim.time);
        expect(loop.drawn).toContain(sprites.framed(v.anim, v.fi, v.flip));
        checked++;
      } else await vi.advanceTimersToNextTimerAsync();
    }
    expect(thrown).toEqual([]);
    // the slow clock steps 4 times a second: frames were painted and each one checked
    expect(checked).toBeGreaterThan(10);
  });

  it('a resize report that changes nothing paints nothing; a new size is painted at once', async () => {
    loop = installFakeDom();
    const canvas = fakeCanvas(loop.calls, 800, 600);
    engine = new Engine({ canvas, scene: 'office', locale: 'zh-CN', now: () => Date.UTC(2026, 0, 15, 17, 40, 10) + loop.now });
    await runUntil(3_000);
    const f0 = engine.debugState().frames;
    // a layout pass that kept the canvas' size (a ResizeObserver callback all the same)
    engine.resize();
    engine.resize();
    await runUntil(4_000);
    expect(engine.debugState().frames).toBe(f0);
    // a new size clears the canvas: painted at once, and only once (the loop's next wake owes no
    // second frame for it)
    (canvas as unknown as { clientWidth: number }).clientWidth = 900;
    engine.resize();
    expect(engine.debugState().frames).toBe(f0 + 1);
    expect(canvas.width).toBe(900);
    await runUntil(8_000);
    expect(engine.debugState().frames).toBe(f0 + 1);
    expect(engine.debugState().wakes.resize).toBeGreaterThan(0);
  });
});

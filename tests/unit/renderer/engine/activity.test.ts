import { describe, expect, it } from 'vitest';
import type { AgentSnapshot } from '@shared/types';
import { ActivityTracker, BOB_PERIOD_MS, SLOW_STEP_LAG_MS, newActivity, type ScanOptions } from '../../../../src/renderer/src/engine/loop/activity';
import { frameRemaining, type AnimDef } from '../../../../src/renderer/src/engine/render/characters';
import { SLOW_STEP_MS, PULSE_AFTER_MS } from '../../../../src/renderer/src/engine/render/scene';
import { OfficeSim } from '../../../../src/renderer/src/engine/sim/sim';
import { OFFICE_WORLD } from '../../../../src/renderer/src/engine/world/officeMap';
import { WIDGET_WORLD } from '../../../../src/renderer/src/engine/world/widgetMap';

/* (v0.3.0) what the people need from the frame loop (engine/loop/activity.ts) */

const NOW = 1_765_000_000_000;
const STEP = 1000 / 30;

function snap(id: string, patch: Partial<AgentSnapshot> = {}): AgentSnapshot {
  return {
    id,
    sessionId: id,
    kind: 'main',
    origin: 'cli',
    displayName: id,
    avatarSeed: id.length * 7919 + id.charCodeAt(0),
    project: { key: '/work/demo-a', cwd: '/work/demo-a', name: 'demo-a' },
    status: 'working',
    activity: 'thinking',
    statusSince: NOW - 60_000,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    counters: { toolCalls: 0, edits: 0, commands: 0, errors: 0, turns: 0 },
    createdAt: NOW - 100_000,
    lastActivityAt: NOW,
    ...patch
  };
}

function opts(sim: OfficeSim, reduced = false, widget = false): ScanOptions {
  return { reduced, focus: false, widget, time: sim.time };
}

function run(sim: OfficeSim, ms: number): void {
  for (let t = 0; t < ms; t += STEP) sim.update(STEP);
}

/** an idle person whose status is old: placed directly at their place, no walk in */
const calm = (id: string): AgentSnapshot => snap(id, { status: 'idle', activity: 'none', statusSince: NOW - 15_000 });

describe('frameRemaining', () => {
  const a = { frames: [{}, {}, {}], durations: [900, 900, 130], total: 1930 } as unknown as AnimDef;
  it('is the time left in the current frame', () => {
    expect(frameRemaining(a, 0)).toBe(900);
    expect(frameRemaining(a, 899)).toBe(1);
    expect(frameRemaining(a, 900)).toBe(900);
    expect(frameRemaining(a, 1850)).toBe(80);
    // looping
    expect(frameRemaining(a, 1930 + 100)).toBe(800);
  });
  it('a single frame never changes', () => {
    expect(frameRemaining({ frames: [{}], durations: [1000], total: 1000 } as unknown as AnimDef, 5)).toBe(Infinity);
  });
});

describe('ActivityTracker', () => {
  it('an empty office needs no frames', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { seed: 1, scene: 'office' });
    const tr = new ActivityTracker();
    const act = tr.scan(sim.list, opts(sim), newActivity());
    expect(act).toEqual({ working: false, ambient: false, slow: false, nextIn: Infinity });
    expect(tr.differs(sim.list, opts(sim), [sim.doorOpen])).toBe(true);
    tr.commit();
    run(sim, 3000);
    expect(tr.differs(sim.list, opts(sim), [sim.doorOpen])).toBe(false);
  });

  it('someone walking in moves; once at their place they stand still', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { seed: 3, scene: 'office' });
    // (the first feed places everyone directly: an empty office first)
    sim.setAgents([], NOW);
    sim.setAgents([snap('w', { statusSince: NOW - 1000 })], NOW);
    const tr = new ActivityTracker();
    // a new person is motion before their first step
    expect(tr.moved(sim.list)).toBe(true);
    let movedSteps = 0;
    for (let i = 0; i < 30 * 30; i++) {
      tr.mark(sim.list);
      sim.update(STEP);
      if (tr.moved(sim.list)) movedSteps++;
    }
    expect(movedSteps).toBeGreaterThan(30);
    const a = sim.list[0]!;
    expect(a.atSpot).toBe(true);
    tr.mark(sim.list);
    sim.update(STEP);
    expect(tr.moved(sim.list)).toBe(false);
    // at work: the room's own animations run, and the sprite declares its next frame
    const act = tr.scan(sim.list, opts(sim), newActivity());
    expect(act.working).toBe(true);
    expect(act.nextIn).toBeGreaterThan(0);
    expect(act.nextIn).toBeLessThan(2000);
  });

  it('a calm person breathes and blinks on declared deadlines, not every frame', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { seed: 5, scene: 'office' });
    sim.setAgents([calm('c')], NOW);
    run(sim, 500);
    const tr = new ActivityTracker();
    const act = tr.scan(sim.list, opts(sim), newActivity());
    expect(act.working).toBe(false);
    expect(act.ambient).toBe(false);
    expect(act.nextIn).toBeGreaterThan(0);
    expect(act.nextIn).toBeLessThanOrEqual(1500);
    // the signature changes exactly when a sprite frame does (or the person does something)
    tr.differs(sim.list, opts(sim), []);
    tr.commit();
    const a = sim.list[0]!;
    const before = a.t;
    const wait = act.nextIn;
    run(sim, Math.max(0, wait - 2 * STEP));
    if (a.pose === 'idle' && a.micro === 'none' && a.gesture === 'none') expect(tr.differs(sim.list, opts(sim), [])).toBe(false);
    run(sim, 3 * STEP);
    expect(a.t - before).toBeGreaterThanOrEqual(wait);
    expect(tr.differs(sim.list, opts(sim), [])).toBe(true);
  });

  it('reduced motion: a calm person holds still — a static scene', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { seed: 5, scene: 'office', reduced: true });
    sim.setAgents([calm('c')], NOW);
    run(sim, 500);
    const tr = new ActivityTracker();
    const act = tr.scan(sim.list, opts(sim, true), newActivity());
    expect(act).toEqual({ working: false, ambient: false, slow: false, nextIn: Infinity });
  });

  it('a wait declares when its pulse ring starts, then steps on the slow long-wait clock (not in reduced motion)', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { seed: 7, scene: 'office' });
    sim.setAgents([snap('q', { status: 'waiting', activity: 'none', statusSince: NOW - 30_000, waiting: { reason: 'permission', certain: true } })], NOW);
    run(sim, 1000);
    const a = sim.list[0]!;
    expect(a.atSpot).toBe(true);
    const tr = new ActivityTracker();
    const act = tr.scan(sim.list, opts(sim), newActivity());
    // the "!" bobs on its own period
    expect(act.nextIn).toBeLessThanOrEqual(BOB_PERIOD_MS);
    expect(act.ambient).toBe(false);
    const ringIn = a.levelSince + PULSE_AFTER_MS - sim.time;
    expect(ringIn).toBeGreaterThan(0);
    run(sim, ringIn + 100);
    // the ring is no continuous effect: everything about the long wait waits for the next step
    const long = tr.scan(sim.list, opts(sim), newActivity());
    expect(long.ambient).toBe(false);
    expect(long.slow).toBe(true);
    expect(long.nextIn).toBeGreaterThan(0);
    expect(long.nextIn).toBeLessThanOrEqual(SLOW_STEP_MS.office + SLOW_STEP_LAG_MS);
    // the widget's slow clock is slower still
    const w = tr.scan(sim.list, opts(sim, false, true), newActivity());
    expect(w.ambient).toBe(false);
    expect(w.nextIn).toBeLessThanOrEqual(SLOW_STEP_MS.widget + SLOW_STEP_LAG_MS);
    // reduced motion: the ring and the bob are still
    const r = tr.scan(sim.list, opts(sim, true), newActivity());
    expect(r.ambient).toBe(false);
    expect(r.slow).toBe(false);
    expect(r.nextIn).toBe(Infinity);
  });

  it('an office speech bubble declares the start of its fade, then fades as a continuous effect', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { seed: 9, scene: 'office' });
    sim.setAgents([calm('c')], NOW);
    run(sim, 500);
    const a = sim.list[0]!;
    a.bubble = 'hello';
    a.bubbleUntil = sim.time + 3000;
    const tr = new ActivityTracker();
    const act = tr.scan(sim.list, opts(sim), newActivity());
    expect(act.nextIn).toBeLessThanOrEqual(2600);
    a.bubbleUntil = sim.time + 300;
    expect(tr.scan(sim.list, opts(sim), newActivity()).ambient).toBe(true);
    // the widget draws no office bubbles
    expect(tr.scan(sim.list, opts(sim, false, true), newActivity()).ambient).toBe(false);
  });

  it('the widget: same rules for its people', () => {
    const sim = new OfficeSim(WIDGET_WORLD, { seed: 2, scene: 'widget' });
    sim.setAgents([calm('c'), snap('w')], NOW);
    run(sim, 2000);
    const tr = new ActivityTracker();
    const act = tr.scan(sim.list, opts(sim, false, true), newActivity());
    expect(act.working).toBe(true);
    expect(act.nextIn).toBeLessThan(2000);
  });

  it("(v0.3.0) a beat's timed hold declares when it ends", () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 1 });
    sim.setAgents([calm('a')], NOW);
    run(sim, 500);
    const a = sim.actors.get('a')!;
    const tr = new ActivityTracker();
    const before = tr.scan(sim.list, opts(sim), newActivity()).nextIn;
    a.script = { def: { kind: 'bind', actor: 'colleague', under: ['idle'], steps: [] }, i: 0, until: sim.time + 40, target: null, colleague: 'a', notebook: false, cut: false };
    const got = tr.scan(sim.list, opts(sim), newActivity()).nextIn;
    expect(got).toBeLessThanOrEqual(40);
    expect(got).toBe(Math.min(before, 40));
    // a hold for as long as the state lasts declares nothing of its own
    a.script.until = Infinity;
    expect(tr.scan(sim.list, opts(sim), newActivity()).nextIn).toBe(before);
  });
});

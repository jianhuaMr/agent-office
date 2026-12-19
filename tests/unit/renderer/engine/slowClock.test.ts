import { describe, expect, it } from 'vitest';
import type { AgentSnapshot } from '@shared/types';
import { ActivityTracker, newActivity, type ScanOptions } from '../../../../src/renderer/src/engine/loop/activity';
import { FrameScheduler, type FrameTier } from '../../../../src/renderer/src/engine/loop/scheduler';
import {
  isLongWait,
  isNapping,
  SLOW_STEP_MS,
  markerBob,
  newVisual,
  PULSE_AFTER_MS,
  pulsePhase,
  resolveVisual,
  sweatStep
} from '../../../../src/renderer/src/engine/render/scene';
import { OfficeSim } from '../../../../src/renderer/src/engine/sim/sim';
import { OFFICE_WORLD } from '../../../../src/renderer/src/engine/world/officeMap';
import { WIDGET_WORLD } from '../../../../src/renderer/src/engine/world/widgetMap';

/*
 * (v0.3.0) A long wait (needing the user for 2 minutes or more) and a nap can last all day. Their
 * pulse ring, sprite, "!" bob, sweat and "zZ" step on one slow clock, so a room where only these
 * move costs at most 4 frames per second in the office and 2 in the widget — not the 12 / 8 fps
 * of continuous in-place animation. Reduced motion: drawn still, no frames are painted for them.
 */

const NOW = 1_765_000_000_000;
const SIM_STEP = 1000 / 30;
const VSYNC = 1000 / 60;
/** the engine's caps (engine.ts fpsCap / AMBIENT_FPS) */
const RATES = {
  office: { motionFps: 30, ambientFps: 12, probeMs: 1000 },
  widget: { motionFps: 15, ambientFps: 8, probeMs: 1000 },
  officeReduced: { motionFps: 20, ambientFps: 12, probeMs: 1000 },
  widgetReduced: { motionFps: 10, ambientFps: 8, probeMs: 1000 }
};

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

const waiting = (id: string): AgentSnapshot => snap(id, { status: 'waiting', activity: 'none', statusSince: NOW - 30_000, waiting: { reason: 'permission', certain: true } });
const maybe = (id: string): AgentSnapshot => snap(id, { status: 'waiting', activity: 'none', statusSince: NOW - 30_000, waiting: { reason: 'question', certain: false } });
/** resting for long (z1 and z2 have the napping habit: asleep on the sofa) */
const resting = (id: string): AgentSnapshot => snap(id, { status: 'resting', activity: 'none', statusSince: NOW - 3_600_000, lastActivityAt: NOW - 3_600_000 });
const failed = (id: string): AgentSnapshot => snap(id, { status: 'error', activity: 'none', statusSince: NOW - 30_000 });

interface LoopResult {
  fps: number;
  tiers: Set<FrameTier>;
  ambientFrames: number;
}

/**
 * The engine's loop (engine.ts tick), without a canvas: advance the simulation by the time since
 * the last wake in whole steps, see who moved, ask the tracker what the people need, let the
 * scheduler decide, wake at the planned time on the next vsync (a timer, then an animation frame).
 */
class Loop {
  readonly sim: OfficeSim;
  readonly tr = new ActivityTracker();
  readonly sched: FrameScheduler;
  private acc = 0;
  private ts = 0;
  private next = 0;

  constructor(
    readonly widget: boolean,
    readonly reduced: boolean,
    agents: AgentSnapshot[]
  ) {
    this.sim = new OfficeSim(widget ? WIDGET_WORLD : OFFICE_WORLD, { seed: 11, scene: widget ? 'widget' : 'office', reduced });
    this.sim.setAgents(agents, NOW);
    this.sched = new FrameScheduler(widget ? (reduced ? RATES.widgetReduced : RATES.widget) : reduced ? RATES.officeReduced : RATES.office);
  }

  private opts(): ScanOptions {
    return { reduced: this.reduced, focus: false, widget: this.widget, time: this.sim.time };
  }

  run(ms: number): LoopResult {
    const end = this.ts + ms;
    const f0 = this.sched.counters.frames;
    const a0 = this.sched.counters.byReason.ambient;
    const tiers = new Set<FrameTier>();
    while (true) {
      const at = Math.max(this.ts + 1, this.next - 4);
      const t = Math.ceil(at / VSYNC - 1e-6) * VSYNC;
      if (t >= end) break;
      this.acc += t - this.ts;
      this.ts = t;
      this.tr.mark(this.sim.list);
      while (this.acc >= SIM_STEP) {
        this.sim.update(SIM_STEP);
        this.acc -= SIM_STEP;
      }
      const motion = this.tr.moved(this.sim.list);
      const act = this.tr.scan(this.sim.list, this.opts(), newActivity());
      const live = motion || act.working;
      const d = this.sched.decide(t, { motion, ambient: act.ambient || live, nextAt: t + Math.max(0, act.nextIn) }, this.tr.differs(this.sim.list, this.opts(), []));
      if (d.paint) {
        this.tr.differs(this.sim.list, this.opts(), []);
        this.tr.commit();
      }
      tiers.add(d.tier);
      this.next = d.next;
    }
    this.ts = end;
    return { fps: (this.sched.counters.frames - f0) / (ms / 1000), tiers, ambientFrames: this.sched.counters.byReason.ambient - a0 };
  }
}

/** settle (walk in, sit down), then run past the start of the pulse ring */
function longWaitLoop(widget: boolean, reduced: boolean, agents: AgentSnapshot[]): Loop {
  const l = new Loop(widget, reduced, agents);
  l.run(PULSE_AFTER_MS + 10_000);
  for (const a of l.sim.list) expect(isLongWait(a, l.sim.time)).toBe(true);
  return l;
}

describe('long wait: the slow clock', () => {
  it('the ring steps through 8 phases a breath in the office and 4 in the widget; reduced motion holds one', () => {
    const phases = (step: number, reduced: boolean): Set<number> => {
      const s = new Set<number>();
      for (let t = 0; t < 4000; t += 10) s.add(pulsePhase(t, step, reduced));
      return s;
    };
    expect([...phases(SLOW_STEP_MS.office, false)].sort()).toEqual([0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875]);
    expect([...phases(SLOW_STEP_MS.widget, false)].sort()).toEqual([0, 0.25, 0.5, 0.75]);
    expect([...phases(SLOW_STEP_MS.office, true)]).toEqual([0.35]);
    // constant between two steps
    expect(pulsePhase(1000, 250, false)).toBe(pulsePhase(1249, 250, false));
    expect(pulsePhase(1250, 250, false)).not.toBe(pulsePhase(1249, 250, false));
  });

  it('a long wait\'s sprite, bob and sweat change only on a step of the shared clock', () => {
    const l = longWaitLoop(false, false, [waiting('w'), failed('e')]);
    const v = newVisual();
    for (const a of l.sim.list) {
      const step = SLOW_STEP_MS.office;
      const base = Math.ceil(l.sim.time / step) * step + 1;
      const at = (dt: number): string => {
        // the actor's own clock runs with the sim clock
        const t0 = a.t;
        a.t = t0 + dt;
        const out = `${resolveVisual(a, false, v, false, false, base + dt).fi}|${markerBob(a, base + dt, false)}|${sweatStep(a, base + dt, false)}`;
        a.t = t0;
        return out;
      };
      for (let k = 0; k < 8; k++) {
        const first = at(k * step);
        for (let dt = 0; dt < step - 1; dt += 7) expect(at(k * step + dt)).toBe(first);
      }
      // the next step is declared exactly
      expect(resolveVisual(a, false, v, false, false, base).untilNext).toBe(step - 1);
    }
  });
});

describe('long wait: frames', () => {
  it('office: a waiting and a failed person, both past 2 minutes, cost at most 4 fps — not the 12 fps ambient tier', () => {
    const l = longWaitLoop(false, false, [waiting('w'), failed('e')]);
    const r = l.run(20_000);
    expect(r.ambientFrames).toBe(0);
    expect(r.tiers.has('ambient')).toBe(false);
    expect(r.fps).toBeLessThanOrEqual(4.05);
    // the indicator still moves: about one frame per step
    expect(r.fps).toBeGreaterThanOrEqual(3.5);
  });

  it('office: more people in a long wait share the clock (still at most 4 fps)', () => {
    const l = longWaitLoop(false, false, [waiting('w1'), failed('e1'), maybe('m1'), waiting('w2'), failed('e2')]);
    const r = l.run(20_000);
    expect(r.fps).toBeLessThanOrEqual(4.05);
    expect(r.fps).toBeGreaterThanOrEqual(3.5);
  });

  it('widget: at most 2 fps', () => {
    const l = longWaitLoop(true, false, [waiting('w'), failed('e')]);
    const r = l.run(20_000);
    expect(r.ambientFrames).toBe(0);
    expect(r.fps).toBeLessThanOrEqual(2.05);
    expect(r.fps).toBeGreaterThanOrEqual(1.75);
  });

  it('reduced motion: a still indicator, no frames for it', () => {
    for (const widget of [false, true]) {
      const l = longWaitLoop(widget, true, [waiting('w'), failed('e')]);
      const r = l.run(20_000);
      expect(r.fps).toBe(0);
    }
  });

  it('a nap: the "zZ" rises on the slow clock — at most 4 fps in the office, 2 in the widget, none in reduced motion', () => {
    for (const [widget, cap] of [
      [false, 4.05],
      [true, 2.05]
    ] as const) {
      const l = new Loop(widget, false, [resting('z1'), resting('z2')]);
      l.run(30_000);
      expect(l.sim.list.length).toBe(2);
      for (const a of l.sim.list) expect(isNapping(a)).toBe(true);
      const r = l.run(20_000);
      expect(r.ambientFrames).toBe(0);
      expect(r.fps).toBeLessThanOrEqual(cap);
      expect(r.fps).toBeGreaterThanOrEqual(cap - 0.6);
      const q = new Loop(widget, true, [resting('z1'), resting('z2')]);
      q.run(30_000);
      expect(q.run(20_000).fps).toBe(0);
    }
  });

  it('long waits and naps together share the clock', () => {
    const l = new Loop(false, false, [waiting('w'), failed('e'), resting('z1')]);
    l.run(PULSE_AFTER_MS + 10_000);
    expect(l.sim.list.filter((a) => isNapping(a)).length).toBe(1);
    expect(l.sim.list.filter((a) => isLongWait(a, l.sim.time)).length).toBe(2);
    const r = l.run(20_000);
    expect(r.fps).toBeLessThanOrEqual(4.05);
  });

  it('someone walking in still gets the motion tier', () => {
    const l = longWaitLoop(false, false, [waiting('w'), failed('e')]);
    l.sim.setAgents([waiting('w'), failed('e'), snap('n', { statusSince: NOW + l.sim.time - 1000 })], NOW + l.sim.time);
    const r = l.run(3000);
    expect(r.tiers.has('motion')).toBe(true);
    expect(r.fps).toBeGreaterThan(12);
  });
});

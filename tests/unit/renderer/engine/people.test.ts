import { describe, expect, it } from 'vitest';
import type { AgentSnapshot } from '@shared/types';
import { buildDemoDirectory, DEMO_DEPARTMENTS } from '@shared/demoStaff';
import { traitsOf, type BreakSpot, type RestHabit, type StaffTraits, type WalkStyle } from '@shared/staff';
import { appearanceFor, appearanceKey, PANTS_COLORS, SHIRT_COLORS } from '../../../../src/renderer/src/engine/core/appearance';
import { spritesFor } from '../../../../src/renderer/src/engine/render/characters';
import { pickBreakSpot, PREFERRED_BREAK_SHARE, WALK_SPEED_MUL } from '../../../../src/renderer/src/engine/sim/life';
import { OfficeSim, type Actor } from '../../../../src/renderer/src/engine/sim/sim';
import { planWidgetSeats } from '../../../../src/renderer/src/engine/sim/widgetSeats';
import { OFFICE_WORLD } from '../../../../src/renderer/src/engine/world/officeMap';
import { WIDGET_WORLD } from '../../../../src/renderer/src/engine/world/widgetMap';

/* (WP10 / WP12) the people: the delivery ritual, personality on the way to a break, wardrobe */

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
    capabilities: { canMessage: false, canInterrupt: false, canApprove: false },
    ...patch
  };
}

const delivered = (at: number) => ({ at, durationSec: 120, summary: 'report.xlsx', edits: 2, commands: 1 });

function run(sim: OfficeSim, ms: number, each?: () => void): void {
  for (let t = 0; t < ms; t += STEP) {
    sim.update(STEP);
    each?.();
  }
}

/** a seed whose derived traits match */
function seedWith(pred: (t: StaffTraits) => boolean, from = 100): number {
  for (let s = from; s < from + 100_000; s++) if (pred(traitsOf(s))) return s;
  throw new Error('no seed');
}

/** mulberry32, a fixed sequence for the distribution checks */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** a working agent at its desk whose turn ends now with a deliverable */
function finishTurn(sim: OfficeSim, id: string, extra: Partial<AgentSnapshot> = {}): Actor {
  sim.setAgents([snap(id, extra)], NOW);
  run(sim, 2000);
  sim.setAgents([snap(id, { ...extra, status: 'done', activity: 'none', statusSince: NOW + 2000, delivery: delivered(NOW + 2000) })], NOW + 2000);
  return sim.actors.get(id)!;
}

describe('(WP10) the delivery ritual in the office', () => {
  it('stretch, put-down, then the deliverable lies on the desk; after ~30 s the person goes on a break and it stays', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 3 });
    const a = finishTurn(sim, 'a');
    const home = sim.seating.homeOf('a')!;
    expect(a.placed).toBe(false);
    const poses: string[] = [];
    run(sim, 3000, () => {
      if (poses[poses.length - 1] !== a.pose) poses.push(a.pose);
    });
    expect(poses).toEqual(['stretch', 'putDown', 'idle']);
    expect(a.placed).toBe(true);
    expect(sim.events.filter((e) => e.type === 'placed' && e.id === 'a')).toHaveLength(1);
    // still at the desk for the first half minute
    run(sim, 20_000);
    expect(a.spot?.id).toBe(home.id);
    // then a break: the person leaves, the deliverable stays on the desk (and the desk stays theirs)
    run(sim, 30_000);
    expect(a.spot?.id).not.toBe(home.id);
    expect(['idle', 'sofa']).toContain(a.spot?.kind);
    expect(a.placed).toBe(true);
    expect(sim.seating.homeOf('a')?.id).toBe(home.id);
  });

  it('focus mode and reduced motion: no stretch, the deliverable is there at once', () => {
    for (const opts of [{ focus: true }, { reduced: true }]) {
      const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 3, ...opts });
      const a = finishTurn(sim, 'a');
      expect(a.placed).toBe(true);
      const poses = new Set<string>();
      run(sim, 3000, () => poses.add(a.pose));
      expect(poses.has('stretch')).toBe(false);
      expect(poses.has('putDown')).toBe(false);
    }
  });

  it('switching reduced motion on mid-ritual puts the deliverable down at once', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 3 });
    const a = finishTurn(sim, 'a');
    run(sim, 400);
    expect(a.ritual).toBe('stretch');
    sim.setReducedMotion(true);
    expect(a.placed).toBe(true);
    expect(a.ritual).toBe('none');
  });

  it('a deliverable seen on the first frame is already on the desk (no ritual replayed)', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 3 });
    sim.setAgents([snap('a', { status: 'idle', activity: 'none', statusSince: NOW - 600_000, delivery: delivered(NOW - 600_000) })], NOW);
    const a = sim.actors.get('a')!;
    expect(a.placed).toBe(true);
    expect(a.ritual).toBe('none');
  });

  it('a new prompt during the stretch (delivery still listed): it is put down, the person thinks at once', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 3 });
    const a = finishTurn(sim, 'a');
    run(sim, 400);
    sim.setAgents([snap('a', { status: 'working', statusSince: NOW + 2400, delivery: delivered(NOW + 2000) })], NOW + 2400);
    run(sim, 200);
    expect(a.placed).toBe(true);
    expect(a.ritual).toBe('none');
    expect(a.pose).toBe('think');
    expect(a.beh.lamp).toBe('on');
  });

  it('a new prompt during the stretch (the registry clears the delivery): no deliverable, no ritual, at work', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 3 });
    const a = finishTurn(sim, 'a');
    run(sim, 400);
    expect(a.ritual).toBe('stretch');
    sim.events.length = 0;
    sim.setAgents([snap('a', { status: 'working', statusSince: NOW + 2400 })], NOW + 2400);
    run(sim, 2000);
    expect(a.ritual).toBe('none');
    expect(a.placed).toBe(false);
    expect(sim.events.some((e) => e.type === 'placed')).toBe(false);
    expect(a.pose).toBe('think');
  });

  it('the desk moves during the stretch: nothing appears on the new desk until the ritual is played there', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 3 });
    const a = finishTurn(sim, 'a');
    run(sim, 300);
    expect(a.ritual).toBe('stretch');
    const old = sim.seating.homeOf('a')!;
    const other = sim.seating.spots('desk').find((s) => s.id !== old.id && sim.seating.isFree(s.id) && Math.abs(s.tx - old.tx) + Math.abs(s.ty - old.ty) > 10)!;
    sim.seating.release('a');
    sim.seating.assignTo('a', other);
    a.dirty = true;
    let placedAway = false;
    const poses: string[] = [];
    run(sim, 20_000, () => {
      if (a.placed && !(a.atSpot && a.spot?.id === other.id)) placedAway = true;
      if (a.atSpot && a.spot?.id === other.id && poses[poses.length - 1] !== a.pose) poses.push(a.pose);
    });
    expect(placedAway).toBe(false);
    // (the arrival frame may show the person idle before the stretch starts)
    expect(poses.filter((p) => p !== 'idle').slice(0, 2)).toEqual(['stretch', 'putDown']);
    expect(a.placed).toBe(true);
  });

  it('reduced motion: no stretch gestures or habit gestures; switching it on ends a running one', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 4, reduced: true });
    const crew = Array.from({ length: 10 }, (_, i) => snap(`r${i}`, { avatarSeed: 300 + i * 17, status: 'idle', activity: 'none', statusSince: NOW - 5000 }));
    sim.setAgents(crew, NOW);
    let gestures = 0;
    run(sim, 60_000, () => {
      for (const a of sim.list) if (a.gesture !== 'none' || a.pose === 'stretch') gestures++;
    });
    expect(gestures).toBe(0);
    const sim2 = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 4 });
    sim2.setAgents(crew, NOW);
    for (let t = 0; t < 240_000 && !sim2.list.some((a) => a.gesture !== 'none'); t += STEP) sim2.update(STEP);
    expect(sim2.list.some((a) => a.gesture !== 'none')).toBe(true);
    sim2.setReducedMotion(true);
    expect(sim2.list.every((a) => a.gesture === 'none')).toBe(true);
  });

  it('a person who starts waiting stops looking round at once (the raised hand shows)', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 3 });
    sim.setAgents([snap('a')], NOW);
    const a = sim.actors.get('a')!;
    run(sim, 500);
    a.micro = 'look';
    a.microUntil = sim.time + 2000;
    sim.setAgents([snap('a', { status: 'waiting', statusSince: NOW + 500, waiting: { reason: 'permission', certain: true } })], NOW + 500);
    expect(a.micro).toBe('none');
    run(sim, STEP);
    expect(a.pose).toBe('raiseHand');
  });

  it('after focus mode the idle go back to their breaks', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 3 });
    sim.setAgents([snap('a', { status: 'idle', activity: 'none', statusSince: NOW - 120_000 })], NOW);
    const a = sim.actors.get('a')!;
    run(sim, 20_000);
    expect(['idle', 'sofa']).toContain(a.spot?.kind);
    sim.setFocus(true);
    run(sim, 20_000);
    expect(a.spot?.kind).toBe('desk');
    sim.setFocus(false);
    run(sim, 20_000);
    expect(['idle', 'sofa']).toContain(a.spot?.kind);
  });

  it('nobody stands alone in the chat corner, even when it is the only free spot', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 3 });
    for (const k of ['idle', 'sofa'] as const) {
      for (const s of sim.seating.spots(k)) if (s.prop !== 'chat') sim.seating.reserveTemp(`hold:${s.id}`, [k], () => s);
    }
    sim.setAgents([snap('a', { status: 'idle', activity: 'none', statusSince: NOW - 120_000 })], NOW);
    const a = sim.actors.get('a')!;
    run(sim, 20_000);
    expect(a.spot?.prop).not.toBe('chat');
    expect(a.spot?.kind).toBe('desk');
  });

  it('opening the deliverable does not call a person back from the break (idle time counts from the turn end)', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 3 });
    const a = finishTurn(sim, 'a');
    const T = NOW + 2000;
    run(sim, 20_000);
    // the registry: done → idle after 20 s, statusSince = turn end + 20 s
    sim.setAgents([snap('a', { status: 'idle', activity: 'none', statusSince: T + 20_000, delivery: delivered(T) })], T + 20_000);
    run(sim, 16_000);
    expect(['idle', 'sofa']).toContain(a.spot?.kind);
    // the user opens the deliverable at T + 36 s
    sim.setAgents([snap('a', { status: 'idle', activity: 'none', statusSince: T + 20_000 })], T + 36_000);
    let back = false;
    run(sim, 20_000, () => {
      if (a.spot?.kind === 'desk') back = true;
    });
    expect(back).toBe(false);
  });
});

describe('(WP10) widget island: the kept desk', () => {
  it('a delivered person may take a break while the desk (and its deliverable) stays theirs', () => {
    const sim = new OfficeSim(WIDGET_WORLD, { scene: 'widget', seed: 5 });
    sim.setAgents([snap('d', { status: 'idle', activity: 'none', statusSince: NOW - 600_000, delivery: delivered(NOW - 600_000) })], NOW);
    const a = sim.actors.get('d')!;
    const home = sim.seating.homeOf('d')!;
    expect(home.kind).toBe('desk');
    let away = false;
    run(sim, 600_000, () => {
      if (a.spot && a.spot.id !== home.id) away = true;
      expect(sim.seating.homeOf('d')?.id).toBe(home.id);
    });
    expect(away).toBe(true);
    expect(a.placed).toBe(true);
  });

  it('priority seating: working newcomers do not take the desk of an unseen deliverable', () => {
    const seats = [
      { id: 'd', rank: 3 },
      { id: 'w', rank: 5 }
    ];
    const prev = new Map([['d', { tier: 'desk' as const, since: 0 }]]);
    const plan = planWidgetSeats(seats, prev, { desks: 1, lounge: 0, now: 600_000 });
    expect(plan.get('d')?.tier).toBe('desk');
    expect(plan.get('w')?.tier).toBe(null);
  });
});

describe('(WP12) personality', () => {
  it('about 60% of breaks go to the preferred spot (fixed seed)', () => {
    const free = ['idle:coffee', 'idle:window0', 'idle:books', 'idle:water', 'sofa:0', 'sofa:1'].map((id) => ({ id }));
    const pref = new Set(['idle:coffee']);
    const r = rng(42);
    let hit = 0;
    const N = 4000;
    for (let i = 0; i < N; i++) if (pref.has(pickBreakSpot(free, pref, r)!.id)) hit++;
    expect(hit / N).toBeGreaterThan(PREFERRED_BREAK_SHARE - 0.04);
    expect(hit / N).toBeLessThan(PREFERRED_BREAK_SHARE + 0.04);
    // only preferred spots free, or none of them: always a spot
    expect(pickBreakSpot([{ id: 'idle:coffee' }], pref, r)?.id).toBe('idle:coffee');
    expect(pickBreakSpot([{ id: 'idle:books' }], pref, r)?.id).toBe('idle:books');
  });

  it('in the office, the preferred break spot wins about 60% of breaks', () => {
    const seed = seedWith((t) => t.breakSpot === 'coffee');
    let hit = 0;
    let n = 0;
    for (let s = 1; s <= 40; s++) {
      const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: s });
      sim.setAgents([snap('a', { avatarSeed: seed, status: 'idle', activity: 'none', statusSince: NOW - 60_000 })], NOW);
      const a = sim.actors.get('a')!;
      run(sim, 20_000);
      if (a.spot?.kind !== 'idle' && a.spot?.kind !== 'sofa') continue;
      n++;
      if (a.spot.id === 'idle:coffee') hit++;
    }
    expect(n).toBeGreaterThan(30);
    expect(hit / n).toBeGreaterThan(0.4);
    expect(hit / n).toBeLessThan(0.85);
  });

  it('walking styles: brisk is faster than steady, leisurely slower; each has its own walk cycle', () => {
    const times = new Map<WalkStyle, number>();
    const poses = new Map<WalkStyle, Set<string>>();
    for (const style of ['brisk', 'steady', 'bouncy', 'leisurely'] as const) {
      const seed = seedWith((t) => t.walk === style);
      const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 1 });
      sim.setAgents([snap('a', { avatarSeed: seed })], NOW);
      // later: arrives from the elevator and walks to the desk
      sim.setAgents([snap('a', { avatarSeed: seed }), snap('b', { avatarSeed: seed, statusSince: NOW - 1000 })], NOW);
      const b = sim.actors.get('b')!;
      const seen = new Set<string>();
      let t = 0;
      while (!b.atSpot && t < 60_000) {
        sim.update(STEP);
        t += STEP;
        if (b.phase === 'walking') seen.add(b.pose);
      }
      times.set(style, t);
      poses.set(style, seen);
    }
    expect(times.get('brisk')!).toBeLessThan(times.get('steady')!);
    expect(times.get('leisurely')!).toBeGreaterThan(times.get('steady')!);
    expect([...poses.get('brisk')!]).toEqual(['walkBrisk']);
    expect([...poses.get('steady')!]).toEqual(['walk']);
    expect([...poses.get('bouncy')!]).toEqual(['walkBouncy']);
    expect([...poses.get('leisurely')!]).toEqual(['walkSlow']);
    expect(WALK_SPEED_MUL.brisk).toBeLessThan(1.4);
    expect(WALK_SPEED_MUL.leisurely).toBeGreaterThan(0.6);
  });

  it('reduced motion: everybody walks the plain cycle', () => {
    const seed = seedWith((t) => t.walk === 'bouncy');
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 1, reduced: true });
    sim.setAgents([snap('a')], NOW);
    sim.setAgents([snap('a'), snap('b', { avatarSeed: seed, statusSince: NOW - 1000 })], NOW);
    const b = sim.actors.get('b')!;
    const seen = new Set<string>();
    run(sim, 3000, () => {
      if (b.phase === 'walking') seen.add(b.pose);
    });
    expect([...seen]).toEqual(['walk']);
  });

  it('rest habits: a napper sleeps on the sofa, the others rest their own way in the lounge', () => {
    const expected: Record<RestHabit, string[]> = { nap: ['sleep'], read: ['book'], phone: ['phone'], stretch: ['stretch'] };
    for (const habit of ['nap', 'read', 'phone', 'stretch'] as const) {
      const seed = seedWith((t) => t.restHabit === habit);
      const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 2 });
      sim.setAgents([snap('a', { avatarSeed: seed, status: 'resting', activity: 'none', statusSince: NOW - 600_000 })], NOW);
      const a = sim.actors.get('a')!;
      const seen = new Set<string>();
      run(sim, habit === 'stretch' ? 180_000 : 40_000, () => {
        if (a.atSpot && a.spot?.kind !== 'desk') seen.add(a.pose);
      });
      expect(a.spot?.kind === 'sofa' || a.spot?.kind === 'idle').toBe(true);
      if (habit === 'nap') expect(a.spot?.kind).toBe('sofa');
      expect([...seen].some((p) => expected[habit].includes(p))).toBe(true);
      expect(seen.has('type')).toBe(false);
    }
  });

  it('a habit pose only at a break spot: at the desk (island, focus mode) a resting person sits idle', () => {
    for (const habit of ['stretch', 'read', 'phone'] as const) {
      const seed = seedWith((t) => t.restHabit === habit);
      const r = snap('a', { avatarSeed: seed, status: 'resting', activity: 'none', statusSince: NOW - 600_000 });
      for (const sim of [new OfficeSim(WIDGET_WORLD, { scene: 'widget', seed: 2 }), new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 2, focus: true })]) {
        sim.setAgents([r], NOW);
        const a = sim.actors.get('a')!;
        let habitAtDesk = 0;
        let frames = 0;
        run(sim, 60_000, () => {
          if (!a.atSpot || a.spot?.kind !== 'desk') return;
          frames++;
          if (a.pose === 'book' || a.pose === 'phone' || (a.pose === 'stretch' && a.gesture !== 'stretch')) habitAtDesk++;
        });
        expect(frames).toBeGreaterThan(0);
        expect(habitAtDesk).toBe(0);
      }
    }
  });

  it('the island: someone working at the coffee spot works on a tablet facing the room, not a break pose', () => {
    const sim = new OfficeSim(WIDGET_WORLD, { scene: 'widget', seed: 1 });
    const acts = ['writing', 'reading', 'thinking', 'running', 'writing', 'reading', 'writing', 'reading', 'writing'] as const;
    sim.setAgents(acts.map((activity, i) => snap(`m${i}`, { activity, statusSince: NOW - 60_000 - i })), NOW);
    run(sim, 8000);
    const standing = sim.list.filter((a) => a.atSpot && a.spot?.kind === 'idle' && a.seat === 'stand');
    expect(standing.length).toBeGreaterThan(0);
    for (const a of standing) {
      expect(['tablet', 'think', 'phoneCall'], a.id).toContain(a.pose);
      expect(a.facing, a.id).toBe('down');
    }
  });

  it('working at a standing desk looks like work (typing / reading), never the phone of a break', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 1 });
    const crew = Array.from({ length: 44 }, (_, i) => snap(`p${i}`, { activity: 'writing' }));
    sim.setAgents(crew, NOW);
    run(sim, 1000);
    const standing = sim.list.filter((a) => a.spot?.id.startsWith('extra:'));
    expect(standing.length).toBeGreaterThan(0);
    for (const a of standing) expect(a.pose).toBe(a.beh.pose);
    for (const a of sim.list) expect(a.pose).not.toBe('phone');
  });

  it('StaffInfo.traits wins over the seed', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 2 });
    const seed = seedWith((t) => t.breakSpot !== 'window' && t.restHabit !== 'nap');
    const base = snap('a', { avatarSeed: seed, project: { key: DEMO_DEPARTMENTS[0]!.cwd, cwd: DEMO_DEPARTMENTS[0]!.cwd, name: 'demo' }, status: 'resting', activity: 'none', statusSince: NOW - 600_000 });
    const { directory, byAgent } = buildDemoDirectory([base], NOW, 'zh-CN');
    const st = directory.staff.find((s) => s.id === byAgent['a']!.staffId)!;
    st.traits = { ...st.traits, breakSpot: 'window' as BreakSpot, restHabit: 'nap' };
    sim.seating.setStaff(directory);
    sim.setAgents([{ ...base, ...byAgent['a']! }], NOW);
    const a = sim.actors.get('a')!;
    run(sim, 40_000);
    expect(a.traits.restHabit).toBe('nap');
    expect(a.spot?.kind).toBe('sofa');
  });
});

describe('(WP12) a wardrobe override dresses the person without interrupting them', () => {
  /** the real engine in node: stub canvases, a hidden document (no rendering, no frames) */
  async function engineInNode() {
    const ctx = new Proxy({}, { get: () => () => ({ width: 0, data: new Uint8ClampedArray(4) }), set: () => true });
    const mk = (): unknown => ({ getContext: () => ctx, addEventListener() {}, removeEventListener() {}, getBoundingClientRect: () => ({ width: 960, height: 600 }), width: 0, height: 0, style: {} });
    (globalThis as { document?: unknown }).document = { hidden: true, addEventListener() {}, removeEventListener() {}, createElement: () => mk() };
    const { createOfficeEngine } = await import('../../../../src/renderer/src/engine');
    const engine = createOfficeEngine({ canvas: mk() as HTMLCanvasElement, scene: 'office', locale: 'zh-CN', now: () => NOW });
    return { engine, sim: (engine as unknown as { sim: OfficeSim }).sim };
  }

  it('setStaff with a new override: a new sprite, while the walk goes on (same target, path and progress)', async () => {
    const { engine, sim } = await engineInNode();
    try {
      const cwd = DEMO_DEPARTMENTS[0]!.cwd;
      const proj = { key: cwd, cwd, name: 'demo' };
      const first = snap('a', { project: proj });
      const walker = snap('b', { project: proj, statusSince: NOW - 1000 });
      const { directory, byAgent } = buildDemoDirectory([first, walker], NOW, 'zh-CN');
      const bind = (x: AgentSnapshot): AgentSnapshot => ({ ...x, ...byAgent[x.id]! });
      engine.setStaff(directory);
      engine.setAgents([bind(first)]);
      engine.setAgents([bind(first), bind(walker)]);
      const b = sim.actors.get('b')!;
      run(sim, 1500);
      expect(b.phase).toBe('walking');
      const before = { spot: b.spot?.id, path: b.path.slice(), pathI: b.pathI, x: b.x, y: b.y };
      const oldKey = appearanceKey(b.app);
      const oldSprites = spritesFor(b.app, b.accent);
      const st = directory.staff.find((x) => x.id === byAgent['b']!.staffId)!;
      const override = { shirt: (b.app.shirt + 1) % SHIRT_COLORS.length, pants: (b.app.pants + 1) % PANTS_COLORS.length };
      const dressed = { ...directory, staff: directory.staff.map((x) => (x === st ? { ...x, appearance: override } : x)) };
      engine.setStaff(dressed);
      expect(appearanceKey(b.app)).not.toBe(oldKey);
      expect(spritesFor(b.app, b.accent)).not.toBe(oldSprites);
      expect({ spot: b.spot?.id, path: b.path.slice(), pathI: b.pathI, x: b.x, y: b.y }).toEqual(before);
      run(sim, 300);
      expect(b.phase).toBe('walking');
      expect(b.spot?.id).toBe(before.spot);
      expect(b.pathI).toBeGreaterThanOrEqual(before.pathI);
      expect(appearanceKey(b.app)).toBe(appearanceKey(appearanceFor(b.snap.avatarSeed, 'main', override)));
    } finally {
      engine.destroy();
    }
  });
});

describe('(WP10) widget island: a delivered person sent to the lounge', () => {
  it('holds the deliverable where everyone can see it; no ritual away from a desk', () => {
    const sim = new OfficeSim(WIDGET_WORLD, { scene: 'widget', seed: 5 });
    const waiting = Array.from({ length: 6 }, (_, i) => snap(`w${i}`, { status: 'waiting', waiting: { reason: 'permission', certain: true } }));
    sim.setAgents([...waiting, snap('d', { status: 'idle', activity: 'none', statusSince: NOW - 60_000, delivery: delivered(NOW - 60_000) })], NOW);
    run(sim, 5000);
    const d = sim.actors.get('d')!;
    const home = sim.seating.homeOf('d')!;
    expect(home.kind).not.toBe('desk');
    expect(d.hidden).toBe(false);
    expect(d.placed).toBe(true);
    expect(d.pose).toBe('holdFile');
    // a fresh deliverable while in the lounge: no stretch there, held at once
    const poses = new Set<string>();
    sim.setAgents([...waiting, snap('d', { status: 'done', activity: 'none', statusSince: NOW + 5000, delivery: delivered(NOW + 5000) })], NOW + 5000);
    run(sim, 3000, () => poses.add(d.pose));
    expect(poses.has('stretch')).toBe(false);
    expect(d.placed).toBe(true);
    expect(d.pose).toBe('holdFile');
  });
});

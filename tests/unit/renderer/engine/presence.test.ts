import { describe, expect, it } from 'vitest';
import type { AgentSnapshot } from '@shared/types';
import { traitsOf, type DepartmentInfo, type StaffDirectory, type StaffInfo } from '@shared/staff';
import { fillNameTag, fillUnboundTag, UNBOUND_DOT } from '../../../../src/renderer/src/engine/engine';
import type { TagText } from '../../../../src/renderer/src/engine/render/overlay';
import { holdsStill, isVisitWait, onSlowClock } from '../../../../src/renderer/src/engine/render/scene';
import { ME_ID, meSeatOf, offDutyHour, residentId, residentPresence, type ResidentSpec } from '../../../../src/renderer/src/engine/sim/presence';
import { isVisitSpot, OfficeSim, type Actor } from '../../../../src/renderer/src/engine/sim/sim';
import { OFFICE_WORLD } from '../../../../src/renderer/src/engine/world/officeMap';
import type { WorldDef } from '../../../../src/renderer/src/engine/world/types';

/* (v0.3.0) presence as actor state and the collaboration beats (docs/OFFICE.md §8) */

const NOW = 1_765_000_000_000;
const STEP = 1000 / 30;
const FIN = '/work/fin';

/** the office, whose floor plan reserves a desk for the user (`mySeat`) */
const ME_DESK = OFFICE_WORLD.mySeat!;
const WORLD: WorldDef = OFFICE_WORLD;
/** the same office without a desk for the user */
const NO_ME_WORLD: WorldDef = { ...OFFICE_WORLD, mySeat: undefined };

function snap(id: string, patch: Partial<AgentSnapshot> = {}): AgentSnapshot {
  return {
    id,
    sessionId: id,
    kind: 'main',
    origin: 'cli',
    displayName: id,
    avatarSeed: id.length * 7919 + id.charCodeAt(0),
    project: { key: FIN, cwd: FIN, name: 'fin' },
    status: 'working',
    activity: 'thinking',
    statusSince: NOW - 1000,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    counters: { toolCalls: 0, edits: 0, commands: 0, errors: 0, turns: 0 },
    createdAt: NOW - 2000,
    lastActivityAt: NOW,
    ...patch
  };
}

const waitingFor = (id: string, reason: 'permission' | 'question' = 'permission', certain = true): AgentSnapshot =>
  snap(id, { status: 'waiting', activity: 'none', waiting: { reason, certain } });

function dept(id: string, area: number): DepartmentInfo {
  return { id, name: id, folderName: id, projectKey: `/work/${id}`, cwd: `/work/${id}`, theme: 'general', themeSource: 'auto', area, pinned: false, temporary: false, createdAt: 0, lastActiveAt: 0 };
}

function person(id: string, slot: number): StaffInfo {
  return {
    id,
    departmentId: 'fin',
    kind: 'staff',
    slot,
    name: `name-${id}`,
    customName: false,
    title: '',
    titleSource: 'auto',
    seed: slot + 11,
    traits: traitsOf(slot + 11),
    hiredAt: 0,
    workDays: 1,
    tasksDone: 0,
    kindCounts: {},
    recent: [],
    presence: 'unbound'
  };
}

const spec = (p: StaffInfo, presence: 'unbound' | 'offDuty' = 'unbound'): ResidentSpec => ({
  staffId: p.id,
  name: p.name,
  seed: p.seed,
  departmentId: p.departmentId,
  project: { key: FIN, cwd: FIN, name: 'fin' },
  presence
});

/** feed the agent list as the engine does: the bindings first (staffId → that person's desk) */
function feed(sim: OfficeSim, list: AgentSnapshot[], now: number): void {
  const map = new Map<string, string>();
  for (const a of list) if (a.staffId && a.status !== 'offline') map.set(a.id, a.staffId);
  sim.seating.bindAgents(map);
  sim.setAgents(list, now);
  sim.seating.takeMoves();
}

function run(sim: OfficeSim, ms: number): void {
  for (let t = 0; t < ms; t += STEP) sim.update(STEP);
}

function runUntil(sim: OfficeSim, cond: () => boolean, maxMs = 30_000): void {
  for (let t = 0; t < maxMs && !cond(); t += STEP) sim.update(STEP);
  expect(cond()).toBe(true);
}

/** an office with the team of one department (`n` people), nobody bound yet, settled */
function office(opts: { reduced?: boolean; me?: boolean; n?: number } = {}): { sim: OfficeSim; staff: StaffInfo[] } {
  const sim = new OfficeSim(WORLD, { scene: 'office', seed: 3, reduced: opts.reduced });
  const staff = Array.from({ length: opts.n ?? 2 }, (_, i) => person(`p${i}`, i));
  const dir: StaffDirectory = { departments: [dept('fin', 0)], staff, recordingSince: 0 };
  sim.seating.setStaff(dir);
  feed(sim, [], NOW);
  sim.setResidents(staff.map((p) => spec(p)));
  if (opts.me) sim.setMe({ name: '我', seed: 0x6d65, present: true });
  run(sim, 500);
  return { sim, staff };
}

const ownDesk = (sim: OfficeSim, staffId: string): string => sim.seating.ownDeskOf(staffId)!.id;
const resident = (sim: OfficeSim, staffId: string): Actor | undefined => sim.actors.get(residentId(staffId));

/** an agent bound to a person, fed live (fresh status) */
const bound = (id: string, staffId: string, patch: Partial<AgentSnapshot> = {}): AgentSnapshot => snap(id, { staffId, ...patch });

describe('presence rules (pure)', () => {
  it('a person is part of the always-present team only with a presence from the producer, as staff, with a desk here', () => {
    expect(residentPresence({ kind: 'staff', presence: undefined }, true, 11)).toBe(null);
    expect(residentPresence({ kind: 'intern', presence: 'unbound' }, true, 11)).toBe(null);
    expect(residentPresence({ kind: 'staff', presence: 'unbound' }, false, 11)).toBe(null);
    expect(residentPresence({ kind: 'staff', presence: 'unbound' }, true, 11)).toBe('unbound');
    expect(residentPresence({ kind: 'staff', presence: 'bound' }, true, 11)).toBe('unbound');
    expect(residentPresence({ kind: 'staff', presence: 'offDuty' }, true, 11)).toBe('offDuty');
  });

  it('at night people without work are off duty', () => {
    expect(offDutyHour(6.9)).toBe(true);
    expect(offDutyHour(7)).toBe(false);
    expect(offDutyHour(19.99)).toBe(false);
    expect(offDutyHour(20)).toBe(true);
    expect(offDutyHour(23.5)).toBe(true);
    expect(residentPresence({ kind: 'staff', presence: 'unbound' }, true, 22)).toBe('offDuty');
  });

  it("the user's desk comes from the floor plan only (no fallback)", () => {
    expect(meSeatOf(NO_ME_WORLD)).toBe(null);
    expect(ME_DESK).toBeTruthy();
    expect(meSeatOf(WORLD)!.id).toBe(ME_DESK);
  });
});

describe('people without a session (unbound)', () => {
  it('everyone of the team is in the office: screen dark, not working, holding still (no frames)', () => {
    const { sim, staff } = office();
    for (const p of staff) {
      const r = resident(sim, p.id)!;
      expect(r).toBeDefined();
      expect(r.presence).toBe('unbound');
      expect(r.beh.screen).toBe('off');
      expect(r.level).toBe('calm');
      expect(sim.seating.homeOf(r.id)!.id).toBe(ownDesk(sim, p.id));
    }
    runUntil(sim, () => staff.every((p) => resident(sim, p.id)!.atSpot));
    for (const p of staff) expect(holdsStill(resident(sim, p.id)!)).toBe(true);
  });

  it('the office opens with its team: nobody walks in from the elevator (the directory may come after the agents)', () => {
    const sim = new OfficeSim(WORLD, { scene: 'office', seed: 3 });
    const staff = [person('p0', 0), person('p1', 1)];
    feed(sim, [], NOW);
    run(sim, 1000);
    sim.seating.setStaff({ departments: [dept('fin', 0)], staff, recordingSince: 0 });
    sim.events.length = 0;
    sim.setResidents(staff.map((p) => spec(p)));
    expect(sim.events.filter((e) => e.type === 'arrive')).toEqual([]);
    for (const p of staff) expect(resident(sim, p.id)!.atSpot).toBe(true);
  });

  it('without a presence from the producer nobody is drawn without a session (as before 0.3.0)', () => {
    const sim = new OfficeSim(WORLD, { scene: 'office', seed: 3 });
    feed(sim, [], NOW);
    sim.setResidents([]);
    run(sim, 500);
    expect(sim.list.length).toBe(0);
  });

  it('the widget has no residents', () => {
    const sim = new OfficeSim(WORLD, { scene: 'widget', seed: 3 });
    sim.setResidents([spec(person('p0', 0))]);
    expect(sim.list.length).toBe(0);
  });

  it('at night they go home through the elevator, and come back in the morning', () => {
    const { sim, staff } = office();
    sim.setResidents(staff.map((p) => spec(p, 'offDuty')));
    for (const p of staff) expect(resident(sim, p.id)!.leaving).toBe(true);
    runUntil(sim, () => staff.every((p) => !resident(sim, p.id)));
    sim.setResidents(staff.map((p) => spec(p)));
    for (const p of staff) {
      const r = resident(sim, p.id)!;
      // walks in from the elevator (the morning), to the same desk
      expect(r.phase).toBe('arriving');
      expect(sim.seating.homeOf(r.id)!.id).toBe(ownDesk(sim, p.id));
    }
  });

  it('opened at night: nobody there; in the morning they walk in', () => {
    const sim = new OfficeSim(WORLD, { scene: 'office', seed: 3 });
    const staff = [person('p0', 0)];
    sim.seating.setStaff({ departments: [dept('fin', 0)], staff, recordingSince: 0 });
    feed(sim, [], NOW);
    sim.setResidents(staff.map((p) => spec(p, 'offDuty')));
    expect(resident(sim, 'p0')).toBeUndefined();
    sim.setResidents(staff.map((p) => spec(p)));
    expect(resident(sim, 'p0')!.phase).toBe('arriving');
  });

  it('with reduced motion they are gone at once at night', () => {
    const { sim, staff } = office({ reduced: true });
    sim.setResidents(staff.map((p) => spec(p, 'offDuty')));
    run(sim, STEP * 2);
    for (const p of staff) expect(resident(sim, p.id)).toBeUndefined();
  });
});

describe('bind → work → unbind', () => {
  it('a known colleague is never a newcomer from the elevator: the person takes the session at their place and goes to the same desk', () => {
    const { sim } = office();
    const r = resident(sim, 'p0')!;
    runUntil(sim, () => r.atSpot);
    const from = { x: r.x, y: r.y };
    sim.events.length = 0;
    feed(sim, [bound('s1', 'p0')], NOW);
    const a = sim.actors.get('s1')!;
    expect(resident(sim, 'p0')).toBeUndefined();
    expect(a.presence).toBe('bound');
    expect(sim.events.some((e) => e.type === 'arrive' && e.id === 's1')).toBe(false);
    expect({ x: a.x, y: a.y }).toEqual(from);
    expect(sim.seating.homeOf('s1')!.id).toBe(ownDesk(sim, 'p0'));
    runUntil(sim, () => a.atSpot && a.spot?.id === ownDesk(sim, 'p0'));
    expect(a.beh.screen).not.toBe('off');
  });

  it('standing at a break: the cup goes down first (the bind beat), then back to the desk', () => {
    const { sim } = office();
    const r = resident(sim, 'p0')!;
    runUntil(sim, () => r.atSpot);
    // (seed 3: at the water dispenser)
    expect(r.seat).toBe('stand');
    feed(sim, [bound('s1', 'p0')], NOW);
    const a = sim.actors.get('s1')!;
    expect(a.script?.def.kind).toBe('bind');
    expect(a.atSpot).toBe(false);
    runUntil(sim, () => !a.script && a.atSpot);
    expect(a.spot!.id).toBe(ownDesk(sim, 'p0'));
  });

  it('the session ends: the person stays in the office with the same desk; the next session comes back to it', () => {
    const { sim } = office();
    feed(sim, [bound('s1', 'p0')], NOW);
    const a = sim.actors.get('s1')!;
    runUntil(sim, () => a.atSpot);
    const desk = ownDesk(sim, 'p0');
    // the session ends (gone from the list)
    feed(sim, [], NOW + 10_000);
    expect(sim.actors.has('s1')).toBe(false);
    const r = resident(sim, 'p0')!;
    expect(r.presence).toBe('unbound');
    expect(r.leaving).toBe(false);
    expect(sim.seating.homeOf(r.id)!.id).toBe(desk);
    // the screen goes dark at once (state first)
    expect(r.beh.screen).toBe('off');
    run(sim, 3000);
    expect(resident(sim, 'p0')!.leaving).toBe(false);
    // a new session for the same person: same desk again
    feed(sim, [bound('s2', 'p0', { statusSince: NOW + 20_000 - 500 })], NOW + 20_000);
    const b = sim.actors.get('s2')!;
    expect(sim.seating.homeOf('s2')!.id).toBe(desk);
    runUntil(sim, () => b.atSpot);
    expect(b.spot!.id).toBe(desk);
  });

  it('an offline session also unbinds (the person stays)', () => {
    const { sim } = office();
    feed(sim, [bound('s1', 'p0')], NOW);
    runUntil(sim, () => sim.actors.get('s1')!.atSpot);
    feed(sim, [bound('s1', 'p0', { status: 'offline', activity: 'none' })], NOW + 5000);
    expect(sim.actors.has('s1')).toBe(false);
    expect(resident(sim, 'p0')!.presence).toBe('unbound');
  });

  it('with reduced motion the person is at the desk at once (no walking)', () => {
    const { sim } = office({ reduced: true });
    feed(sim, [bound('s1', 'p0')], NOW);
    const a = sim.actors.get('s1')!;
    expect(a.atSpot).toBe(true);
    expect(a.spot!.id).toBe(ownDesk(sim, 'p0'));
    expect(a.script).toBe(null);
  });

  it('someone not on the team still arrives from the elevator and leaves through it', () => {
    const { sim } = office();
    sim.events.length = 0;
    feed(sim, [snap('x1', { project: { key: '/work/else', cwd: '/work/else', name: 'else' } })], NOW);
    expect(sim.events.some((e) => e.type === 'arrive' && e.id === 'x1')).toBe(true);
    runUntil(sim, () => sim.actors.get('x1')!.atSpot);
    feed(sim, [], NOW + 5000);
    expect(sim.actors.get('x1')!.leaving).toBe(true);
  });
});

describe('the user ("me")', () => {
  it('sits at the reserved desk: an ordinary desk nobody else is given', () => {
    const { sim } = office({ me: true, n: 4 });
    const me = sim.me!;
    expect(me.presence).toBe('me');
    expect(me.atSpot).toBe(true);
    expect(me.spot!.id).toBe(ME_DESK);
    feed(sim, [snap('x1', { project: { key: '/work/other', cwd: '/work/other', name: 'o' } })], NOW);
    for (const a of sim.list) if (a.id !== ME_ID) expect(sim.seating.homeOf(a.id)?.id).not.toBe(ME_DESK);
  });

  it('away from the computer: the chair is empty; the name can change', () => {
    const { sim } = office({ me: true });
    sim.setMe({ name: 'Tester', seed: 7, present: false });
    expect(sim.me!.hidden).toBe(true);
    expect(sim.me!.snap.displayName).toBe('Tester');
    sim.setMe({ name: 'Tester', seed: 7, present: true });
    expect(sim.me!.hidden).toBe(false);
    expect(sim.me!.atSpot).toBe(true);
    sim.setMe(null);
    expect(sim.me).toBeUndefined();
  });
});

describe('beats', () => {
  /** a bound colleague at their desk, with the user in the office */
  function withColleague(opts: { reduced?: boolean; me?: boolean } = {}, s: AgentSnapshot = waitingFor('s1')): { sim: OfficeSim; a: Actor } {
    const { sim } = office({ me: opts.me ?? true, reduced: opts.reduced });
    feed(sim, [{ ...s, staffId: 'p0' }], NOW);
    const a = sim.actors.get('s1')!;
    runUntil(sim, () => a.atSpot && !a.script);
    return { sim, a };
  }

  it('a certain wait: the colleague brings the document to my desk and waits there (on the slow clock)', () => {
    const { sim, a } = withColleague();
    expect(sim.play({ kind: 'asksMe', agentId: 's1', live: true, reason: 'permission' })).toBe(true);
    expect(a.script!.def.kind).toBe('asksMe');
    expect(a.carry).toBe('doc');
    runUntil(sim, () => a.atSpot && isVisitSpot(a.spot));
    run(sim, 200);
    expect(a.script!.def.kind).toBe('asksMe');
    expect(isVisitWait(a)).toBe(true);
    expect(onSlowClock(a, 0)).toBe(true);
    // a question brings the notebook
    const q = withColleague({}, waitingFor('s1', 'question'));
    q.sim.play({ kind: 'asksMe', agentId: 's1', live: true, reason: 'question' });
    expect(q.a.carry).toBe('notebook');
  });

  it('cut on a state change: the person is shown in the new state at once (no walk back)', () => {
    const { sim, a } = withColleague();
    sim.play({ kind: 'asksMe', agentId: 's1', live: true, reason: 'permission' });
    runUntil(sim, () => a.atSpot && isVisitSpot(a.spot));
    // the wait ended some other way: working again, no continuation beat
    feed(sim, [bound('s1', 'p0', { statusSince: NOW + 1000 })], NOW + 1000);
    sim.update(STEP);
    expect(a.script).toBe(null);
    expect(a.carry).toBe(null);
    expect(a.atSpot).toBe(true);
    expect(a.spot!.id).toBe(ownDesk(sim, 'p0'));
  });

  it('cut mid-walk too', () => {
    const { sim, a } = withColleague();
    sim.play({ kind: 'asksMe', agentId: 's1', live: true, reason: 'permission' });
    run(sim, 300);
    expect(a.atSpot).toBe(false);
    feed(sim, [bound('s1', 'p0', { status: 'idle', activity: 'none', statusSince: NOW + 1000 })], NOW + 1000);
    sim.update(STEP);
    expect(a.script).toBe(null);
    expect(a.atSpot).toBe(true);
    expect(a.spot!.id).toBe(ownDesk(sim, 'p0'));
  });

  it('approved: the document gets its ✓ and goes back with them, while they work again', () => {
    const { sim, a } = withColleague();
    sim.play({ kind: 'asksMe', agentId: 's1', live: true, reason: 'permission' });
    runUntil(sim, () => a.atSpot && isVisitSpot(a.spot));
    feed(sim, [bound('s1', 'p0', { statusSince: NOW + 1000 })], NOW + 1000);
    expect(sim.play({ kind: 'approved', agentId: 's1', live: true })).toBe(true);
    sim.update(STEP);
    expect(a.script!.def.kind).toBe('approved');
    expect(a.carry).toBe('docOk');
    runUntil(sim, () => !a.script);
    expect(a.atSpot).toBe(true);
    expect(a.spot!.id).toBe(ownDesk(sim, 'p0'));
    expect(a.carry).toBe(null);
  });

  it('the request is gone: the grey document goes back', () => {
    const { sim, a } = withColleague();
    sim.play({ kind: 'asksMe', agentId: 's1', live: true, reason: 'permission' });
    runUntil(sim, () => a.atSpot && isVisitSpot(a.spot));
    feed(sim, [bound('s1', 'p0', { status: 'idle', activity: 'none', statusSince: NOW + 1000 })], NOW + 1000);
    expect(sim.play({ kind: 'requestGone', agentId: 's1', live: true })).toBe(true);
    sim.update(STEP);
    expect(a.carry).toBe('docGrey');
    runUntil(sim, () => !a.script);
    expect(a.spot!.id).toBe(ownDesk(sim, 'p0'));
  });

  it('a continuation that does not start at my desk never starts (the state just applies)', () => {
    const { sim } = withColleague({}, bound('s1', 'p0'));
    expect(sim.play({ kind: 'approved', agentId: 's1', live: true })).toBe(false);
    expect(sim.actors.get('s1')!.script).toBe(null);
  });

  it('replay never animates: a moment that is not live starts nothing that walks', () => {
    // a colleague who is working: no moment of the record leaves anything to draw for them
    const { sim, a } = withColleague({}, bound('s1', 'p0'));
    const at = { x: a.x, y: a.y, spot: a.spot!.id };
    const me = sim.me!;
    const mine = { x: me.x, y: me.y, spot: me.spot!.id };
    for (const kind of ['asksMe', 'approved', 'notApproved', 'requestGone', 'longRun', 'delivery', 'handover'] as const) {
      expect(sim.play({ kind, agentId: 's1', live: false })).toBe(false);
      // nobody is ever on the way anywhere
      expect(a.atSpot && me.atSpot).toBe(true);
    }
    run(sim, 2000);
    expect(a.script).toBe(null);
    expect(me.script).toBe(null);
    expect({ x: a.x, y: a.y, spot: a.spot!.id }).toEqual(at);
    expect({ x: me.x, y: me.y, spot: me.spot!.id }).toEqual(mine);
    expect(sim.beatLog.map((b) => b.played)).toEqual(Array(7).fill(false));
  });

  it('a request still open that is not acted out: the colleague is at my desk with it at once (no walk)', () => {
    const { sim, a } = withColleague();
    expect(sim.play({ kind: 'asksMe', agentId: 's1', live: false, reason: 'question' })).toBe(false);
    // there already, holding the notebook, waiting on the slow clock
    expect(a.atSpot && isVisitSpot(a.spot)).toBe(true);
    expect(a.path.length).toBe(0);
    run(sim, 200);
    expect(a.script!.def.kind).toBe('asksMe');
    expect(a.carry).toBe('notebook');
    expect(isVisitWait(a)).toBe(true);
    expect(sim.beatLog.at(-1)).toMatchObject({ kind: 'asksMe', live: false, played: false, settled: true });
    // the same request drawn again changes nothing; then the answer is acted out from there
    const spot = a.spot!.id;
    sim.play({ kind: 'asksMe', agentId: 's1', live: false, reason: 'question' });
    expect(a.spot!.id).toBe(spot);
    feed(sim, [bound('s1', 'p0', { statusSince: NOW + 1000 })], NOW + 1000);
    expect(sim.play({ kind: 'approved', agentId: 's1', live: true })).toBe(true);
  });

  it("a request still open waits for my figure: it is brought to my desk once I am there", () => {
    const { sim, a } = withColleague({ me: false });
    expect(sim.play({ kind: 'asksMe', agentId: 's1', live: false })).toBe(false);
    expect(a.script).toBe(null);
    expect(sim.beatLog.at(-1)).toEqual({ kind: 'asksMe', agentId: 's1', live: false, played: false, settled: false });
    sim.setMe({ name: '我', seed: 1, present: false });
    expect(a.script).toBe(null);
    sim.setMe({ name: '我', seed: 1, present: true });
    expect(a.script!.def.kind).toBe('asksMe');
    expect(a.atSpot && isVisitSpot(a.spot)).toBe(true);
    // the log says so: drawn (later), never acted out
    expect(sim.beatLog.at(-1)).toEqual({ kind: 'asksMe', agentId: 's1', live: false, played: false, settled: true });
    // not when the request ended meanwhile
    const b = withColleague({ me: false });
    b.sim.play({ kind: 'asksMe', agentId: 's1', live: false });
    feed(b.sim, [bound('s1', 'p0', { statusSince: NOW + 1000 })], NOW + 1000);
    b.sim.setMe({ name: '我', seed: 1, present: true });
    expect(b.a.script).toBe(null);
  });

  it('a delivery that is not acted out: its copy lies on my desk, nobody walks', () => {
    const at = NOW - 60_000;
    const delivered = bound('s1', 'p0', { status: 'idle', activity: 'none', delivery: { at, kind: 'doc', items: [{ path: '/work/fin/a.md', name: 'a.md', kind: 'doc' }] } as AgentSnapshot['delivery'] });
    const { sim, a } = withColleague({}, delivered);
    const home = a.spot!.id;
    // an older delivery of the same colleague leaves nothing
    sim.play({ kind: 'delivery', agentId: 's1', live: false, at: at - 1 });
    expect(sim.meDesk).toBe(null);
    sim.play({ kind: 'delivery', agentId: 's1', live: false, at });
    expect(sim.meDesk).toEqual({ agentId: 's1', at });
    // where they were, and nothing of the beat left running
    expect(a.atSpot).toBe(true);
    expect(a.spot!.id).toBe(home);
    sim.update(STEP);
    expect(a.script).toBe(null);
  });

  it('no answer for a minute (maybe running): back to the own desk with the "?" document', () => {
    const { sim, a } = withColleague();
    sim.play({ kind: 'asksMe', agentId: 's1', live: true, reason: 'permission' });
    runUntil(sim, () => a.atSpot && isVisitSpot(a.spot));
    // the state first: working, unconfirmed
    feed(sim, [bound('s1', 'p0', { statusSince: NOW + 1000, unconfirmedSince: NOW + 1000 })], NOW + 1000);
    expect(a.level).toBe('unconfirmed');
    expect(sim.play({ kind: 'longRun', agentId: 's1', live: true })).toBe(true);
    sim.update(STEP);
    expect(a.script!.def.kind).toBe('longRun');
    expect(a.carry).toBe('docMaybe');
    expect(a.atSpot).toBe(false);
    runUntil(sim, () => !a.script);
    expect(a.spot!.id).toBe(ownDesk(sim, 'p0'));
    expect(a.carry).toBe(null);
  });

  it("visitors at my desk stand where the floor plan says (world.visitSpots)", () => {
    expect(WORLD.visitSpots?.length).toBeGreaterThan(0);
    const { sim, a } = withColleague();
    sim.play({ kind: 'asksMe', agentId: 's1', live: true, reason: 'permission' });
    runUntil(sim, () => a.atSpot && isVisitSpot(a.spot));
    const v = WORLD.visitSpots![0]!;
    expect({ x: a.spot!.x, y: a.spot!.y }).toEqual(v);
    // facing my desk
    const desk = meSeatOf(WORLD)!;
    expect(a.spot!.facing).toBe(desk.x < v.x ? 'left' : 'right');
  });

  it('a guessed wait is never acted out', () => {
    const { sim, a } = withColleague({}, waitingFor('s1', 'permission', false));
    expect(a.level).toBe('maybeWaiting');
    expect(sim.play({ kind: 'asksMe', agentId: 's1', live: true })).toBe(false);
    expect(a.script).toBe(null);
  });

  it("without the user's figure nothing goes to the user's desk", () => {
    const { sim, a } = withColleague({ me: false });
    expect(sim.play({ kind: 'asksMe', agentId: 's1', live: true })).toBe(false);
    expect(a.script).toBe(null);
  });

  it('a person without a session is never part of a beat', () => {
    const { sim } = office({ me: true });
    expect(sim.play({ kind: 'asksMe', agentId: residentId('p0'), live: true })).toBe(false);
  });

  it('reduced motion: no walking — the colleague appears at my desk, and back at theirs', () => {
    const { sim, a } = withColleague({ reduced: true });
    sim.play({ kind: 'asksMe', agentId: 's1', live: true, reason: 'permission' });
    expect(a.atSpot).toBe(true);
    expect(isVisitSpot(a.spot)).toBe(true);
    feed(sim, [bound('s1', 'p0', { statusSince: NOW + 1000 })], NOW + 1000);
    sim.play({ kind: 'approved', agentId: 's1', live: true });
    run(sim, 700);
    expect(a.script).toBe(null);
    expect(a.atSpot).toBe(true);
    expect(a.spot!.id).toBe(ownDesk(sim, 'p0'));
  });

  it('reduced motion switched on mid-walk: there at once', () => {
    const { sim, a } = withColleague();
    sim.play({ kind: 'asksMe', agentId: 's1', live: true, reason: 'permission' });
    run(sim, 200);
    expect(a.atSpot).toBe(false);
    sim.setReducedMotion(true);
    expect(a.atSpot).toBe(true);
    expect(isVisitSpot(a.spot)).toBe(true);
  });

  it("delivery: the result goes to my desk, a copy stays there, then back home", () => {
    const at = NOW - 500;
    const { sim, a } = withColleague({}, bound('s1', 'p0', { status: 'idle', activity: 'none', delivery: { at, durationSec: 60, summary: 'r', edits: 1, commands: 0 } }));
    expect(sim.play({ kind: 'delivery', agentId: 's1', live: true })).toBe(true);
    expect(a.carry).toBe('result');
    runUntil(sim, () => sim.meDesk !== null);
    expect(sim.meDesk).toEqual({ agentId: 's1', at });
    runUntil(sim, () => !a.script);
    expect(a.spot!.id).toBe(ownDesk(sim, 'p0'));
  });

  it('handover: the user walks to the colleague and back', () => {
    const { sim } = withColleague({}, bound('s1', 'p0'));
    const me = sim.me!;
    expect(sim.play({ kind: 'handover', agentId: 's1', live: true })).toBe(true);
    expect(me.script!.def.kind).toBe('handover');
    runUntil(sim, () => !me.script);
    expect(me.atSpot).toBe(true);
    expect(me.spot!.id).toBe(ME_DESK);
  });
});

describe('helpers (subagents)', () => {
  const tag = (): TagText => ({ name: '', detail: '', status: 'idle' });

  it('are labelled 帮手 (helper), never intern', () => {
    const t = fillNameTag(tag(), snap('h', { kind: 'subagent', parentId: 's1' }), 'zh-CN');
    expect(t.detail.startsWith('帮手 · ')).toBe(true);
    expect(t.detail).not.toContain('实习');
    expect(fillNameTag(tag(), snap('h', { kind: 'subagent', parentId: 's1' }), 'en').detail.startsWith('Helper · ')).toBe(true);
    expect(fillNameTag(tag(), snap('m'), 'zh-CN').detail).not.toContain('帮手');
  });

  it('have the helper presence', () => {
    const { sim } = office();
    feed(sim, [bound('s1', 'p0'), snap('h1', { kind: 'subagent', parentId: 's1' })], NOW);
    expect(sim.actors.get('h1')!.presence).toBe('helper');
  });
});

describe('the grey tag of a person without a session', () => {
  it('is grey and says no session', () => {
    const t = fillUnboundTag({ name: '', detail: '', status: 'working' }, 'name-p0', 'zh-CN');
    expect(t.muted).toBe(true);
    expect(t.dot).toBe(UNBOUND_DOT);
    expect(t.detail).toBe('没有接上任务');
  });
});

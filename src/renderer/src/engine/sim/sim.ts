/**
 * Office simulation (pure, no DOM): actors, movement, spot reservations, lifecycle
 * (arrive → work → lounge/sofa → report → leave). Fixed-timestep friendly: `update(dt)`.
 */
import { ATTENTION_RANK, attentionOf, buildRoster, levelSince, needsMe, type AttentionLevel, type RosterEntry } from '../../../../shared/attention';
import type { AgentId, AgentSnapshot, AgentStatus } from '../../../../shared/types';
import { appearanceFromSeed, type Appearance } from '../core/appearance';
import { ACCENTS } from '../core/palette';
import { hashString, mulberry32 } from '../core/rng';
import { buildGrid, findPath, isWalkable, type Grid } from '../world/pathfinding';
import { TILE, type Facing, type SeatKind, type SpotDef, type WorldDef } from '../world/types';
import { clipUnits } from '../text';
import { WIDGET_LOUNGE_SPOTS } from '../world/widgetMap';
import { behaviourFor, IDLE_TO_LOUNGE_S, type Behaviour, type Pose } from './director';
import { Seating } from './seating';
import { planWidgetSeats, type SeatCandidate, type SeatState } from './widgetSeats';

export const WALK_SPEED = 2.5 * TILE; // px / s
export const HURRY_SPEED = 4 * TILE;
/** agents first seen with a status older than this are placed directly (no parade) */
export const PLACE_DIRECTLY_AFTER_MS = 10_000;
const BUBBLE_MS = 5200;
/** (WP8) the one-off "just finished" celebration */
export const CELEBRATE_MS = 1500;
/** (WP8) widget life budget: one idle gesture / coffee walk per agent every 40–90 s … */
export const LIFE_MIN_MS = 40_000;
export const LIFE_SPREAD_MS = 50_000;
/** … and the widget re-checks its seating plan this often (hysteresis timers) */
const REPLAN_MS = 1000;
/** (WP8) office speech bubbles: ≈ 20 CJK / 34 Latin characters (text.ts bubbleBudget) */
const OFFICE_BUBBLE_UNITS = 40;
const REPORT_MS = 1900;
const FADE_MS = 350;

export type SimEventType = 'done' | 'waiting' | 'arrive' | 'leave';
export interface SimEvent {
  type: SimEventType;
  id: AgentId;
}

export type ActorPhase = 'arriving' | 'walking' | 'at' | 'reporting' | 'leaving' | 'exiting';

export interface Actor {
  id: AgentId;
  snap: AgentSnapshot;
  app: Appearance;
  /** project accent ramp index (ACCENTS) */
  accent: number;
  x: number;
  y: number;
  facing: Facing;
  phase: ActorPhase;
  /** destination (or current) spot */
  spot: SpotDef | null;
  /** reached `spot` */
  atSpot: boolean;
  /** waypoints [x0,y0,x1,y1,…] */
  path: number[];
  pathI: number;
  speed: number;
  beh: Behaviour;
  /** resolved pose for rendering */
  pose: Pose;
  seat: SeatKind;
  alpha: number;
  /** animation clock (ms) */
  t: number;
  /** wall-clock age of the status when first seen + sim time when seen */
  statusAgeAtSeen: number;
  statusSeenAt: number;
  statusKey: string;
  removed: boolean;
  leaving: boolean;
  reported: boolean;
  reportUntil: number;
  reportFacing: Facing;
  waitUntil: number;
  bubble: string | null;
  bubbleUntil: number;
  lastText: string | undefined;
  micro: 'none' | 'look' | 'stretch' | 'sip';
  microUntil: number;
  nextMicroAt: number;
  lookFacing: Facing;
  loungeUntil: number;
  rnd: () => number;
  /** widget: no desk available → not drawn (counted in +N) */
  hidden: boolean;
  /** order of arrival (stable tie breaker) */
  order: number;
  /** needs a new target decision */
  dirty: boolean;
  /** idle long enough to hang out in the lounge (last evaluation) */
  wasLounge: boolean;
  /** widget: place directly (no parade) once a desk frees up */
  directPlace: boolean;
  /** (WP8) attention level (widget: rolled up from subagents, see shared/attention.ts) */
  level: AttentionLevel;
  /** (WP8) sim time when `level` started (from the snapshot's clock) */
  levelSince: number;
  /** (WP8) the snapshot `level` comes from (a subagent when it escalated its parent) */
  levelSnap: AgentSnapshot;
  /** (WP8) present subagents rolled up into this widget entry */
  children: number;
  /** (WP8) sim time the one-off celebration ends (0 = none) */
  celebrateUntil: number;
  /** (WP8) widget: walking out to the elevator because it was folded into "+N" */
  folding: boolean;
  /** (WP8) widget: on a coffee walk until this sim time (0 = none) */
  wanderUntil: number;
  /** (WP8) widget: earliest sim time of the next idle gesture / coffee walk */
  nextLifeAt: number;
  /** (WP8) office: last live text shown in a bubble */
  liveShown: string | undefined;
  /** (WP8) widget: set by the engine each frame when the HUD draws a text bubble for the agent */
  textBubble: boolean;
}

export interface SimOptions {
  seed?: number;
  scene: 'office' | 'widget';
  /** (WP8) focus mode at start (see `OfficeSim.setFocus`) */
  focus?: boolean;
}

export function statusAgeMs(snap: AgentSnapshot, nowMs: number): number {
  return Math.max(0, nowMs - (snap.statusSince || nowMs));
}

/** sim-clock time a level started, from its wall-clock start */
function levelStart(simNow: number, wallNow: number, since: number): number {
  return simNow - Math.max(0, wallNow - (since || wallNow));
}

/** wall-clock start of an agent's own level (delivered: the delivery time) */
function ownLevelSince(snap: AgentSnapshot, level: AttentionLevel): number {
  return levelSince(level, snap);
}

export class OfficeSim {
  readonly grid: Grid;
  readonly seating: Seating;
  readonly actors = new Map<AgentId, Actor>();
  /** stable iteration list (no per-frame allocation) */
  readonly list: Actor[] = [];
  readonly events: SimEvent[] = [];
  time = 0;
  doorOpen = 0;
  hiddenCount = 0;
  /** (WP8) widget: how many of the folded ("+N") agents need the user */
  hiddenNeedsMe = 0;
  /** (WP9) of those, how many only may be waiting (a guess: counted and worded apart) */
  hiddenMaybe = 0;
  /** (WP8) widget: main agents in priority order (subagents rolled up), as last fed */
  roster: RosterEntry[] = [];
  /** (WP8) focus mode: no wandering, idle gestures or celebrations */
  focus: boolean;
  private seatPlan = new Map<AgentId, SeatState>();
  private lastPlanAt = 0;
  /** (WP8) widget: the one idle gesture / coffee walk allowed at a time ends at this sim time */
  private lifeBusyUntil = 0;
  private first = true;
  private orderSeq = 0;
  private readonly seed: number;
  private readonly doorSpot: SpotDef;
  /** per-tile soft cost: seated people (walkers prefer not to walk through them) */
  private readonly occupiedCost: Float32Array;

  constructor(
    readonly world: WorldDef,
    readonly opts: SimOptions
  ) {
    this.grid = buildGrid(world);
    this.seating = new Seating(world, this.grid, opts.scene === 'office');
    this.seed = (opts.seed ?? 1) >>> 0;
    const door = world.spots.find((s) => s.id === world.doorSpot);
    if (!door) throw new Error('world has no door spot');
    this.doorSpot = door;
    this.occupiedCost = new Float32Array(world.cols * world.rows);
    this.focus = opts.focus ?? false;
  }

  /** (WP8) focus mode: ambient life stops at once (walks back, no gestures, no celebration) */
  setFocus(on: boolean): void {
    if (on === this.focus) return;
    this.focus = on;
    if (!on) return;
    for (const a of this.list) {
      if (a.wanderUntil > 0 || a.celebrateUntil > 0 || a.micro !== 'none' || a.beh.zone === 'lounge') a.dirty = true;
      a.wanderUntil = 0;
      a.celebrateUntil = 0;
      a.micro = 'none';
    }
    this.lifeBusyUntil = 0;
  }

  get widget(): boolean {
    return this.opts.scene === 'widget';
  }

  /** Feed the full agent list. `nowMs` = wall clock (epoch ms) used for status ages. */
  setAgents(list: readonly AgentSnapshot[], nowMs: number): void {
    const present = new Set<AgentId>();
    if (this.widget) {
      // one entry per main agent, subagents rolled up (WIDGET.md §1): a subagent never takes a seat
      this.roster = buildRoster(list);
      for (const e of this.roster) {
        present.add(e.agent.id);
        const ref = e.urgentChild ?? e.agent;
        const since = e.urgentChild ? e.urgentChild.statusSince : ownLevelSince(e.agent, e.level);
        let a = this.actors.get(e.agent.id);
        if (a) this.updateActor(a, e.agent, nowMs, e.level, since, ref);
        else a = this.addActor(e.agent, nowMs, e.level, since, ref);
        a.children = e.children.length;
      }
    } else {
      for (const snap of list) {
        present.add(snap.id);
        const a = this.actors.get(snap.id);
        const level = attentionOf(snap);
        if (a) this.updateActor(a, snap, nowMs, level, ownLevelSince(snap, level), snap);
        else if (snap.status !== 'offline') this.addActor(snap, nowMs, level, ownLevelSince(snap, level), snap);
      }
    }
    for (const a of this.list) {
      if (!present.has(a.id) && !a.removed) {
        a.removed = true;
        this.startLeaving(a);
      }
    }
    if (this.widget) this.allocateWidget(true);
    this.first = false;
  }

  /** advance the simulation by dt ms */
  update(dt: number): void {
    this.time += dt;
    if (this.widget && this.time - this.lastPlanAt >= REPLAN_MS) this.allocateWidget(false);
    let doorWanted = false;
    for (let i = 0; i < this.list.length; i++) {
      const a = this.list[i]!;
      a.t += dt;
      if (a.hidden) continue;
      this.think(a);
      this.move(a, dt);
      this.animate(a);
      if (!a.atSpot && Math.abs(a.x - this.world.doorX) < 14 && a.y - this.world.doorY < 22) doorWanted = true;
    }
    // despawn
    for (let i = this.list.length - 1; i >= 0; i--) {
      const a = this.list[i]!;
      if (a.phase === 'exiting' && a.alpha <= 0) {
        if (a.folding && !a.leaving) {
          // folded into "+N": out of sight, but still in the roster
          a.folding = false;
          a.hidden = true;
          a.phase = 'at';
          a.atSpot = false;
          a.spot = null;
          continue;
        }
        this.list.splice(i, 1);
        this.actors.delete(a.id);
        this.seating.release(a.id);
        this.events.push({ type: 'leave', id: a.id });
        if (this.widget) this.allocateWidget(false);
      }
    }
    const k = dt / 260;
    this.doorOpen = doorWanted ? Math.min(1, this.doorOpen + k) : Math.max(0, this.doorOpen - k * 0.7);
  }

  /** actors that should be drawn */
  visible(a: Actor): boolean {
    return !a.hidden && a.alpha > 0.01;
  }

  // ------------------------------------------------------------------------------------

  private addActor(snap: AgentSnapshot, nowMs: number, level: AttentionLevel, levelSinceMs: number, levelSnap: AgentSnapshot): Actor {
    const age = statusAgeMs(snap, nowMs);
    const seedMix = (this.seed ^ hashString(snap.id)) >>> 0;
    const a: Actor = {
      id: snap.id,
      snap,
      app: appearanceFromSeed(snap.avatarSeed, snap.kind),
      accent: hashString(snap.project.key) % ACCENTS.length,
      x: this.world.doorX,
      y: this.world.doorY,
      facing: 'down',
      phase: 'arriving',
      spot: null,
      atSpot: false,
      path: [],
      pathI: 0,
      speed: WALK_SPEED,
      beh: behaviourFor({ status: snap.status, activity: snap.activity, kind: snap.kind, statusAge: age / 1000, certain: snap.waiting?.certain, level, celebrating: false }),
      pose: 'walk',
      seat: 'stand',
      alpha: 0,
      t: (seedMix % 1000) * 7,
      statusAgeAtSeen: age,
      statusSeenAt: this.time,
      statusKey: `${snap.status}|${snap.activity}`,
      removed: false,
      leaving: false,
      reported: false,
      reportUntil: 0,
      reportFacing: 'down',
      waitUntil: 0,
      bubble: null,
      bubbleUntil: 0,
      lastText: snap.lastText,
      micro: 'none',
      microUntil: 0,
      nextMicroAt: 0,
      lookFacing: 'down',
      loungeUntil: 0,
      rnd: mulberry32(seedMix),
      hidden: false,
      order: this.orderSeq++,
      dirty: true,
      wasLounge: false,
      directPlace: false,
      level,
      levelSince: levelStart(this.time, nowMs, levelSinceMs),
      levelSnap,
      children: 0,
      celebrateUntil: 0,
      folding: false,
      wanderUntil: 0,
      nextLifeAt: 0,
      liveShown: snap.liveText?.text,
      textBubble: false
    };
    a.nextMicroAt = this.time + 2000 + a.rnd() * 6000;
    // stagger the widget's first idle gesture over the first minute
    a.nextLifeAt = this.time + 8000 + a.rnd() * LIFE_MIN_MS;
    this.actors.set(a.id, a);
    this.list.push(a);
    const direct = this.first || age > PLACE_DIRECTLY_AFTER_MS;
    if (this.widget) {
      // widget allocation decides visibility; place directly unless it is a fresh arrival
      a.hidden = true;
      a.directPlace = direct;
      return a;
    }
    this.seat(a);
    if (direct) this.placeAtTarget(a);
    else this.arriveFromDoor(a);
    return a;
  }

  private seat(a: Actor): SpotDef | null {
    return this.seating.assign({
      id: a.id,
      projectKey: a.snap.project.key,
      projectName: a.snap.project.name,
      kind: a.snap.kind,
      parentId: a.snap.parentId
    });
  }

  private arriveFromDoor(a: Actor): void {
    a.x = this.world.doorX;
    a.y = this.world.doorY;
    a.alpha = 0;
    a.phase = 'arriving';
    a.atSpot = false;
    a.spot = null;
    a.waitUntil = this.time + 320;
    a.facing = 'down';
    this.events.push({ type: 'arrive', id: a.id });
  }

  private placeAtTarget(a: Actor): void {
    const target = this.targetFor(a);
    a.alpha = 1;
    if (!target) {
      a.phase = 'at';
      return;
    }
    a.spot = target;
    a.x = target.x;
    a.y = target.y;
    a.facing = target.facing;
    a.atSpot = true;
    a.phase = 'at';
    a.path.length = 0;
    a.pathI = 0;
    a.seat = target.seat;
    this.onArrived(a);
  }

  private updateActor(a: Actor, snap: AgentSnapshot, nowMs: number, level: AttentionLevel, levelSinceMs: number, levelSnap: AgentSnapshot): void {
    const prev = a.snap;
    const prevLevel = a.level;
    a.snap = snap;
    a.levelSnap = levelSnap;
    if (level !== prevLevel || levelStart(this.time, nowMs, levelSinceMs) !== a.levelSince) {
      a.levelSince = levelStart(this.time, nowMs, levelSinceMs);
    }
    if (level !== prevLevel) {
      a.level = level;
      a.dirty = true;
      if (level !== 'calm') a.wanderUntil = 0;
      // one short celebration when a turn just finished (WIDGET.md §4), never in focus mode
      const finished = level === 'delivered' || (snap.status === 'done' && prev.status !== 'done');
      if (finished && prevLevel !== 'delivered' && !this.focus && !a.hidden) a.celebrateUntil = this.time + CELEBRATE_MS;
      else if (level !== 'delivered' && level !== 'calm') a.celebrateUntil = 0;
    }
    if (a.removed && snap.status !== 'offline') {
      // came back before despawning
      a.removed = false;
    }
    const key = `${snap.status}|${snap.activity}`;
    if (snap.status !== prev.status || snap.statusSince !== prev.statusSince) {
      a.statusAgeAtSeen = statusAgeMs(snap, nowMs);
      a.statusSeenAt = this.time;
      if (snap.status === 'done' && prev.status !== 'done') this.events.push({ type: 'done', id: a.id });
      if (snap.status === 'waiting' && prev.status !== 'waiting') this.events.push({ type: 'waiting', id: a.id });
    }
    if (key !== a.statusKey || snap.waiting?.certain !== prev.waiting?.certain) a.dirty = true;
    a.statusKey = key;
    if (snap.project.key !== prev.project.key) a.accent = hashString(snap.project.key) % ACCENTS.length;
    if (!this.widget) {
      // office speech bubble: the live text (thinking / saying) when it changes; else a new final text
      const live = snap.liveText?.text;
      if (live && live !== a.liveShown) {
        a.bubble = clipUnits(live, OFFICE_BUBBLE_UNITS);
        a.bubbleUntil = this.time + BUBBLE_MS;
      } else if (!live && snap.lastText && snap.lastText !== a.lastText) {
        a.bubble = clipUnits(snap.lastText, OFFICE_BUBBLE_UNITS);
        a.bubbleUntil = this.time + BUBBLE_MS;
      }
      a.liveShown = live;
    }
    a.lastText = snap.lastText;
    if (snap.status === 'offline') {
      if (!a.leaving) this.startLeaving(a);
    } else if (a.leaving && !a.removed) {
      // back online: cancel leaving
      a.leaving = false;
      a.reported = false;
      if (a.phase === 'exiting' || a.phase === 'reporting' || a.phase === 'leaving') a.phase = 'walking';
      if (!this.widget) this.seat(a);
      a.spot = null;
      a.atSpot = false;
      a.alpha = Math.max(a.alpha, 0.2);
      a.dirty = true;
    }
  }

  private startLeaving(a: Actor): void {
    a.leaving = true;
    a.dirty = true;
    a.bubble = null;
    // release desk + reservations so newcomers can use them
    this.seating.release(a.id);
    if (a.hidden) {
      // never shown (widget overflow): drop immediately
      a.phase = 'exiting';
      a.alpha = 0;
      return;
    }
    a.spot = null;
    a.atSpot = false;
  }

  /** where the actor should be right now */
  private targetFor(a: Actor): SpotDef | null {
    const snap = a.snap;
    const age = (a.statusAgeAtSeen + (this.time - a.statusSeenAt)) / 1000;
    const status: AgentStatus = a.leaving ? 'offline' : snap.status;
    const celebrating = a.celebrateUntil > this.time;
    a.beh = behaviourFor({ status, activity: snap.activity, kind: snap.kind, statusAge: age, certain: snap.waiting?.certain, level: a.leaving ? 'offline' : a.level, celebrating });
    if (a.leaving) {
      if (!a.reported && snap.kind === 'subagent' && !this.widget) {
        const r = this.reportSpot(a);
        if (r) return r;
        a.reported = true;
      }
      return this.doorSpot;
    }
    if (this.widget) return this.widgetTarget(a);
    const home = this.seating.homeOf(a.id) ?? this.seat(a);
    switch (a.beh.zone) {
      case 'lounge': {
        if (this.focus) {
          // focus mode: no strolling to the lounge
          this.seating.releaseTemp(a.id);
          a.loungeUntil = 0;
          return home;
        }
        if (a.loungeUntil > 0 && this.time > a.loungeUntil && a.atSpot) {
          // rotate to another hang-out spot from time to time
          const cur = this.seating.tempOf(a.id);
          this.seating.releaseTemp(a.id);
          const next = this.seating.reserveTemp(a.id, ['idle'], (free) => {
            const others = free.filter((s) => s.id !== cur?.id);
            const pool = others.length ? others : free;
            return pool[Math.floor(a.rnd() * pool.length)];
          });
          a.loungeUntil = this.time + 45_000 + a.rnd() * 45_000;
          return next ?? home;
        }
        const t = this.seating.reserveTemp(a.id, ['idle'], (free) => free[Math.floor(a.rnd() * free.length)]);
        if (t && a.loungeUntil === 0) a.loungeUntil = this.time + 45_000 + a.rnd() * 45_000;
        return t ?? home;
      }
      case 'sofa': {
        const t = this.seating.reserveTemp(a.id, ['sofa'], (free) => free[0]);
        return t ?? home;
      }
      case 'exit':
        return this.doorSpot;
      default:
        this.seating.releaseTemp(a.id);
        a.loungeUntil = 0;
        return home;
    }
  }

  /** (WP8) widget: the seat from the priority plan, a coffee walk, or the elevator when folded */
  private widgetTarget(a: Actor): SpotDef | null {
    if (a.folding) {
      this.seating.releaseTemp(a.id);
      return this.doorSpot;
    }
    const home = this.seating.homeOf(a.id) ?? null;
    if (a.wanderUntil > this.time && home?.kind === 'desk' && a.level === 'calm' && !this.focus) {
      const t = this.seating.reserveTemp(a.id, ['idle'], (free) => free[0]);
      if (t) return t;
    }
    a.wanderUntil = 0;
    this.seating.releaseTemp(a.id);
    return home;
  }

  /** report position next to the parent (intern hand-over) */
  private reportSpot(a: Actor): SpotDef | null {
    const pid = a.snap.parentId;
    if (!pid) return null;
    const parent = this.actors.get(pid);
    if (!parent || parent.leaving || !parent.atSpot || !parent.spot) return null;
    const ps = parent.spot;
    if (ps.kind !== 'desk' && ps.kind !== 'laptop') return null;
    // the stool beside the parent's desk if nobody else sits there, else a free neighbour tile
    const stool = ps.kind === 'desk' ? this.world.spots.find((s) => s.kind === 'stool' && s.pod === ps.pod && s.desk === ps.desk) : undefined;
    const candidates: [number, number][] = [];
    if (stool) {
      const occ = this.seating.occupantOf(stool.id);
      if (!occ || occ === a.id) candidates.push([stool.tx, stool.ty]);
    }
    candidates.push([ps.tx - 1, ps.ty], [ps.tx + 1, ps.ty], [ps.tx, ps.ty + 1], [ps.tx, ps.ty - 1]);
    for (const [tx, ty] of candidates) {
      if (!isWalkable(this.grid, tx, ty)) continue;
      const x = tx * TILE + 8;
      const y = ty * TILE + 10;
      const facing: Facing = Math.abs(ps.x - x) >= Math.abs(ps.y - y) ? (ps.x < x ? 'left' : 'right') : ps.y < y ? 'up' : 'down';
      return { id: `report:${a.id}`, kind: 'stand', tx, ty, x, y, facing, seat: 'stand' };
    }
    return null;
  }

  private think(a: Actor): void {
    if (a.phase === 'exiting') {
      a.alpha = Math.max(0, a.alpha - 16 / FADE_MS);
      return;
    }
    if (this.time < a.waitUntil) return;
    if (a.phase === 'reporting') {
      if (this.time < a.reportUntil) return;
      a.reported = true;
      a.phase = 'walking';
      a.spot = null;
      a.dirty = true;
    }
    if (a.celebrateUntil > 0 && this.time >= a.celebrateUntil) {
      a.celebrateUntil = 0;
      a.dirty = true;
    }
    if (a.wanderUntil > 0 && this.time >= a.wanderUntil) {
      a.wanderUntil = 0;
      a.dirty = true;
    }
    if (!a.leaving && a.snap.status === 'idle') {
      const lounge = a.statusAgeAtSeen + (this.time - a.statusSeenAt) >= IDLE_TO_LOUNGE_S * 1000;
      if (lounge !== a.wasLounge) {
        a.wasLounge = lounge;
        a.dirty = true;
      }
      if (a.beh.zone === 'lounge' && a.atSpot && a.loungeUntil > 0 && this.time > a.loungeUntil) a.dirty = true;
    }
    if (!a.dirty) return;
    a.dirty = false;
    const target = this.targetFor(a);
    if (!target) return;
    if (a.spot && a.spot.id === target.id) return;
    this.walkTo(a, target);
  }

  private walkTo(a: Actor, target: SpotDef): void {
    const pts = a.path;
    pts.length = 0;
    a.pathI = 0;
    // leave the current seat via its approach tile
    let sx: number;
    let sy: number;
    if (a.phase === 'arriving') {
      // step out of the elevator first
      pts.push(this.doorSpot.x, this.doorSpot.y);
      sx = this.doorSpot.tx;
      sy = this.doorSpot.ty;
    } else if (a.atSpot && a.spot) {
      sx = a.spot.tx;
      sy = a.spot.ty;
      pts.push(sx * TILE + 8, sy * TILE + 8);
    } else {
      sx = Math.floor(a.x / TILE);
      sy = Math.floor(a.y / TILE);
      if (!isWalkable(this.grid, sx, sy)) {
        const near = this.nearestWalkable(sx, sy);
        sx = near[0];
        sy = near[1];
        pts.push(sx * TILE + 8, sy * TILE + 8);
      }
    }
    this.refreshOccupiedCost(a.id);
    const cost = this.occupiedCost;
    const tiles = findPath(this.grid, sx, sy, target.tx, target.ty, { extraCost: (i) => cost[i]! });
    if (tiles) {
      for (let i = 1; i < tiles.length; i++) {
        const t = tiles[i]!;
        pts.push((t % this.world.cols) * TILE + 8, Math.floor(t / this.world.cols) * TILE + 8);
      }
    }
    pts.push(target.x, target.y);
    if (target.id === this.world.doorSpot) pts.push(this.world.doorX, this.world.doorY);
    a.speed = a.beh.hurry && !a.leaving && a.phase !== 'arriving' ? HURRY_SPEED : WALK_SPEED;
    a.spot = target;
    a.atSpot = false;
    a.seat = 'stand';
    a.phase = a.leaving ? 'leaving' : 'walking';
  }

  private nearestWalkable(tx: number, ty: number): [number, number] {
    for (let r = 1; r < 6; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (isWalkable(this.grid, tx + dx, ty + dy)) return [tx + dx, ty + dy];
        }
      }
    }
    return [this.doorSpot.tx, this.doorSpot.ty];
  }

  private refreshOccupiedCost(except: AgentId): void {
    this.occupiedCost.fill(0);
    for (const o of this.list) {
      if (o.id === except || !o.atSpot || !o.spot || o.hidden) continue;
      this.occupiedCost[o.spot.ty * this.world.cols + o.spot.tx] = 3;
    }
  }

  private move(a: Actor, dt: number): void {
    if (a.alpha < 1 && a.phase !== 'exiting') a.alpha = Math.min(1, a.alpha + dt / FADE_MS);
    if (a.atSpot || a.phase === 'exiting' || a.phase === 'reporting' || a.phase === 'arriving') return;
    if (this.time < a.waitUntil) return;
    const pts = a.path;
    let budget = (a.speed * dt) / 1000;
    while (budget > 0 && a.pathI * 2 < pts.length) {
      const tx = pts[a.pathI * 2]!;
      const ty = pts[a.pathI * 2 + 1]!;
      const dx = tx - a.x;
      const dy = ty - a.y;
      const d = Math.hypot(dx, dy);
      if (d > 0.01) {
        if (Math.abs(dx) > Math.abs(dy) + 0.5) a.facing = dx > 0 ? 'right' : 'left';
        else if (Math.abs(dy) > 0.01) a.facing = dy > 0 ? 'down' : 'up';
      }
      if (d <= budget) {
        a.x = tx;
        a.y = ty;
        budget -= d;
        a.pathI++;
      } else {
        a.x += (dx / d) * budget;
        a.y += (dy / d) * budget;
        budget = 0;
      }
    }
    if (a.pathI * 2 >= pts.length) this.arrive(a);
  }

  private arrive(a: Actor): void {
    const s = a.spot;
    if (!s) return;
    if (s.id === this.world.doorSpot && (a.leaving || a.folding || a.beh.zone === 'exit')) {
      a.phase = 'exiting';
      a.facing = 'up';
      return;
    }
    if (s.id.startsWith('report:')) {
      a.phase = 'reporting';
      a.reportUntil = this.time + REPORT_MS;
      a.facing = s.facing;
      a.atSpot = false;
      return;
    }
    a.x = s.x;
    a.y = s.y;
    a.facing = s.facing;
    a.atSpot = true;
    a.phase = 'at';
    a.seat = s.seat;
    a.alpha = 1;
    this.onArrived(a);
  }

  private onArrived(a: Actor): void {
    a.nextMicroAt = this.time + 1500 + a.rnd() * 5000;
    a.micro = 'none';
  }

  private animate(a: Actor): void {
    if (this.widget) this.widgetLife(a);
    // micro behaviours (seeded); the widget runs its own budget (widgetLife), focus mode none
    else if (this.focus) a.micro = 'none';
    else if (a.atSpot && this.time >= a.nextMicroAt) {
      const r = a.rnd();
      const standing = a.seat === 'stand';
      if (a.beh.pose === 'idle' || a.beh.zone === 'lounge' || a.beh.pose === 'drink') {
        a.micro = r < 0.4 ? 'look' : r < 0.7 ? 'sip' : 'stretch';
      } else if (a.beh.pose === 'think' || a.beh.pose === 'read') {
        a.micro = r < 0.5 ? 'look' : 'none';
      } else a.micro = 'none';
      if (a.micro === 'look') {
        a.lookFacing = standing ? (a.rnd() < 0.5 ? 'left' : 'right') : a.rnd() < 0.5 ? 'left' : 'right';
      }
      a.microUntil = this.time + 900 + a.rnd() * 1300;
      a.nextMicroAt = a.microUntil + 3000 + a.rnd() * 7000;
    }
    if (a.micro !== 'none' && this.time >= a.microUntil) a.micro = 'none';
    if (a.bubble && this.time >= a.bubbleUntil) a.bubble = null;
    a.pose = this.poseOf(a);
  }

  /**
   * (WP8) widget life budget (WIDGET.md §3): a calm agent at its desk does one idle gesture (sip,
   * stretch, look around) or a coffee walk at most every 40–90 s, and only one agent on the whole
   * island does so at a time. Nothing in focus mode.
   */
  private widgetLife(a: Actor): void {
    if (a.micro !== 'none' && (this.focus || a.level !== 'calm')) a.micro = 'none';
    if (this.focus || this.time < a.nextLifeAt || this.time < this.lifeBusyUntil) return;
    const home = this.seating.homeOf(a.id);
    if (!a.atSpot || a.level !== 'calm' || (a.beh.pose !== 'idle' && a.beh.pose !== 'drink') || !home || home.kind !== 'desk' || a.spot !== home) return;
    const r = a.rnd();
    if (r < 0.35 && this.seating.isFree('idle:coffee')) {
      a.wanderUntil = this.time + 7000 + a.rnd() * 4000;
      this.lifeBusyUntil = a.wanderUntil + 6000;
      a.dirty = true;
    } else {
      a.micro = r < 0.6 ? 'sip' : r < 0.82 ? 'stretch' : 'look';
      if (a.micro === 'look') a.lookFacing = a.rnd() < 0.5 ? 'left' : 'right';
      a.microUntil = this.time + 1500 + a.rnd() * 1000;
      this.lifeBusyUntil = a.microUntil;
    }
    a.nextLifeAt = this.time + LIFE_MIN_MS + a.rnd() * LIFE_SPREAD_MS;
  }

  private poseOf(a: Actor): Pose {
    if (a.phase === 'reporting') return 'handOver';
    if (!a.atSpot) return 'walk';
    const b = a.beh;
    if (a.seat === 'stand') {
      const prop = a.spot?.prop;
      if (b.zone === 'lounge' || (this.widget && a.spot?.kind === 'idle' && a.level === 'calm')) {
        if (prop === 'coffee' || prop === 'water') return 'drink';
        if (prop === 'books' || prop === 'window') return 'look';
        if (prop === 'chat') return 'chat';
        return 'phone';
      }
      switch (b.pose) {
        case 'raiseHand':
        case 'raiseHalf':
        case 'holdFile':
        case 'celebrate':
        case 'error':
          return b.pose;
        case 'still':
          return 'still';
        case 'sleep':
        case 'idle':
          return 'idle';
        default:
          return 'phone';
      }
    }
    if (a.seat === 'sofa') return b.pose === 'sleep' ? 'sleep' : b.pose === 'still' ? 'still' : 'idle';
    return b.pose;
  }

  // ---------------------------------------------------------------- widget allocation

  /**
   * (WP8) Widget priority seating (sim/widgetSeats.ts): needs-me agents always get a desk, whoever
   * loses a desk moves to the lounge, the rest walk out to the elevator and are counted in "+N".
   * `fromFeed`: called from setAgents (agents first seen long ago may be placed directly).
   */
  private allocateWidget(fromFeed: boolean): void {
    this.lastPlanAt = this.time;
    const order: SeatCandidate[] = [];
    for (const e of this.roster) {
      const a = this.actors.get(e.agent.id);
      if (!a || a.leaving || a.removed) continue;
      order.push({ id: a.id, rank: ATTENTION_RANK[a.level] });
    }
    const plan = planWidgetSeats(order, this.seatPlan, { desks: this.seating.spots('desk').length, lounge: WIDGET_LOUNGE_SPOTS.length, now: this.time });
    this.seatPlan = plan;
    const toSeat: Actor[] = [];
    let hidden = 0;
    let hiddenNeed = 0;
    let hiddenMaybe = 0;
    for (const c of order) {
      const a = this.actors.get(c.id)!;
      const tier = plan.get(c.id)?.tier ?? null;
      if (tier === null) {
        hidden++;
        if (needsMe(a.level)) hiddenNeed++;
        if (a.level === 'maybeWaiting') hiddenMaybe++;
      }
      const home = this.seating.homeOf(a.id);
      const homeTier = home ? (home.kind === 'desk' ? 'desk' : 'lounge') : null;
      if (home && tier === homeTier) continue;
      if (home) this.seating.release(a.id);
      if (tier === null) {
        if (!a.hidden && !a.folding) {
          a.folding = true;
          a.wanderUntil = 0;
          a.dirty = true;
        }
      } else toSeat.push(a);
    }
    for (const a of toSeat) {
      const tier = plan.get(a.id)!.tier;
      const spot = tier === 'desk' ? this.freeDesk(a.id) : this.freeLounge(a);
      if (!spot) continue;
      this.seating.assignTo(a.id, spot);
      if (a.hidden) {
        a.hidden = false;
        a.folding = false;
        const direct = a.directPlace && fromFeed;
        a.directPlace = false;
        if (direct) this.placeAtTarget(a);
        else this.arriveFromDoor(a);
      } else {
        a.folding = false;
        if (a.phase === 'exiting') a.phase = 'walking';
        a.dirty = true;
      }
    }
    this.hiddenCount = hidden;
    this.hiddenNeedsMe = hiddenNeed;
    this.hiddenMaybe = hiddenMaybe;
  }

  /** a free desk, preferring the one the agent had last */
  private freeDesk(id: AgentId): SpotDef | null {
    const desks = this.seating.spots('desk');
    const last = this.seating.lastHomeOf(id);
    const mine = last ? desks.find((s) => s.id === last) : undefined;
    if (mine && this.takeable(mine)) return mine;
    return desks.find((s) => this.takeable(s)) ?? null;
  }

  /** a free lounge spot: the loveseat first (laptop on the lap), then the coffee spot */
  private freeLounge(a: Actor): SpotDef | null {
    const last = this.seating.lastHomeOf(a.id);
    const spots = WIDGET_LOUNGE_SPOTS.map((id) => this.world.spots.find((s) => s.id === id)).filter((s): s is SpotDef => !!s);
    const mine = last ? spots.find((s) => s.id === last) : undefined;
    if (mine && this.takeable(mine)) return mine;
    return spots.find((s) => this.takeable(s)) ?? null;
  }

  /** free, or only borrowed by a coffee walk (which then ends) */
  private takeable(s: SpotDef): boolean {
    const who = this.seating.occupantOf(s.id);
    if (!who) return true;
    if (this.seating.homeOf(who)?.id === s.id) return false;
    this.seating.releaseTemp(who);
    const w = this.actors.get(who);
    if (w) {
      w.wanderUntil = 0;
      w.dirty = true;
    }
    return true;
  }
}

/**
 * Office simulation (pure, no DOM): actors, movement, spot reservations, lifecycle
 * (arrive → work → lounge/sofa → report → leave). Fixed-timestep friendly: `update(dt)`.
 */
import type { AgentId, AgentSnapshot, AgentStatus } from '../../../../shared/types';
import { appearanceFromSeed, type Appearance } from '../core/appearance';
import { ACCENTS } from '../core/palette';
import { hashString, mulberry32 } from '../core/rng';
import { buildGrid, findPath, isWalkable, type Grid } from '../world/pathfinding';
import { TILE, type Facing, type SeatKind, type SpotDef, type WorldDef } from '../world/types';
import { behaviourFor, IDLE_TO_LOUNGE_S, STATUS_PRIORITY, type Behaviour, type Pose } from './director';
import { Seating } from './seating';

export const WALK_SPEED = 2.5 * TILE; // px / s
export const HURRY_SPEED = 4 * TILE;
/** agents first seen with a status older than this are placed directly (no parade) */
export const PLACE_DIRECTLY_AFTER_MS = 10_000;
const BUBBLE_MS = 5200;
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
}

export interface SimOptions {
  seed?: number;
  scene: 'office' | 'widget';
  /** max seconds simulated per update call (safety) */
}

export function statusAgeMs(snap: AgentSnapshot, nowMs: number): number {
  return Math.max(0, nowMs - (snap.statusSince || nowMs));
}

function clipText(s: string, n: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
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
  }

  get widget(): boolean {
    return this.opts.scene === 'widget';
  }

  /** Feed the full agent list. `nowMs` = wall clock (epoch ms) used for status ages. */
  setAgents(list: readonly AgentSnapshot[], nowMs: number): void {
    const present = new Set<AgentId>();
    const incoming = this.widget ? list.filter((a) => a.status !== 'offline') : list;
    for (const snap of incoming) {
      present.add(snap.id);
      const a = this.actors.get(snap.id);
      if (a) this.updateActor(a, snap, nowMs);
      else if (snap.status !== 'offline') this.addActor(snap, nowMs);
    }
    for (const a of this.list) {
      if (!present.has(a.id) && !a.removed) {
        a.removed = true;
        this.startLeaving(a);
      }
    }
    if (this.widget) this.allocateWidget(nowMs);
    this.first = false;
  }

  /** advance the simulation by dt ms */
  update(dt: number): void {
    this.time += dt;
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
        this.list.splice(i, 1);
        this.actors.delete(a.id);
        this.seating.release(a.id);
        this.events.push({ type: 'leave', id: a.id });
        if (this.widget) this.allocateWidget(null);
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

  private addActor(snap: AgentSnapshot, nowMs: number): void {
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
      beh: behaviourFor({ status: snap.status, activity: snap.activity, kind: snap.kind, statusAge: age / 1000, certain: snap.waiting?.certain }),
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
      directPlace: false
    };
    a.nextMicroAt = this.time + 2000 + a.rnd() * 6000;
    this.actors.set(a.id, a);
    this.list.push(a);
    const direct = this.first || age > PLACE_DIRECTLY_AFTER_MS;
    if (this.widget) {
      // widget allocation decides visibility; place directly unless it is a fresh arrival
      a.hidden = true;
      a.directPlace = direct;
      return;
    }
    this.seat(a);
    if (direct) this.placeAtTarget(a);
    else this.arriveFromDoor(a);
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

  private updateActor(a: Actor, snap: AgentSnapshot, nowMs: number): void {
    const prev = a.snap;
    a.snap = snap;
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
    if (snap.lastText && snap.lastText !== a.lastText && !this.widget) {
      a.bubble = clipText(snap.lastText, 40);
      a.bubbleUntil = this.time + BUBBLE_MS;
    }
    a.lastText = snap.lastText;
    if (snap.status === 'offline') {
      if (!a.leaving) this.startLeaving(a);
    } else if (a.leaving && !a.removed) {
      // back online: cancel leaving
      a.leaving = false;
      a.reported = false;
      if (a.phase === 'exiting' || a.phase === 'reporting' || a.phase === 'leaving') a.phase = 'walking';
      if (!this.widget || !a.hidden) this.seat(a);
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
    a.beh = behaviourFor({ status, activity: snap.activity, kind: snap.kind, statusAge: age, certain: snap.waiting?.certain });
    if (a.leaving) {
      if (!a.reported && snap.kind === 'subagent' && !this.widget) {
        const r = this.reportSpot(a);
        if (r) return r;
        a.reported = true;
      }
      return this.doorSpot;
    }
    const home = this.seating.homeOf(a.id) ?? this.seat(a);
    switch (a.beh.zone) {
      case 'lounge': {
        if (this.widget) return home;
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
        if (this.widget) return home;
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
    if (s.id === this.world.doorSpot && (a.leaving || a.beh.zone === 'exit')) {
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
    // micro behaviours (seeded)
    if (a.atSpot && this.time >= a.nextMicroAt) {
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

  private poseOf(a: Actor): Pose {
    if (a.phase === 'reporting') return 'handOver';
    if (!a.atSpot) return 'walk';
    const b = a.beh;
    if (a.seat === 'stand') {
      const prop = a.spot?.prop;
      if (b.zone === 'lounge') {
        if (prop === 'coffee' || prop === 'water') return 'drink';
        if (prop === 'books' || prop === 'window') return 'look';
        if (prop === 'chat') return 'chat';
        return 'phone';
      }
      switch (b.pose) {
        case 'raiseHand':
        case 'celebrate':
        case 'error':
          return b.pose;
        case 'sleep':
        case 'idle':
          return 'idle';
        default:
          return 'phone';
      }
    }
    if (a.seat === 'sofa') return b.pose === 'sleep' ? 'sleep' : 'idle';
    return b.pose;
  }

  // ---------------------------------------------------------------- widget allocation

  /** Widget: at most N desks; extra agents are hidden (+N chip). */
  private allocateWidget(nowMs: number | null): void {
    const desks = this.seating.spots('desk').length;
    const candidates = this.list.filter((a) => !a.leaving);
    let seated = candidates.filter((a) => !a.hidden).length;
    const waiting = candidates
      .filter((a) => a.hidden)
      .sort((x, y) => STATUS_PRIORITY[x.snap.status] - STATUS_PRIORITY[y.snap.status] || x.order - y.order);
    for (const a of waiting) {
      if (seated >= desks) break;
      const s = this.seat(a);
      if (!s) break;
      a.hidden = false;
      seated++;
      const direct = a.directPlace;
      a.directPlace = false;
      if (direct && nowMs !== null) this.placeAtTarget(a);
      else this.arriveFromDoor(a);
    }
    this.hiddenCount = candidates.filter((a) => a.hidden).length;
  }
}

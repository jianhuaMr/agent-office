/**
 * Office simulation (pure, no DOM): actors, movement, spot reservations, lifecycle
 * (arrive → work → lounge/sofa → report → leave). Fixed-timestep friendly: `update(dt)`.
 *
 * (WP10) A finished turn: back at the desk the person stretches (~1.2 s) and puts the
 * deliverable down (`Actor.placed`: only then does the desk show it), then lives by the normal
 * idle rules — lounge after ~30 s, a nap or their habit on a long break. The deliverable stays
 * on the desk until the user has looked at it, wherever the person is.
 * (WP12) Each person walks and rests their own way (`StaffTraits`, sim/life.ts).
 * (WP11b) The meeting room is used only while a lead really works with >= 2 interns at once
 * (sim/meeting.ts).
 */
import { ATTENTION_RANK, attentionOf, buildRoster, levelSince, needsMe, type AttentionLevel, type RosterEntry } from '../../../../shared/attention';
import { traitsOf, type StaffTraits } from '../../../../shared/staff';
import type { AgentId, AgentSnapshot, AgentStatus, Locale } from '../../../../shared/types';
import { appearanceFromSeed, type Appearance } from '../core/appearance';
import { ACCENTS } from '../core/palette';
import { hashString, mulberry32 } from '../core/rng';
import { buildGrid, findPath, isWalkable, type Grid } from '../world/pathfinding';
import { TILE, type Facing, type SeatKind, type SpotDef, type WorldDef } from '../world/types';
import { clipUnits } from '../text';
import { WIDGET_LOUNGE_SPOTS } from '../world/widgetMap';
import { behaviourFor, IDLE_TO_LOUNGE_S, type Behaviour, type Pose, type Ritual } from './director';
import { GESTURE_MS, nextGesture, pickBreakSpot, preferredSpots, WALK_POSE, WALK_SPEED_MUL, type Gesture } from './life';
import { collaborating, collaboratingTeams, leadBusy, MeetingWatch, meetingBoard, REPORT_STACK, rowState, stillAtWork, type MeetingBoardView, type MeetingReport, type MeetingRow } from './meeting';
import { ME_AWAY, ME_ID, ME_LOOK, meSeatOf, meSnapshot, residentId, residentSnapshot, UNBOUND_LOOK, type MeSpec, type Presence, type ResidentSpec } from './presence';
import { fits, mayStart, SCRIPTS, type BeatMoment, type Carry, type Place, type ScriptDef, type Step } from './scripts';
import { Seating } from './seating';
import { planWidgetSeats, type SeatCandidate, type SeatState } from './widgetSeats';

export const WALK_SPEED = 2.5 * TILE; // px / s
export const HURRY_SPEED = 4 * TILE;
/** agents first seen with a status older than this are placed directly (no parade) */
export const PLACE_DIRECTLY_AFTER_MS = 10_000;
const BUBBLE_MS = 5200;
/** (WP10) the stretch at the end of a turn … */
export const STRETCH_MS = 1200;
/** … and the small put-down after which the deliverable lies on the desk */
export const PUTDOWN_MS = 700;
/** (WP10) a ritual still waiting for its person to reach the desk after this long: place directly */
const RITUAL_TIMEOUT_MS = 60_000;
/** (WP11b) an intern puts its report on the meeting table before leaving */
export const HAND_IN_MS = 1100;
/** (WP8) widget life budget: one idle gesture / coffee walk per agent every 40–90 s … */
export const LIFE_MIN_MS = 40_000;
export const LIFE_SPREAD_MS = 50_000;
/** … and the widget re-checks its seating plan this often (hysteresis timers) */
const REPLAN_MS = 1000;
/** (WP8) office speech bubbles: ≈ 20 CJK / 34 Latin characters (text.ts bubbleBudget) */
const OFFICE_BUBBLE_UNITS = 40;
const REPORT_MS = 1900;
const FADE_MS = 350;

/** (WP10) 'placed': a deliverable was just put down on a desk (the desks must be redrawn) */
export type SimEventType = 'done' | 'waiting' | 'arrive' | 'leave' | 'placed';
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
  /** (WP10) end-of-turn ritual ('none' = not in one) */
  ritual: Ritual | 'none';
  /** sim time the current ritual step ends / the ritual started ('pending') */
  ritualUntil: number;
  ritualSince: number;
  /** (WP10) the deliverable is on the desk (put down, or there already when first seen) */
  placed: boolean;
  /** `delivery.at` of the delivery handled last (0 = none) */
  deliveryAt: number;
  /** (WP12) personality: walk, break spot, rest habit (staff directory or the seed) */
  traits: StaffTraits;
  traitsKey: string;
  /** (WP12) a habit gesture at a break spot (or a seated stretch at the desk) */
  gesture: Gesture;
  gestureUntil: number;
  /** (WP11b) an intern that handed its report in at the meeting and is walking out */
  dismissed: boolean;
  /** (WP11b) putting the report on the meeting table until this sim time (0 = not) */
  handInUntil: number;
  /** the last status before going offline (a hand-over needs a real turn end) */
  lastLive: AgentStatus;
  /** (WP10) sim time the person became idle: the end of the turn, kept through delivered → calm and done → idle */
  calmSince: number;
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
  /** (v0.3.0) bound to a session, without one, going home, a helper, or the user (sim/presence.ts) */
  presence: Presence;
  /** (v0.3.0) the beat being played (sim/scripts.ts), or null */
  script: RunningScript | null;
  /** (v0.3.0) what the person carries in the hands right now (drawn over the walk / pose) */
  carry: Carry | null;
  /** (v0.3.0) standing by the user's desk until the state ends: the look steps on the slow clock */
  visitWait: boolean;
}

/** (v0.3.0) a beat in progress */
export interface RunningScript {
  def: ScriptDef;
  /** index of the current step */
  i: number;
  /** sim time the current hold ends (0: not started; Infinity: until the state ends) */
  until: number;
  /** where the current walk goes (null: not chosen yet) */
  target: SpotDef | null;
  /** the colleague of the moment (the user's handover goes to their desk) */
  colleague: AgentId;
  /** a question: the notebook instead of the document */
  notebook: boolean;
  /** (v0.3.0) its end state only: walks are not walked, timed holds take no time (a moment not acted out) */
  instant?: boolean;
  /** (v0.3.0) the delivery it is about (`OfficeBeat.at`): only that one's copy goes to the user's desk */
  at?: number;
  /** the state changed to one the beat was not written for: cut on the next step */
  cut: boolean;
}

/** what is shown in the hands for a step: the notebook stands in for the document of a question */
function carryOf(rs: RunningScript, c: Carry | undefined): Carry | null {
  if (!c) return null;
  return c === 'doc' && rs.notebook ? 'notebook' : c;
}

/** (v0.3.0) a beat handed to the simulation: acted out (`played`) or only its end state drawn (`settled`, maybe later) */
interface BeatLogEntry {
  kind: BeatMoment['kind'];
  agentId: AgentId;
  live: boolean;
  played: boolean;
  settled: boolean;
}

/** (v0.3.0) beats kept in `Simulation.beatLog` */
const BEAT_LOG_MAX = 64;

/** a visiting spot (beside the user's desk, beside a colleague's desk) */
export function isVisitSpot(s: SpotDef | null | undefined): boolean {
  return !!s && s.id.startsWith('visit:');
}

export interface SimOptions {
  seed?: number;
  scene: 'office' | 'widget';
  /** (WP8) focus mode at start (see `OfficeSim.setFocus`) */
  focus?: boolean;
  /** (WP10) reduced motion at start (see `OfficeSim.setReducedMotion`) */
  reduced?: boolean;
}

/** (WP11b) the meeting in the meeting room (at most one) */
export interface Meeting {
  lead: AgentId;
  /**
   * every intern of the lead in this meeting, in order of joining (with or without a chair; they
   * keep their row after leaving: "✓ 已交回", "× 遇到困难", "? 已离开")
   */
  rows: MeetingRow[];
  /** interns of the lead that had finished before the meeting began (not part of it) */
  skip: Set<AgentId>;
  /** the lead's title for the turn (else the board uses the first delegation) */
  title: string | undefined;
  startedAt: number;
  /** reports on the table, one per intern that handed in (a reused chair gets a second sheet) */
  reports: MeetingReport[];
}

/** a desk-like home: the deliverable is put down (and drawn) there */
function deskLike(s: SpotDef | null | undefined): boolean {
  return !!s && (s.kind === 'desk' || s.kind === 'laptop' || s.id.startsWith('extra:'));
}

/** the break kinds of spot */
const BREAK_KINDS: readonly SpotDef['kind'][] = ['idle', 'sofa'];

/** (WP12) what a resting person does at the desk: the habit (book, phone, stretch) is for break spots */
function deskRest(p: Pose): Pose {
  return p === 'book' || p === 'phone' || p === 'stretch' ? 'idle' : p;
}

/** (WP11b) a meeting participant that walks to a chair: working or waiting (not unconfirmed, not stuck) */
function wantsChair(row: MeetingRow): boolean {
  return row.state === 'working' || row.state === 'waiting' || row.state === 'maybe';
}

/** the turn ended normally (an intern that ends like this has a report to hand over) */
function turnEnded(st: AgentStatus): boolean {
  return st === 'done' || st === 'idle' || st === 'resting';
}

/** wall-clock start of idle time: the end of the turn (the level's start or the last activity, earliest) */
function calmStartWall(snap: AgentSnapshot, since: number): number {
  const last = snap.lastActivityAt;
  return last && last < since ? last : since;
}

/** idle people (nothing unseen, or a deliverable on the desk): the only ones with a life */
export function calmLevel(level: AttentionLevel): boolean {
  return level === 'calm' || level === 'delivered';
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
  /** (WP9) of those: certain waits, errors and guessed waits, each counted and worded apart */
  hiddenWaiting = 0;
  hiddenError = 0;
  hiddenMaybe = 0;
  /** (WP8) widget: main agents in priority order (subagents rolled up), as last fed */
  roster: RosterEntry[] = [];
  /** (WP8) focus mode: no wandering, idle gestures or rituals */
  focus: boolean;
  /** (WP10) reduced motion: no stretch / put-down (the deliverable appears at once), plain walks */
  reduced: boolean;
  /** (WP11b) the meeting being held (office), or null — the meeting room's lights follow it */
  meeting: Meeting | null = null;
  /** (WP11b) bumps whenever the meeting starts, ends or its whiteboard changes */
  meetingVersion = 0;
  private readonly watch = new MeetingWatch();
  /** (WP11b) interns that handed their report in and left: not brought back while they stay finished */
  private readonly dismissedIds = new Set<AgentId>();
  /** (WP11b) where the lead stands: in front of the whiteboard, at the head of the room */
  readonly leadSpot: SpotDef | null = null;
  private readonly chatSpots: readonly SpotDef[];
  private boardCache: MeetingBoardView | null = null;
  private boardKey = '';
  /** (WP11b) next time interns without a chair look for a free one */
  private chairCheckAt = 0;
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
  /** (v0.3.0) the people without a session, by staff id (office; sim/presence.ts) */
  private readonly residentSpecs = new Map<string, ResidentSpec>();
  /**
   * (v0.3.0) people who went home (or were off duty when first fed): they walk back in from the
   * elevator in the morning; everyone else is simply there (the office opens with its team)
   */
  private readonly wentHome = new Set<string>();
  /** (v0.3.0) the user's desk (office: `world.mySeat`, else none) and the user as last fed */
  readonly meSeat: SpotDef | null = null;
  private meSpec: MeSpec | null = null;
  /** (v0.3.0) the copy of a result left on the user's desk by the delivery beat */
  meDesk: { agentId: AgentId; at: number } | null = null;
  /** (v0.3.0) visiting spots held: spot id → who stands (or walks) there */
  private readonly visits = new Map<string, AgentId>();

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
    this.reduced = opts.reduced ?? false;
    this.chatSpots = world.spots.filter((s) => s.prop === 'chat');
    const mr = world.meetingRoom;
    if (mr && opts.scene === 'office') {
      const tx = mr.tx + 1;
      const ty = mr.ty + 1;
      if (isWalkable(this.grid, tx, ty)) this.leadSpot = { id: 'meeting:lead', kind: 'stand', tx, ty, x: tx * TILE + 8, y: ty * TILE + 12, facing: 'down', seat: 'stand' };
    }
    if (opts.scene === 'office') this.meSeat = meSeatOf(world);
  }

  /** (WP10) reduced motion: rituals in progress end at once (the deliverables appear) */
  setReducedMotion(on: boolean): void {
    this.reduced = on;
    if (!on) return;
    for (const a of this.list) {
      // (v0.3.0) a beat on its way: there at once
      const rs = a.script;
      if (rs?.target && !a.atSpot) this.teleport(a, rs.target);
      if (a.ritual !== 'none') this.place(a);
      // no stretching, no book or phone brought up: gestures end at once
      if (a.gesture !== 'none') {
        a.gesture = 'none';
        a.dirty = true;
      }
    }
  }

  /** (WP8) focus mode: ambient life stops at once (walks back, no gestures, no celebration) */
  setFocus(on: boolean): void {
    if (on === this.focus) return;
    this.focus = on;
    if (!on) {
      // idle people may go for a break again
      for (const a of this.list) if (calmLevel(a.level)) a.dirty = true;
      return;
    }
    for (const a of this.list) {
      if (a.wanderUntil > 0 || a.micro !== 'none' || a.gesture !== 'none' || a.beh.zone === 'lounge') a.dirty = true;
      if (a.ritual !== 'none') this.place(a);
      a.wanderUntil = 0;
      a.micro = 'none';
      a.gesture = 'none';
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
        else if (snap.status !== 'offline') {
          // (WP11b) an intern that handed its report in stays gone while it stays finished
          if (this.dismissedIds.has(snap.id)) {
            if (!collaborating(level)) continue;
            this.dismissedIds.delete(snap.id);
            this.takeReport(snap.id);
          }
          this.addActor(snap, nowMs, level, ownLevelSince(snap, level), snap);
        }
      }
      for (const id of this.dismissedIds) if (!present.has(id)) this.dismissedIds.delete(id);
    }
    for (const a of [...this.list]) {
      // (v0.3.0) people without a session and the user are not agents: never "gone from the list"
      if (a.presence === 'unbound' || a.presence === 'offDuty' || a.presence === 'me') continue;
      if (!present.has(a.id) && !a.removed) {
        // a person of the team stays in the office without the session
        if (this.unbind(a)) continue;
        a.removed = true;
        this.startLeaving(a);
      }
    }
    if (this.widget) this.allocateWidget(true);
    else {
      this.feedMeeting(list);
      this.syncResidents();
    }
    this.first = false;
  }

  /** advance the simulation by dt ms */
  update(dt: number): void {
    this.time += dt;
    if (this.widget && this.time - this.lastPlanAt >= REPLAN_MS) this.allocateWidget(false);
    if (!this.widget && !this.meeting && this.leadSpot) {
      const due = this.watch.due(this.time);
      if (due) this.startMeeting(due);
    }
    if (this.meeting && this.time >= this.chairCheckAt) {
      // (WP11b) a chair freed up: interns working at a desk outside take it
      this.chairCheckAt = this.time + 1000;
      for (const row of this.meeting.rows) {
        const a = this.actors.get(row.id);
        if (a && !a.dismissed && !a.leaving && this.seating.tempOf(a.id)?.kind !== 'meeting' && wantsChair(row)) a.dirty = true;
      }
    }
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

  /** `presence` (v0.3.0): a person without a session or the user — the caller seats and places them */
  private addActor(snap: AgentSnapshot, nowMs: number, level: AttentionLevel, levelSinceMs: number, levelSnap: AgentSnapshot, presence?: Presence): Actor {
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
      beh: behaviourFor({ status: snap.status, activity: snap.activity, kind: snap.kind, statusAge: age / 1000, certain: snap.waiting?.certain, level }),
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
      ritual: 'none',
      ritualUntil: 0,
      ritualSince: 0,
      placed: false,
      deliveryAt: 0,
      traits: traitsOf(snap.avatarSeed),
      traitsKey: '',
      gesture: 'none',
      gestureUntil: 0,
      dismissed: false,
      handInUntil: 0,
      lastLive: snap.status === 'offline' ? 'working' : snap.status,
      calmSince: levelStart(this.time, nowMs, calmStartWall(snap, levelSinceMs)),
      folding: false,
      wanderUntil: 0,
      nextLifeAt: 0,
      liveShown: snap.liveText?.text,
      textBubble: false,
      presence: presence ?? (snap.kind === 'subagent' ? 'helper' : 'bound'),
      script: null,
      carry: null,
      visitWait: false
    };
    a.nextMicroAt = this.time + 2000 + a.rnd() * 6000;
    // stagger the widget's first idle gesture over the first minute
    a.nextLifeAt = this.time + 8000 + a.rnd() * LIFE_MIN_MS;
    this.actors.set(a.id, a);
    this.list.push(a);
    if (presence) return a;
    // a deliverable that exists when the person is first seen is already on the desk
    this.syncDelivery(a, snap, true);
    const direct = this.first || age > PLACE_DIRECTLY_AFTER_MS;
    if (this.widget) {
      // widget allocation decides visibility; place directly unless it is a fresh arrival
      a.hidden = true;
      a.directPlace = direct;
      return a;
    }
    // (v0.3.0) a known colleague is in the office already: the session gives them a soul, nobody
    // new steps out of the elevator
    const res = snap.kind === 'main' ? this.residentOf(a) : undefined;
    if (res) {
      this.adopt(a, res, direct);
      return a;
    }
    this.seat(a);
    if (direct) this.placeAtTarget(a);
    else this.arriveFromDoor(a);
    return a;
  }

  // ---------------------------------------------------------------- (v0.3.0) presence

  /** the staff id an agent is bound to (the directory's binding, else the snapshot's) */
  private staffIdOf(a: Actor): string | undefined {
    return this.seating.staffOf(a.id)?.id ?? a.snap.staffId;
  }

  /** the person without a session that a new agent is (in the office, not on the way home) */
  private residentOf(a: Actor): Actor | undefined {
    const sid = this.staffIdOf(a);
    const r = sid ? this.actors.get(residentId(sid)) : undefined;
    return r && r.presence === 'unbound' && !r.leaving ? r : undefined;
  }

  /**
   * A session is attached to a person who is in the office: the agent takes the person's place
   * (where they stand or sit right now). Live: they put the cup down and walk back to their desk
   * (the 'bind' script — not while a certain wait asks for them at once: that wins); first seen
   * long ago, from history or with reduced motion: at the desk at once.
   */
  private adopt(a: Actor, res: Actor, direct: boolean): void {
    const standing = res.atSpot && res.seat === 'stand';
    const x = res.x;
    const y = res.y;
    const facing = res.facing;
    const alpha = res.alpha;
    this.dropActor(res);
    this.seat(a);
    if (direct || this.reduced) {
      this.placeAtTarget(a);
      return;
    }
    a.x = x;
    a.y = y;
    a.facing = facing;
    a.alpha = Math.max(alpha, 0.2);
    a.phase = 'walking';
    a.atSpot = false;
    a.spot = null;
    a.seat = 'stand';
    a.dirty = true;
    if (standing && !this.focus && fits(SCRIPTS.bind, a.level)) this.startScript(a, SCRIPTS.bind, a.id, false);
  }

  /** an actor leaves the scene at once (no walk, no fade): it became someone else */
  private dropActor(a: Actor): void {
    const i = this.list.indexOf(a);
    if (i >= 0) this.list.splice(i, 1);
    this.actors.delete(a.id);
    this.seating.release(a.id);
    this.seating.setResident(a.id, null);
    this.releaseVisit(a.id);
  }

  /**
   * The session of a bound person ended: the person stays in the office (same place, then their
   * break spot or desk). At night they go home instead (the elevator, as before). Returns false
   * when this is not a person of the team (the agent leaves as before).
   */
  private unbind(a: Actor): boolean {
    if (this.widget || a.snap.kind !== 'main' || a.presence !== 'bound') return false;
    const sid = this.staffIdOf(a);
    const spec = sid ? this.residentSpecs.get(sid) : undefined;
    if (!spec || spec.presence !== 'unbound' || this.actors.has(residentId(spec.staffId))) return false;
    const from = { x: a.x, y: a.y, facing: a.facing, alpha: a.alpha, atSpot: a.atSpot, spot: a.spot, seat: a.seat };
    this.dropActor(a);
    this.events.push({ type: 'leave', id: a.id });
    const r = this.addResident(spec, 'direct');
    if (this.reduced) return true;
    // where the agent was: the person walks on from there (to a break spot, or stays at the desk)
    r.x = from.x;
    r.y = from.y;
    r.facing = from.facing;
    r.alpha = from.alpha;
    if (from.atSpot && from.spot && from.spot.id === this.seating.homeOf(r.id)?.id) {
      r.spot = from.spot;
      r.atSpot = true;
      r.phase = 'at';
      r.seat = from.seat;
    } else {
      r.spot = null;
      r.atSpot = false;
      r.phase = 'walking';
      r.seat = 'stand';
    }
    this.seating.releaseTemp(r.id);
    r.dirty = true;
    return true;
  }

  /**
   * (v0.3.0) The people without a session (office): who of the team is in the office and who has
   * gone home. Anyone bound to a present agent is that agent. Fed by the engine from the staff
   * directory (`StaffInfo.presence`) and the clock (sim/presence.ts).
   */
  setResidents(specs: readonly ResidentSpec[]): void {
    if (this.widget) return;
    this.residentSpecs.clear();
    for (const sp of specs) this.residentSpecs.set(sp.staffId, sp);
    this.syncResidents();
  }

  private syncResidents(): void {
    if (this.widget) return;
    const bound = new Set<string>();
    for (const a of this.list) {
      if (a.presence !== 'bound' || a.leaving) continue;
      const sid = this.staffIdOf(a);
      if (sid) bound.add(sid);
    }
    for (const spec of this.residentSpecs.values()) {
      const r = this.actors.get(residentId(spec.staffId));
      if (bound.has(spec.staffId)) {
        // bound to a session already (the agent arrived before the directory said so)
        if (r) this.dropActor(r);
        continue;
      }
      if (spec.presence === 'unbound') {
        if (!r) {
          this.addResident(spec, this.wentHome.has(spec.staffId) && !this.reduced ? 'door' : 'direct');
          this.wentHome.delete(spec.staffId);
        } else {
          if (r.leaving) {
            // called back on the way out (the morning came early, a setting changed)
            r.leaving = false;
            r.presence = 'unbound';
            if (r.phase === 'exiting' || r.phase === 'leaving') r.phase = 'walking';
            r.spot = null;
            r.atSpot = false;
            r.alpha = Math.max(r.alpha, 0.2);
            this.seat(r);
            r.dirty = true;
          }
          this.refreshResident(r, spec);
        }
      } else if (r && !r.leaving) this.sendHome(r);
      else if (!r) this.wentHome.add(spec.staffId);
    }
    for (const a of this.list) {
      if (a.presence !== 'unbound' || a.leaving) continue;
      const sid = a.snap.staffId;
      if (!sid || !this.residentSpecs.has(sid)) this.sendHome(a);
    }
  }

  /** a person without work goes home: out through the elevator (reduced motion: gone at once) */
  private sendHome(r: Actor): void {
    r.presence = 'offDuty';
    if (r.snap.staffId) this.wentHome.add(r.snap.staffId);
    this.startLeaving(r);
    if (this.reduced) {
      r.phase = 'exiting';
      r.alpha = 0;
    }
  }

  private refreshResident(r: Actor, spec: ResidentSpec): void {
    const s = r.snap;
    if (s.displayName === spec.name && s.avatarSeed === spec.seed && s.project.key === spec.project.key && s.departmentId === spec.departmentId) return;
    r.snap = residentSnapshot(spec);
    r.levelSnap = r.snap;
    if (s.avatarSeed !== spec.seed) r.app = appearanceFromSeed(spec.seed, 'main');
    r.accent = hashString(spec.project.key) % ACCENTS.length;
  }

  /** a person of the team without a session enters the scene: 'door' — walks in (the morning) */
  private addResident(spec: ResidentSpec, how: 'direct' | 'door'): Actor {
    const snap = residentSnapshot(spec);
    const a = this.addActor(snap, 0, 'calm', 0, snap, 'unbound');
    a.beh = UNBOUND_LOOK;
    a.lastLive = 'idle';
    this.seating.setResident(a.id, spec.staffId);
    this.seat(a);
    if (how === 'direct') this.placeAtTarget(a);
    else this.arriveFromDoor(a);
    return a;
  }

  /**
   * (v0.3.0) The user (office, with a desk reserved for them): an ordinary staff figure at an
   * ordinary desk with a small name tag. Present: sitting there; away from the computer: the chair
   * is empty (no walk to the elevator). null: no figure for the user.
   */
  setMe(spec: MeSpec | null): void {
    if (this.widget || !this.meSeat) {
      this.meSpec = spec;
      return;
    }
    const seat = this.meSeat;
    let me = this.actors.get(ME_ID);
    this.meSpec = spec;
    if (!spec) {
      if (me) this.dropActor(me);
      this.seating.reserve(null);
      this.markMoved(this.seating.takeMoves());
      return;
    }
    this.seating.reserve(seat.id);
    this.markMoved(this.seating.takeMoves());
    if (!me) {
      const snap = meSnapshot(spec);
      me = this.addActor(snap, 0, 'calm', 0, snap, 'me');
      me.beh = ME_LOOK;
      this.seating.assignTo(me.id, seat);
      this.placeAtTarget(me);
    } else if (me.snap.displayName !== spec.name || me.snap.avatarSeed !== spec.seed) {
      const snap = meSnapshot(spec);
      me.snap = snap;
      me.levelSnap = snap;
      if (snap.avatarSeed !== me.app.seed) me.app = appearanceFromSeed(snap.avatarSeed, 'main');
    }
    const away = !spec.present;
    if (away && me.script) this.cutScript(me);
    if (away !== me.hidden) {
      me.hidden = away;
      if (!away) this.placeAtTarget(me);
    }
    me.beh = away ? ME_AWAY : ME_LOOK;
    if (!away) this.settlePending();
  }

  /** the user's figure, when there is one in the office (present or not) */
  get me(): Actor | undefined {
    return this.actors.get(ME_ID);
  }

  private markMoved(ids: readonly AgentId[]): void {
    for (const id of ids) {
      const a = this.actors.get(id);
      if (a) a.dirty = true;
    }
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
      // (v0.3.0) the state first: a beat not written for the new state is cut (on the next step,
      // so a beat that continues it — the ✓ after the wait — can take over in the same update)
      if (a.script && !fits(a.script.def, level)) a.script.cut = true;
      if (!calmLevel(level)) {
        // life is for idle people only: anything else ends a walk, a gesture or a glance at once
        // (someone waiting for you does not stand sideways without the raised hand)
        a.wanderUntil = 0;
        a.gesture = 'none';
        a.micro = 'none';
        a.microUntil = 0;
      } else if (!calmLevel(prevLevel)) {
        // (WP10) idle time counts from the end of the turn; delivered → calm and done → idle keep it
        a.calmSince = levelStart(this.time, nowMs, calmStartWall(snap, levelSinceMs));
      }
      // (WP11b) a dismissed intern works or waits again: back to its chair
      if (a.dismissed && collaborating(level) && !a.removed) this.recall(a);
    }
    if (snap.status !== 'offline') a.lastLive = snap.status;
    this.syncDelivery(a, snap, false);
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
      if (!a.leaving && !this.unbind(a)) this.startLeaving(a);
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
    // (v0.3.0) a beat ends with the person leaving
    a.script = null;
    a.carry = null;
    a.visitWait = false;
    this.releaseVisit(a.id);
    // release desk + reservations so newcomers can use them
    this.seating.release(a.id);
    // (WP11b) gone mid hand-in: the report is on the table all the same
    if (a.handInUntil > 0) this.fileReport(a.id, a);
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
    this.refreshTraits(a);
    if (a.presence === 'unbound' && !a.leaving) return this.residentTarget(a);
    if (a.presence === 'me') {
      a.beh = a.hidden ? ME_AWAY : ME_LOOK;
      return this.seating.homeOf(a.id) ?? this.meSeat;
    }
    this.refreshBeh(a);
    if (a.leaving) {
      // (WP11b) an intern hands its report over only after a real turn end (not an error, not a cut-off run)
      if (!a.reported && !a.dismissed && snap.kind === 'subagent' && !this.widget && turnEnded(a.lastLive)) {
        const r = this.reportSpot(a);
        if (r) return r;
        a.reported = true;
      }
      return this.doorSpot;
    }
    if (a.dismissed) {
      this.seating.releaseTemp(a.id);
      return this.doorSpot;
    }
    if (this.widget) return this.widgetTarget(a);
    // (WP11b) the meeting: the lead at the whiteboard, the interns at the table
    const m = this.meeting;
    if (m) {
      if (a.id === m.lead && this.leadSpot) {
        this.seating.releaseTemp(a.id);
        return this.leadSpot;
      }
      const row = m.rows.find((r) => r.id === a.id);
      if (row) {
        // a chair for whoever works or waits; an unconfirmed or stuck intern stays where it is
        const cur = this.seating.tempOf(a.id);
        if (cur?.kind === 'meeting') return cur;
        if (wantsChair(row)) {
          const seat = this.seating.reserveTemp(a.id, ['meeting'], (free) => free[0]);
          if (seat) return seat;
        }
      }
    }
    const home = this.seating.homeOf(a.id) ?? this.seat(a);
    switch (a.beh.zone) {
      case 'lounge': {
        if (this.focus) {
          // focus mode: no strolling to the lounge
          this.seating.releaseTemp(a.id);
          a.loungeUntil = 0;
          return home;
        }
        const cur = this.seating.tempOf(a.id);
        if (cur && a.loungeUntil > 0 && this.time > a.loungeUntil && a.atSpot && a.spot === cur) {
          // move on to another spot from time to time (still by preference)
          this.seating.releaseTemp(a.id);
          const next = this.reserveBreak(a, BREAK_KINDS, cur.id) ?? this.reserveBreak(a, BREAK_KINDS);
          a.loungeUntil = this.time + 45_000 + a.rnd() * 45_000;
          return next ?? home;
        }
        const t = this.reserveBreak(a, BREAK_KINDS);
        if (t && a.loungeUntil === 0) a.loungeUntil = this.time + 45_000 + a.rnd() * 45_000;
        return t ?? home;
      }
      case 'sofa': {
        // a long break, napping: a free sofa seat (else at the desk)
        const t = this.reserveBreak(a, ['sofa']);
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

  /** how the person looks in their state (director.ts): pose, icons, screen, lamp */
  private refreshBeh(a: Actor): void {
    const snap = a.snap;
    const status: AgentStatus = a.leaving ? 'offline' : snap.status;
    a.beh = behaviourFor({
      status,
      activity: snap.activity,
      kind: snap.kind,
      statusAge: this.calmAge(a),
      certain: snap.waiting?.certain,
      level: a.leaving ? 'offline' : a.level,
      ritual: a.ritual === 'none' ? undefined : a.ritual,
      habit: a.traits.restHabit
    });
  }

  /**
   * (v0.3.0) A person without a session: a break spot by their preference (the rest area, the
   * study — the existing break places and looks), kept once taken (no strolling on: the room stays
   * still); none free, or focus mode: their own desk. Monitor and lamp off.
   */
  private residentTarget(a: Actor): SpotDef | null {
    a.beh = UNBOUND_LOOK;
    a.loungeUntil = 0;
    const home = this.seating.homeOf(a.id) ?? this.seat(a);
    if (this.focus) {
      this.seating.releaseTemp(a.id);
      return home;
    }
    return this.reserveBreak(a, BREAK_KINDS) ?? home;
  }

  /**
   * (WP12) A break spot by preference (~60% the person's favourite kind of place, sim/life.ts).
   * The chat corner only when somebody is already there to chat with.
   */
  private pickBreak(a: Actor, free: SpotDef[]): SpotDef | undefined {
    const pool = free.filter((s) => s.prop !== 'chat' || this.chatPartner(s, a.id) !== null);
    return pickBreakSpot(pool, preferredSpots(this.world.breakSpots, a.traits.breakSpot), a.rnd);
  }

  /**
   * (WP12) Reserve a break spot by preference (`pickBreak`); null when no spot suits — the chat
   * corner with nobody to chat with is no fallback (the person stays at the desk).
   */
  private reserveBreak(a: Actor, kinds: readonly SpotDef['kind'][], skip?: string): SpotDef | null {
    const cur = this.seating.tempOf(a.id);
    if (cur && kinds.includes(cur.kind) && cur.id !== skip) return cur;
    this.seating.releaseTemp(a.id);
    const free: SpotDef[] = [];
    for (const k of kinds) for (const s of this.seating.spots(k)) if (s.id !== skip && this.seating.isFree(s.id)) free.push(s);
    const pick = this.pickBreak(a, free);
    return pick ? this.seating.reserveTemp(a.id, kinds, () => pick) : null;
  }

  /** someone else standing in the chat corner (null: nobody) */
  private chatPartner(s: SpotDef, self: AgentId): AgentId | null {
    for (const c of this.chatSpots) {
      if (c.id === s.id) continue;
      const who = this.seating.occupantOf(c.id);
      if (who && who !== self) return who;
    }
    return null;
  }

  /** (WP12) traits from the person (staff directory), else from the seed — same function */
  private refreshTraits(a: Actor): void {
    const st = this.seating.staffOf(a.id);
    const key = st ? `s:${st.id}` : `a:${a.snap.avatarSeed}`;
    if (key === a.traitsKey) return;
    a.traitsKey = key;
    a.traits = st?.traits ?? traitsOf(a.snap.avatarSeed);
  }

  /**
   * Seconds of idle time for the director's lounge rule: since the turn ended for an idle or
   * delivered person (`calmSince`), else since the status began.
   */
  private calmAge(a: Actor): number {
    // (WP10) from the end of the turn: neither the done → idle hold nor confirming a delivery restarts it
    if (calmLevel(a.level)) return Math.max(0, this.time - a.calmSince) / 1000;
    return (a.statusAgeAtSeen + (this.time - a.statusSeenAt)) / 1000;
  }

  /** (WP8) widget: the seat from the priority plan, a break walk, or the elevator when folded */
  private widgetTarget(a: Actor): SpotDef | null {
    if (a.folding) {
      this.seating.releaseTemp(a.id);
      return this.doorSpot;
    }
    const home = this.seating.homeOf(a.id) ?? null;
    if (a.wanderUntil > this.time && home?.kind === 'desk' && calmLevel(a.level) && a.ritual === 'none' && !this.focus) {
      // (WP10) a delivered person may go too: the deliverable stays on the kept desk
      const t = this.reserveBreak(a, BREAK_KINDS);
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
    if (a.handInUntil > 0) {
      // (WP11b) the report goes on the table, then the intern leaves
      if (this.time < a.handInUntil) return;
      this.fileReport(a.id, a);
      a.dirty = true;
    }
    // (v0.3.0) a beat holds the person until it ends or is cut (the ritual waits for it); the
    // state's look (icons, screen) still follows the state
    if (a.script) {
      if (a.dirty && a.presence !== 'me') {
        a.dirty = false;
        this.refreshTraits(a);
        this.refreshBeh(a);
      }
      this.stepScript(a);
      if (a.script) return;
    }
    if (a.ritual !== 'none') this.stepRitual(a);
    if (a.wanderUntil > 0 && this.time >= a.wanderUntil) {
      a.wanderUntil = 0;
      a.dirty = true;
    }
    const st = a.snap.status;
    if (!a.leaving && (st === 'idle' || st === 'done') && a.presence !== 'unbound' && a.presence !== 'me') {
      const lounge = this.calmAge(a) >= IDLE_TO_LOUNGE_S;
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
    a.speed = (a.beh.hurry && !a.leaving && a.phase !== 'arriving' ? HURRY_SPEED : WALK_SPEED) * WALK_SPEED_MUL[a.traits.walk];
    a.spot = target;
    a.atSpot = false;
    a.seat = 'stand';
    a.gesture = 'none';
    a.micro = 'none';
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
    if (s.id === this.world.doorSpot && (a.leaving || a.folding || a.dismissed || a.beh.zone === 'exit')) {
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
    a.gesture = 'none';
  }

  private animate(a: Actor): void {
    if (this.widget) this.widgetLife(a);
    // micro behaviours (seeded); the widget runs its own budget (widgetLife), focus mode none
    else if (this.focus || a.presence === 'unbound' || a.presence === 'me' || a.script) {
      // (v0.3.0) a person without a session and the user hold their pose (no new behaviour, no
      // frames); a beat poses the person itself
      a.micro = 'none';
      a.gesture = 'none';
    } else if (a.atSpot && this.time >= a.nextMicroAt && a.ritual === 'none') {
      const r = a.rnd();
      const standing = a.seat === 'stand';
      const calm = calmLevel(a.level);
      a.micro = 'none';
      if (calm && this.onBreak(a) && (a.beh.pose === 'book' || a.beh.pose === 'phone' || a.beh.pose === 'sleep')) {
        // (WP12) a long break held by the habit (a book, the phone, a nap): no looking round,
        // which would turn the person away from what they are holding
      } else if (calm && this.onBreak(a)) {
        // (WP12) at a break spot: the person's own habit about half the time, else a sip / a look
        // (reduced motion: no stretching, no book or phone brought up)
        const g = this.reduced ? 'none' : nextGesture(a.traits.restHabit, r);
        if (g !== 'none') {
          const [min, spread] = GESTURE_MS[g];
          a.gesture = g;
          a.gestureUntil = this.time + min + a.rnd() * spread;
        } else a.micro = a.rnd() < 0.5 ? 'sip' : 'look';
      } else if (calm && deskRest(a.beh.pose) === 'idle') {
        // idle at the desk: look around, sip, now and then a seated stretch
        a.micro = r < 0.4 ? 'look' : r < 0.75 ? 'sip' : 'none';
        if (r >= 0.88 && !this.reduced) {
          a.gesture = 'stretch';
          a.gestureUntil = this.time + GESTURE_MS.stretch[0];
        }
      } else if (a.beh.pose === 'think' || a.beh.pose === 'read') {
        a.micro = r < 0.5 ? 'look' : 'none';
      }
      if (a.micro === 'look') a.lookFacing = standing ? (a.rnd() < 0.5 ? 'left' : 'right') : a.rnd() < 0.5 ? 'left' : 'right';
      a.microUntil = this.time + 900 + a.rnd() * 1300;
      a.nextMicroAt = Math.max(a.microUntil, a.gesture !== 'none' ? a.gestureUntil : 0) + 3000 + a.rnd() * 7000;
    }
    if (a.micro !== 'none' && this.time >= a.microUntil) a.micro = 'none';
    if (a.gesture !== 'none' && (this.time >= a.gestureUntil || !calmLevel(a.level) || !a.atSpot)) a.gesture = 'none';
    if (a.bubble && this.time >= a.bubbleUntil) a.bubble = null;
    const pose = this.poseOf(a);
    // one-shot gestures play from their first frame (arms up first, then the happy hold)
    if (pose !== a.pose && (pose === 'stretch' || pose === 'putDown')) a.t = 0;
    a.pose = pose;
    // (WP12) a habit is shown to the room: standing at a break spot, the person turns round for it
    if (a.atSpot && a.spot && a.seat === 'stand' && a.spot.kind === 'idle') {
      const show = a.pose === 'book' || a.pose === 'phone' || a.pose === 'stretch' || a.pose === 'holdFile' || a.pose === 'tablet' || a.pose === 'think' || a.pose === 'phoneCall';
      a.facing = show ? 'down' : a.spot.facing;
    }
  }

  /** at a break spot (lounge / sofa / an idle spot of the island) */
  private onBreak(a: Actor): boolean {
    const k = a.spot?.kind;
    return a.atSpot && (k === 'idle' || k === 'sofa');
  }

  /**
   * (WP8) widget life budget (WIDGET.md §3): an idle agent at its desk does one idle gesture (sip,
   * stretch, look around) or a break walk at most every 40–90 s, and only one agent on the whole
   * island does so at a time. Nothing in focus mode. (WP10) A delivered person too — after the
   * stretch and the put-down; the deliverable stays on the desk.
   */
  private widgetLife(a: Actor): void {
    if ((a.micro !== 'none' || a.gesture !== 'none') && (this.focus || !calmLevel(a.level))) {
      a.micro = 'none';
      a.gesture = 'none';
    }
    if (a.gesture !== 'none' && this.time >= a.gestureUntil) a.gesture = 'none';
    if (this.focus || this.time < a.nextLifeAt || this.time < this.lifeBusyUntil || a.ritual !== 'none') return;
    const home = this.seating.homeOf(a.id);
    const rest = deskRest(a.beh.pose);
    if (!a.atSpot || !calmLevel(a.level) || (rest !== 'idle' && rest !== 'drink') || !home || home.kind !== 'desk' || a.spot !== home) return;
    const r = a.rnd();
    if (r < 0.35 && (this.seating.isFree('idle:coffee') || this.world.breakSpots.sofa.some((id) => this.seating.isFree(id)))) {
      a.wanderUntil = this.time + 7000 + a.rnd() * 4000;
      this.lifeBusyUntil = a.wanderUntil + 6000;
      a.dirty = true;
    } else {
      a.micro = 'none';
      if (r < 0.6) a.micro = 'sip';
      else if (r < 0.82 && !this.reduced) {
        a.gesture = 'stretch';
        a.gestureUntil = this.time + GESTURE_MS.stretch[0];
      } else {
        a.micro = 'look';
        a.lookFacing = a.rnd() < 0.5 ? 'left' : 'right';
      }
      a.microUntil = this.time + 1500 + a.rnd() * 1000;
      this.lifeBusyUntil = Math.max(a.microUntil, a.gesture !== 'none' ? a.gestureUntil : 0);
    }
    a.nextLifeAt = this.time + LIFE_MIN_MS + a.rnd() * LIFE_SPREAD_MS;
  }

  /** (WP12) the walk of the person's style (plain in focus mode / reduced motion) */
  private walkPose(a: Actor): Pose {
    return this.reduced || this.focus ? 'walk' : WALK_POSE[a.traits.walk];
  }

  private poseOf(a: Actor): Pose {
    if (a.phase === 'reporting') return 'handOver';
    const rs = a.script;
    if (rs && !rs.cut) {
      // (v0.3.0) a beat: its hold pose (a question's notebook is held like a tablet), else walking
      const st = rs.def.steps[rs.i];
      if (st && 'hold' in st) return st.pose === 'holdFile' && rs.notebook ? 'tablet' : st.pose;
      if (!a.atSpot) return this.walkPose(a);
      return 'idle';
    }
    if (!a.atSpot) return this.walkPose(a);
    if (a.handInUntil > this.time) return 'putDown';
    const b = a.beh;
    const spot = a.spot;
    const m = this.meeting;
    if (m && a.id === m.lead && spot === this.leadSpot) {
      // (WP11b) the lead at the whiteboard: a hand up / trouble / stillness as they really are;
      // working: explaining, then reading the reports once they are all in
      switch (b.pose) {
        case 'raiseHand':
        case 'raiseHalf':
        case 'error':
        case 'still':
          return b.pose;
        default:
          // explaining while anyone still works; once nobody does, reading what came back
          return stillAtWork(m.rows) ? 'chat' : 'read';
      }
    }
    // (WP10) pushed off the desks (the island's lounge tier): the deliverable stays in the hands
    if (a.level === 'delivered' && a.placed && spot && spot === this.seating.homeOf(a.id) && !deskLike(spot)) return 'holdFile';
    if (calmLevel(a.level) && this.onBreak(a) && spot) {
      // (WP12) a break: the long break's habit, a gesture, or what the place invites
      if (b.pose === 'sleep') return 'sleep';
      if (a.gesture !== 'none') return a.gesture;
      if (b.pose === 'book' || b.pose === 'phone') return b.pose;
      if (spot.kind === 'sofa') return 'idle';
      const prop = spot.prop;
      if (prop === 'coffee' || prop === 'water') return 'drink';
      if (prop === 'chat') return this.chatPartner(spot, a.id) ? 'chat' : 'look';
      if (prop === 'books' || prop === 'window') return 'look';
      return this.widget ? 'drink' : 'phone';
    }
    if (a.seat === 'stand') {
      switch (b.pose) {
        case 'raiseHand':
        case 'raiseHalf':
        case 'celebrate':
        case 'error':
        case 'putDown':
        case 'still':
          return b.pose;
        case 'stretch':
          // the ritual's stretch; a habit's stretch is for breaks
          return a.ritual === 'stretch' || a.gesture === 'stretch' ? 'stretch' : 'idle';
        case 'type':
        case 'typeFast':
        case 'read':
        case 'think':
        case 'phoneCall':
          // (WP12) at a standing desk: the work itself; elsewhere standing (the island's coffee spot):
          // on a tablet, thinking or on a call — never a break's book or phone
          if (spot?.id.startsWith('extra:')) return b.pose;
          return b.pose === 'think' || b.pose === 'phoneCall' ? b.pose : 'tablet';
        default:
          // idle standing (a habit's book or phone only at a break spot, handled above)
          return a.gesture === 'stretch' ? 'stretch' : 'idle';
      }
    }
    if (a.seat === 'sofa') return b.pose === 'sleep' ? 'sleep' : b.pose === 'still' ? 'still' : 'idle';
    if (a.gesture === 'stretch' && b.pose === 'idle') return 'stretch';
    // (WP12) at the desk a resting person sits idle: the habit (book, phone, stretch) is for breaks
    return a.ritual === 'stretch' ? b.pose : deskRest(b.pose);
  }

  // ---------------------------------------------------------------- (v0.3.0) beats

  /**
   * Act out a moment of the collaboration record (sim/scripts.ts). Returns whether its beat
   * started: never for a moment that is not live, a guess, a state the beat was not written for,
   * the widget, or a beat to the user's desk when the user has no figure in the office. A beat
   * that continues one at the user's desk (✓, not run, gone) replaces it on the spot.
   */
  play(m: BeatMoment): boolean {
    if (this.widget) return false;
    this.pendingSettle.delete(m.agentId);
    const entry = { kind: m.kind, agentId: m.agentId, live: m.live, played: false, settled: false };
    this.logging = entry;
    const ok = this.startBeat(m, !m.live);
    this.logging = null;
    entry.played = m.live && ok;
    entry.settled = !m.live && ok;
    this.beatLog.push(entry);
    if (this.beatLog.length > BEAT_LOG_MAX) this.beatLog.splice(0, this.beatLog.length - BEAT_LOG_MAX);
    return m.live && ok;
  }

  /**
   * (v0.3.0) The beats asked for, oldest first (bounded; the engine's debug state): whether each
   * was acted out (`played`) or only its end state drawn (`settled`).
   */
  readonly beatLog: BeatLogEntry[] = [];

  /** (v0.3.0) end states waiting for the user's figure (a request still open: it is brought to their desk) */
  private readonly pendingSettle = new Map<AgentId, { m: BeatMoment; log: BeatLogEntry | null }>();
  /** the log entry of the beat being started (a pending end state marks it settled later) */
  private logging: BeatLogEntry | null = null;

  /**
   * Start a moment's beat — or, `instant`, only draw its end state: walks are not walked (the
   * person is at the destination at once) and timed holds take no time, so nothing is acted out
   * (a moment that is not live: history, a reload, after a gap). A request still open that cannot
   * be brought to the user's desk because their figure is not there yet waits for it.
   */
  private startBeat(m: BeatMoment, instant: boolean): boolean {
    const def = SCRIPTS[m.kind];
    const col = this.actors.get(m.agentId);
    if (!col || col.leaving || col.presence !== 'bound') return false;
    const me = this.me;
    const meThere = !!me && !me.hidden && !me.leaving && !!this.meSeat;
    const actor = def.actor === 'me' ? me : col;
    if (!actor) return false;
    const level = def.actor === 'me' ? 'calm' : col.level;
    const atMeSide = col.atSpot && isVisitSpot(col.spot) && !!col.script;
    if (!mayStart(def, { live: instant || m.live, level, meThere, atMeSide })) {
      const lasting = def.steps.some((st) => 'hold' in st && st.hold === 'state');
      if (instant && lasting && !meThere && mayStart(def, { live: true, level, meThere: true, atMeSide })) this.pendingSettle.set(col.id, { m, log: this.logging });
      return false;
    }
    // already showing it (the same request drawn again): nothing to do
    if (instant && col.script?.def === def && !col.script.cut) return true;
    // the notebook of a question carries over to what follows it
    const notebook = def.bringsAsked ? m.reason === 'question' : (col.script?.notebook ?? false);
    this.startScript(actor, def, col.id, notebook, instant, m.at);
    return true;
  }

  /** the user's figure is there now: the requests still open are brought to their desk */
  private settlePending(): void {
    if (this.pendingSettle.size === 0) return;
    const list = [...this.pendingSettle.values()];
    this.pendingSettle.clear();
    for (const { m, log } of list) if (this.startBeat(m, true) && log) log.settled = true;
  }

  private startScript(a: Actor, def: ScriptDef, colleague: AgentId, notebook: boolean, instant = false, at?: number): void {
    // a beat that ends at the user's desk keeps its visiting spot for the one that continues it
    const keep = a.script && isVisitSpot(a.spot) ? a.spot!.id : null;
    if (!keep) this.releaseVisit(a.id);
    a.script = { def, i: 0, until: 0, target: null, colleague, notebook, cut: false, instant, ...(at !== undefined ? { at } : {}) };
    a.gesture = 'none';
    a.micro = 'none';
    a.wanderUntil = 0;
    a.visitWait = false;
    a.bubble = null;
    this.seating.releaseTemp(a.id);
    this.stepScript(a);
  }

  /** play the beat's steps as far as they go right now */
  private stepScript(a: Actor): void {
    const rs = a.script;
    if (!rs) return;
    if (rs.cut) {
      this.cutScript(a);
      return;
    }
    for (let guard = 0; guard < 8; guard++) {
      const st: Step | undefined = rs.def.steps[rs.i];
      if (!st) {
        this.endScript(a);
        return;
      }
      if ('drop' in st) {
        // a copy of the result stays on the user's desk
        const at = a.snap.delivery?.at ?? 0;
        if (at && (rs.at === undefined || rs.at === at)) {
          this.meDesk = { agentId: a.id, at };
          this.events.push({ type: 'placed', id: a.id });
        }
        rs.i++;
        continue;
      }
      if ('hold' in st) {
        a.carry = carryOf(rs, st.carry);
        if (rs.until === 0) rs.until = st.hold === 'state' ? Infinity : rs.instant ? this.time : this.time + st.hold;
        a.visitWait = st.hold === 'state' && a.atSpot;
        if (this.time < rs.until) return;
        rs.i++;
        rs.until = 0;
        a.visitWait = false;
        continue;
      }
      a.carry = carryOf(rs, st.carry);
      // (v0.3.0) an end state only moves someone who must end up there (a request held at my
      // desk) or who stands at a visiting place now: no jump to a place they would only pass
      if (rs.instant && !rs.target && !isVisitSpot(a.spot) && !rs.def.steps.slice(rs.i + 1).some((x) => 'hold' in x && x.hold === 'state')) {
        rs.i++;
        continue;
      }
      if (!rs.target) {
        const t = this.placeOf(a, st.walk, rs);
        if (!t) {
          // nowhere to stand: the state applies
          this.cutScript(a);
          return;
        }
        rs.target = t;
        if (!(a.atSpot && a.spot?.id === t.id)) {
          if (this.reduced || rs.instant) this.teleport(a, t);
          else this.walkTo(a, t);
        }
      }
      if (a.atSpot && a.spot?.id === rs.target.id) {
        if (!isVisitSpot(rs.target)) this.releaseVisit(a.id);
        rs.target = null;
        rs.i++;
        continue;
      }
      return;
    }
  }

  /** the beat is over: normal life again */
  private endScript(a: Actor): void {
    a.script = null;
    a.carry = null;
    a.visitWait = false;
    if (!isVisitSpot(a.spot)) this.releaseVisit(a.id);
    a.dirty = true;
  }

  /** the state changed under the beat: the person is shown in the state's place and pose at once */
  private cutScript(a: Actor): void {
    a.script = null;
    a.carry = null;
    a.visitWait = false;
    this.releaseVisit(a.id);
    if (a.hidden || a.leaving) {
      a.dirty = true;
      return;
    }
    this.placeAtTarget(a);
  }

  /** appear at a spot (reduced motion: no walking) */
  private teleport(a: Actor, t: SpotDef): void {
    a.path.length = 0;
    a.pathI = 0;
    a.x = t.x;
    a.y = t.y;
    a.facing = t.facing;
    a.spot = t;
    a.atSpot = true;
    a.phase = 'at';
    a.seat = t.seat;
    a.alpha = 1;
    this.onArrived(a);
  }

  /** where a beat's walk goes */
  private placeOf(a: Actor, p: Place, rs: RunningScript): SpotDef | null {
    if (p === 'home') return this.seating.homeOf(a.id) ?? null;
    if (p === 'meSide') {
      const seat = this.meSeat;
      return seat ? this.visitSpot(a, seat, 'me') : null;
    }
    const home = this.seating.homeOf(rs.colleague);
    return home ? this.visitSpot(a, home, rs.colleague) : null;
  }

  /**
   * A place to stand beside a desk, facing it: the tiles beside the chair (left / right first),
   * then below and above; one visitor per tile. Kept by the visitor until the beat leaves it.
   */
  private visitSpot(a: Actor, desk: SpotDef, key: string): SpotDef | null {
    for (const [id, who] of this.visits) if (who === a.id && id.startsWith(`visit:${key}:`)) return this.visitDefs.get(id) ?? null;
    // (v0.3.0) at the user's desk: the places the floor plan sets aside for it (world.visitSpots)
    if (key === 'me' && this.world.visitSpots?.length) {
      for (const v of this.world.visitSpots) {
        const tx = Math.floor(v.x / TILE);
        const ty = Math.floor(v.y / TILE);
        if (!isWalkable(this.grid, tx, ty)) continue;
        const def = this.visitDef(key, tx, ty, v.x, v.y, desk);
        const who = this.visits.get(def.id);
        if (who && who !== a.id) continue;
        this.visits.set(def.id, a.id);
        return def;
      }
    }
    const cand: [number, number][] = [
      [desk.tx + 1, desk.ty],
      [desk.tx - 1, desk.ty],
      [desk.tx, desk.ty + 1],
      [desk.tx, desk.ty - 1],
      [desk.tx + 1, desk.ty + 1],
      [desk.tx - 1, desk.ty + 1]
    ];
    const held = new Set<number>();
    for (const o of this.list) if (o.id !== a.id && o.spot && (o.atSpot || o.spot.id.startsWith('visit:'))) held.add(o.spot.ty * this.world.cols + o.spot.tx);
    // never on anybody's chair, sofa or stool (in use or not)
    for (const sp of this.world.spots) held.add(sp.ty * this.world.cols + sp.tx);
    for (let k = 0; k < cand.length; k++) {
      const [tx, ty] = cand[k]!;
      if (!isWalkable(this.grid, tx, ty) || held.has(ty * this.world.cols + tx)) continue;
      const id = `visit:${key}:${tx},${ty}`;
      const who = this.visits.get(id);
      if (who && who !== a.id) continue;
      const def = this.visitDef(key, tx, ty, tx * TILE + 8, ty * TILE + 10, desk);
      this.visits.set(id, a.id);
      return def;
    }
    return null;
  }

  private readonly visitDefs = new Map<string, SpotDef>();

  /** a standing place at world px (x, y), facing `desk` (one per tile, made once) */
  private visitDef(key: string, tx: number, ty: number, x: number, y: number, desk: SpotDef): SpotDef {
    const id = `visit:${key}:${tx},${ty}`;
    let def = this.visitDefs.get(id);
    if (!def) {
      const facing: Facing = Math.abs(desk.x - x) >= Math.abs(desk.y - y) ? (desk.x < x ? 'left' : 'right') : desk.y < y ? 'up' : 'down';
      def = { id, kind: 'stand', tx, ty, x, y, facing, seat: 'stand' };
      this.visitDefs.set(id, def);
    }
    return def;
  }

  private releaseVisit(id: AgentId): void {
    for (const [k, who] of this.visits) if (who === id) this.visits.delete(k);
  }

  // ---------------------------------------------------------------- (WP10) the deliverable

  /**
   * A new deliverable starts the ritual (stretch + put-down at the desk); one that is there when
   * the person is first seen, in focus mode, with reduced motion or out of sight is placed at once.
   */
  private syncDelivery(a: Actor, snap: AgentSnapshot, first: boolean): void {
    const d = snap.kind === 'subagent' ? undefined : snap.delivery;
    const at = d ? d.at || 1 : 0;
    if (at === a.deliveryAt) return;
    a.deliveryAt = at;
    if (!d) {
      a.ritual = 'none';
      a.placed = false;
      return;
    }
    a.placed = false;
    if (first || this.focus || this.reduced || a.hidden) {
      this.place(a);
      return;
    }
    a.ritual = 'pending';
    a.ritualSince = this.time;
    a.ritualUntil = 0;
    a.gesture = 'none';
    a.micro = 'none';
    a.dirty = true;
  }

  private stepRitual(a: Actor): void {
    if (a.level !== 'delivered' || a.leaving || this.focus || this.reduced || a.hidden) {
      // a new turn, the user needed, leaving, out of sight: no ritual (a deliverable lies there)
      if (a.deliveryAt) this.place(a);
      else a.ritual = 'none';
      return;
    }
    if (a.ritual === 'pending') {
      const home = this.seating.homeOf(a.id);
      // away from any desk (the island's lounge tier): nothing to put down, the deliverable is held
      if (!home || !deskLike(home) || this.time - a.ritualSince > RITUAL_TIMEOUT_MS) {
        this.place(a);
        return;
      }
      if (!a.atSpot || a.spot?.id !== home.id) return;
      a.ritual = 'stretch';
      a.ritualUntil = this.time + STRETCH_MS;
      a.dirty = true;
      return;
    }
    const home = this.seating.homeOf(a.id);
    if (!home || !a.atSpot || a.spot?.id !== home.id) {
      // the desk changed mid-ritual: it is played again at the new desk
      a.ritual = 'pending';
      a.ritualSince = this.time;
      a.ritualUntil = 0;
      a.dirty = true;
      return;
    }
    if (this.time < a.ritualUntil) return;
    if (a.ritual === 'stretch') {
      a.ritual = 'putDown';
      a.ritualUntil = this.time + PUTDOWN_MS;
      a.dirty = true;
      return;
    }
    this.place(a);
  }

  /** the deliverable is on the desk now */
  private place(a: Actor): void {
    a.ritual = 'none';
    a.ritualUntil = 0;
    a.dirty = true;
    if (a.placed || !a.deliveryAt) return;
    a.placed = true;
    this.events.push({ type: 'placed', id: a.id });
  }

  // ---------------------------------------------------------------- (WP11b) the meeting

  /** collaboration timers, joiners, the participants' states, the end of the meeting */
  private feedMeeting(list: readonly AgentSnapshot[]): void {
    if (!this.leadSpot) return;
    this.watch.observe(collaboratingTeams(list), this.time);
    const m = this.meeting;
    if (!m) return;
    const byId = new Map<AgentId, AgentSnapshot>();
    for (const s of list) byId.set(s.id, s);
    const lead = byId.get(m.lead);
    const la = this.actors.get(m.lead);
    if (!leadBusy(lead) || !la || la.leaving || la.removed) {
      // the lead's turn ended (or the lead left): the meeting is over
      this.endMeeting();
      return;
    }
    let changed = false;
    if (lead!.title && lead!.title !== m.title) {
      m.title = lead!.title;
      changed = true;
    }
    // every intern of the lead takes part, chairs or not (joins are not capped)
    for (const s of list) {
      if (s.kind !== 'subagent' || s.parentId !== m.lead || s.status === 'offline') continue;
      if (!this.actors.has(s.id) || m.rows.some((r) => r.id === s.id)) continue;
      // finished before the meeting began: part of it only once it works on something again
      if (m.skip.has(s.id)) {
        if (!collaborating(attentionOf(s))) continue;
        m.skip.delete(s.id);
      }
      m.rows.push({ id: s.id, name: s.displayName, desc: s.title ?? '', state: rowState(s, 'working'), chair: false });
      this.actors.get(s.id)!.dirty = true;
      changed = true;
    }
    for (const r of m.rows) {
      const s = byId.get(r.id);
      if (s) {
        if (s.displayName !== r.name) (r.name = s.displayName), (changed = true);
        if (s.title && s.title !== r.desc) (r.desc = s.title), (changed = true);
      }
      const st = rowState(s, r.state);
      if (st !== r.state) {
        r.state = st;
        changed = true;
      }
      // a real turn end: the report goes on the table, then out (an error or a cut-off run just leaves)
      const a = this.actors.get(r.id);
      if (st === 'returned') {
        if (a && !a.dismissed && !a.leaving) this.dismiss(a);
        // every intern that handed in has its sheet on the table once the put-down is over
        // (one that left before it was dismissed: stacked at the lead's end)
        else if (!(a && a.handInUntil > 0)) this.fileReport(r.id, a);
      } else if (this.takeReport(r.id)) {
        // not handed in (any more): no sheet
        if (a) a.handInUntil = 0;
      }
    }
    if (changed) this.meetingVersion++;
  }

  private startMeeting(leadId: AgentId): void {
    const lead = this.actors.get(leadId);
    if (!lead || lead.leaving || lead.removed || !leadBusy(lead.snap)) return;
    const rows: MeetingRow[] = [];
    const skip = new Set<AgentId>();
    let collab = 0;
    for (const a of this.list) {
      const s = a.snap;
      if (s.kind !== 'subagent' || s.parentId !== leadId || a.leaving || a.removed) continue;
      // finished before the meeting: not part of it
      if (a.dismissed || calmLevel(a.level)) {
        skip.add(a.id);
        continue;
      }
      if (collaborating(a.level)) collab++;
      rows.push({ id: a.id, name: s.displayName, desc: s.title ?? '', state: rowState(s, 'working'), chair: false });
      a.dirty = true;
    }
    if (collab < 2) return;
    this.meeting = { lead: leadId, rows, skip, title: lead.snap.title, startedAt: this.time, reports: [] };
    this.meetingVersion++;
    lead.dirty = true;
    lead.gesture = 'none';
  }

  private endMeeting(): void {
    const m = this.meeting;
    if (!m) return;
    this.meeting = null;
    this.meetingVersion++;
    const lead = this.actors.get(m.lead);
    if (lead) lead.dirty = true;
    for (const r of m.rows) {
      const a = this.actors.get(r.id);
      if (!a) continue;
      a.dirty = true;
      // a put-down still running belongs to this meeting: it is cancelled, never filed on the next
      a.handInUntil = 0;
    }
  }

  /** (WP11b) an intern is done: the report goes on the table (when seated), then out */
  private dismiss(a: Actor): void {
    a.dismissed = true;
    this.dismissedIds.add(a.id);
    a.bubble = null;
    if (a.atSpot && a.spot?.kind === 'meeting' && !this.reduced) a.handInUntil = this.time + HAND_IN_MS;
    else this.fileReport(a.id, a);
    a.dirty = true;
  }

  /**
   * (WP11b) a dismissed intern works or waits again before it is gone: it turns round and goes
   * back to its chair; its report comes off the table
   */
  private recall(a: Actor): void {
    a.dismissed = false;
    this.dismissedIds.delete(a.id);
    a.handInUntil = 0;
    this.takeReport(a.id);
    if (a.phase === 'exiting') {
      a.phase = 'walking';
      a.spot = null;
      a.atSpot = false;
    }
    a.dirty = true;
  }

  /** (WP11b) the intern's report comes off the meeting table (it works on it again); true if there was one */
  private takeReport(id: AgentId): boolean {
    const m = this.meeting;
    const k = m ? m.reports.findIndex((r) => r.intern === id) : -1;
    if (k < 0) return false;
    m!.reports.splice(k, 1);
    this.meetingVersion++;
    return true;
  }

  /**
   * (WP11b) The intern's report goes on the table: at its chair, else at the chair it was walking
   * to, else (no chair) stacked at the lead's end — so the table always shows as many sheets as the
   * board counts handed in. Only for a row of the current meeting that really handed in.
   */
  private fileReport(id: AgentId, a: Actor | undefined): void {
    if (a) a.handInUntil = 0;
    const m = this.meeting;
    if (!m || m.reports.some((r) => r.intern === id)) return;
    const row = m.rows.find((r) => r.id === id);
    if (!row || row.state !== 'returned') return;
    const t = this.seating.tempOf(id);
    const seat = a && a.atSpot && a.spot?.kind === 'meeting' ? a.spot.id : t?.kind === 'meeting' ? t.id : REPORT_STACK;
    m.reports.push({ intern: id, seat });
    this.meetingVersion++;
  }

  /** (WP11b) the whiteboard of the meeting (cached per meeting version and locale), or null */
  meetingBoardView(locale: Locale): MeetingBoardView | null {
    const m = this.meeting;
    if (!m) return null;
    // who has a chair right now (reserved, or on the way to it)
    let chairs = 0;
    for (const r of m.rows) {
      r.chair = this.seating.tempOf(r.id)?.kind === 'meeting';
      if (r.chair) chairs++;
    }
    const key = `${this.meetingVersion}|${locale}|${chairs}`;
    if (key !== this.boardKey || !this.boardCache) {
      this.boardKey = key;
      this.boardCache = meetingBoard(m.title, m.rows, locale);
    }
    return this.boardCache;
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
    let hiddenWaiting = 0;
    let hiddenError = 0;
    let hiddenMaybe = 0;
    for (const c of order) {
      const a = this.actors.get(c.id)!;
      const tier = plan.get(c.id)?.tier ?? null;
      if (tier === null) {
        hidden++;
        if (needsMe(a.level)) hiddenNeed++;
        if (a.level === 'waiting') hiddenWaiting++;
        else if (a.level === 'error') hiddenError++;
        else if (a.level === 'maybeWaiting') hiddenMaybe++;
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
    this.hiddenWaiting = hiddenWaiting;
    this.hiddenError = hiddenError;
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

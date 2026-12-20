/**
 * The pixel office engine: owns the simulation, the scene renderer, the camera, input and the
 * frame loop. Implements the `OfficeEngine` contract from ./api.ts.
 */
import { attentionOf, buildRoster, countAttention, needsMe, type AttentionLevel } from '../../../shared/attention';
import { collabView, workingWithEnds, type CollabState, type CollabView } from '../../../shared/collab';
import { LEGEND_COLOR } from '../../../shared/legend';
import { deliveryKind, type AgentId, type AgentSnapshot, type Locale, type OfficeStats } from '../../../shared/types';
import { deskItemsOf, TEMP_AREA, type StaffDirectory, type StaffInfo } from '../../../shared/staff';
import { activityLabel, statusLabel } from '../../../shared/tools';
import type { EngineEvents, EngineOptions, MeView, OfficeBeat, OfficeEngine, SceneKind } from './api';
import { appearanceFor, overrideKey } from './core/appearance';
import { lightingAt, localHour } from './core/daynight';
import { autoFitK, manualK, maxZoomK, minZoomK, wheelZoomFactor, zoomScale } from './core/fit';
import { ACCENTS } from './core/palette';
import { hashString } from './core/rng';
import type { DeskView, FrameInfo, InfoView } from './render/frame';
import { DELIVERY_BOX } from './render/deskItems';
import { deliveryAnchor, deskRect, infoScreenRect, PLATE, rollingBoardText, roomSignRect, withMeNoteRect } from './render/furniture';
import { infoSegments, layoutInfoCounts, type InfoLayout } from './render/infoLayout';
import { spaceStrings, type SpaceStrings } from './render/spaceText';
import { wallLine, wallLineChangesAt, type WallDelivery } from './render/wallLine';
import {
  drawBadge,
  drawChip,
  drawLabel,
  drawMeetingBoard,
  drawNameTag,
  drawSpeech,
  measureSpeech,
  drawStrip,
  fitText,
  font,
  HUD_STYLE,
  measureHudBubble,
  measureNameTag,
  paintHudBubble,
  textWidth,
  type BubbleBox,
  type HudStyle,
  type TagText
} from './render/overlay';
import { BUBBLE_H } from './render/icons';
import { ActivityTracker, newActivity } from './loop/activity';
import { FrameScheduler, type FrameDemand, type FrameTier, type WakeReason, WAKE_REASONS } from './loop/scheduler';
import { actorBox, markerBob, newVisual, resolveVisual, SceneRenderer, WIDGET_ISLAND, WIDGET_STRIP } from './render/scene';
import { CaptionRotator, foldedChip, pickBubbles, type BubbleCandidate, type CaptionCandidate, type ChipHeat } from './sim/hud';
import { ME_ID, ME_SEED, meLook, residentPresence, staffIdOfResident, type ResidentSpec } from './sim/presence';
import { OfficeSim, type Actor } from './sim/sim';
import { bubbleBudget, clipUnits, engineStrings, lastActivityPhrase, levelLine, levelLineChangesAt } from './text';
import { SoundFx } from './sound';
import { OFFICE_WORLD } from './world/officeMap';
import { TILE } from './world/types';
import { WIDGET_WORLD } from './world/widgetMap';

/** fixed simulation step (ms) */
export const SIM_STEP = 1000 / 30;

/** (v0.3.0) an id the UI knows: an agent's (not a person without a session, not the user) */
function agentIdOf(id: AgentId | null): AgentId | null {
  return id && id !== ME_ID && staffIdOfResident(id) === null ? id : null;
}
const MAX_ZOOM = 8;
const DRAG_THRESHOLD = 4;
/**
 * (v0.3.0) On-demand frames (loop/scheduler.ts, docs/DESIGN.md §5.6). Frame caps: while someone
 * walks — `maxFps` (default 30 office / 15 widget, 20 / 10 in reduced motion); for in-place
 * animation only (typing, screens, the room's decor while someone works, a fading bubble) —
 * the ambient cap below. At rest nothing is painted until something changes or a declared
 * moment arrives (the next blink, a caption rotation, the next minute's daylight, the next step
 * of the slow clock of a long wait or a nap — 4 / 2 fps, render/scene.ts SLOW_STEP_MS).
 */
export const AMBIENT_FPS = { office: 12, widget: 8 } as const;
/** at rest the simulation is still advanced (without painting) at least this often */
export const REST_PROBE_MS = 1000;
/** a wake from rest advances the simulation by at most this much (it stops at the first motion) */
const MAX_CATCHUP_MS = 5000;
/** a wake due within this many ms is taken on the next animation frame instead of a timer */
const RAF_LEAD_MS = 17;
/**
 * (v0.3.0) the wake for a new minute is planned this long after it: more than a frame's slack
 * (FRAME_SLACK_MS), a timer that fires early and an animation frame's timestamp before its callback
 */
const MINUTE_LAG_MS = 50;
/** (v0.3.0) the "和你在做" note on a desk fades this long after working together ends */
const WITH_ME_FADE_MS = 2000;
/**
 * (v0.3.0) a frame that threw is tried again after this pause, doubled on every throw in a row up
 * to FRAME_RETRY_MAX_MS; changes that come in meanwhile do not make it try sooner
 */
export const FRAME_RETRY_MS = 1000;
export const FRAME_RETRY_MAX_MS = 30_000;

type Handler = (...args: never[]) => void;

interface CamAnim {
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  t: number;
  dur: number;
}

/** widget HUD style per attention level (bubbles, pinned caption) */
function hudStyleOf(level: AttentionLevel): HudStyle {
  switch (level) {
    case 'waiting':
      return HUD_STYLE.waiting;
    case 'maybeWaiting':
      return HUD_STYLE.maybeWaiting;
    case 'error':
      return HUD_STYLE.error;
    case 'delivered':
      return HUD_STYLE.delivered;
    case 'unconfirmed':
      return HUD_STYLE.unconfirmed;
    default:
      return HUD_STYLE.working;
  }
}

interface HudRect {
  id: AgentId | null;
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * (WP9) The office name tag of an agent: wording and dot follow the attention level
 * (src/shared/attention.ts) and the shared legend colours, never the raw status alone — a
 * guessed wait says "可能在等你" with the light-amber dot, an unacknowledged delivery gets the
 * delivered blue, an unconfirmed agent says it cannot confirm (grey), a calm one says 空闲 /
 * 休息中 like the list (light purple). Every level but offline has its legend dot.
 */
export function fillNameTag(tag: TagText, s: AgentSnapshot, locale: Locale): TagText {
  const level = attentionOf(s);
  const S = engineStrings(locale);
  const what = s.status === 'working' && s.activity !== 'none' ? activityLabel(s.activity, locale) : statusLabel(s.status, locale);
  const tool = s.status === 'working' && s.currentTool?.summary ? s.currentTool.summary : s.status === 'waiting' && s.waiting?.message ? s.waiting.message : '';
  tag.name = s.displayName;
  tag.status = s.status;
  tag.dot = undefined;
  if (level === 'unconfirmed') {
    // never "正在 X" without evidence: say we cannot confirm, and what was last seen
    tag.detail = `${S.unconfirmed}${S.lastAt(lastActivityPhrase(s, locale))}`;
    tag.dot = LEGEND_COLOR.unconfirmed;
  } else if (level === 'maybeWaiting') {
    // a guessed wait is worded as a guess, with the light-amber dot
    const maybe = S.maybeWaiting.charAt(0).toUpperCase() + S.maybeWaiting.slice(1);
    tag.detail = tool ? `${maybe} · ${tool}` : maybe;
    tag.dot = LEGEND_COLOR.maybeWaiting;
  } else {
    tag.detail = tool ? `${what} · ${tool}` : what;
    if (level === 'delivered') {
      // the same word as the list, the detail and the widget (TRUST.md §2.6), not "空闲"
      tag.detail = S.toReview;
    } else if (level === 'calm') {
      // as the list says it: resting, else idle — a turn that ended without an unseen delivery
      // (seen, interrupted, empty, still being checked) is not "刚完成" in the delivered blue
      tag.detail = s.status === 'resting' ? statusLabel('resting', locale) : S.idle;
    }
    // (WP9) every level but offline takes its legend colour
    if (level !== 'offline') tag.dot = LEGEND_COLOR[level];
  }
  // (v0.3.0) a subagent is a helper (帮手), never an intern
  if (s.kind === 'subagent') tag.detail = `${S.helper} · ${tag.detail}`;
  return tag;
}

/** (v0.3.0) grey: the dot and the tag of a person without a session (docs/OFFICE.md §8.1) */
export const UNBOUND_DOT = '#8a8796';

/** (v0.3.0) the name tag of a person without a session: grey, "没有接上任务", never counted */
export function fillUnboundTag(tag: TagText, name: string, locale: Locale): TagText {
  tag.name = name;
  tag.detail = engineStrings(locale).unbound;
  tag.status = 'idle';
  tag.dot = UNBOUND_DOT;
  tag.muted = true;
  tag.plain = false;
  return tag;
}

interface TagCache {
  snap: AgentSnapshot | null;
  locale: Locale | null;
  tag: TagText;
}

export class Engine implements OfficeEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  readonly scene: SceneKind;
  readonly sim: OfficeSim;
  readonly renderer: SceneRenderer;
  private locale: Locale;
  private reduced: boolean;
  private maxFps: number | undefined;
  private scaleOpt: number | 'auto';
  /** (v0.3.0) EngineOptions.autoMinFill / tagsAlways / pointerInput */
  private readonly autoMinFill: number | undefined;
  private readonly tagsAlways: boolean;
  private readonly pointerInput: boolean;
  private readonly now: () => number;
  private readonly sound: SoundFx;
  private readonly handlers = new Map<keyof EngineEvents, Set<Handler>>();
  private readonly frame: FrameInfo;

  // viewport
  private dpr = 1;
  /** (v0.3.0) resize() has measured the canvas once */
  private sized = false;
  private cw = 1;
  private ch = 1;
  /** device pixels per native pixel: whole device pixels, or fractional (sharp bilinear blit) */
  private K = 1;
  /** sharp bilinear: the visible native region upscaled ×ceil(K) (nearest), reused across frames */
  private up: HTMLCanvasElement | null = null;
  private upCtx: CanvasRenderingContext2D | null = null;
  private upN = 0;
  /** K / dpr: CSS px per native pixel (what getScale() reports) */
  private zoom = 1;
  private camX = 0;
  private camY = 0;
  private camAnim: CamAnim | null = null;
  private followId: AgentId | null = null;

  // interaction
  private selected: AgentId | null = null;
  private hovered: AgentId | null = null;
  private overContent = false;
  private down: { id: number; x: number; y: number; camX: number; camY: number; dragging: boolean } | null = null;
  private lastPointer: { x: number; y: number } | null = null;

  // loop
  private paused = false;
  private docHidden = false;
  private destroyed = false;
  private raf = 0;
  /** (v0.3.0) a planned wake further away than one animation frame */
  private timer: ReturnType<typeof setTimeout> | null = null;
  private wakeAt = Infinity;
  private lastTs = 0;
  private acc = 0;
  /** (v0.3.0) on-demand frames: what to paint when (loop/scheduler.ts) */
  private readonly sched: FrameScheduler;
  private readonly tracker = new ActivityTracker();
  private readonly activity = newActivity();
  private readonly demand: FrameDemand = { motion: false, ambient: false, nextAt: Infinity };
  private readonly sigExtra: unknown[] = [];
  /** the last wake found something moving: advance in plain frame steps (no catch-up) */
  private moving = false;
  /** (v0.3.0) wakes in a row that threw, and the earliest loop time of the next try */
  private failStreak = 0;
  private retryAt = 0;
  /** (v0.3.0) the room's clock (furniture, screens, decor): runs while someone walks or works */
  private roomT = 0;
  private roomLive = false;
  /** sim events drained so far (a placed deliverable, an arrival …): part of the scene signature */
  private eventCount = 0;
  /** (v0.3.0) wall time (epoch ms) at which a drawn time-dependent text ("42 秒") changes */
  private textAt = Infinity;
  private lastSecond = -1;
  private lastMinute = -1;
  private listLen = -1;
  private stats: OfficeStats | null = null;
  private latest: readonly AgentSnapshot[] = [];
  /** (v0.3.0) the collaboration record (setCollab), read through `collabView` only */
  private collab: CollabState | null = null;
  /** (v0.3.0) wall time at which the wall screen's line or a desk's "和你在做" note changes by itself */
  private wallAt = Infinity;

  // scratch (no per-frame allocation)
  private readonly vis = newVisual();
  private readonly box = new Float32Array(4);
  private readonly chip = new Float32Array(4);
  private chipVisible = false;
  private chipKey = '';
  private chipText = '';
  /** (WP9) the chip's colour: the most urgent folded level (null = quiet) */
  private chipHeat: ChipHeat | null = null;
  private ox0 = 0;
  private oy0 = 0;
  private readonly board = (OFFICE_WORLD.furniture.find((fd) => fd.kind === 'whiteboard') ?? null);
  private readonly tags = new Map<AgentId, TagCache>();
  private readonly cleanups: (() => void)[] = [];
  // (WP8) widget HUD
  private focusMode: boolean;
  private readonly caption = new CaptionRotator();
  private captionRoster: unknown = null;
  private captionCands: CaptionCandidate[] = [];
  private captionId: AgentId | null = null;
  private readonly hudBubbles: Actor[] = [];
  private readonly bubbleCands: BubbleCandidate[] = [];
  private readonly boxes: [BubbleBox, BubbleBox] = [
    { text: '', w: 0, h: 0 },
    { text: '', w: 0, h: 0 }
  ];
  /** device-px rects of the HUD pieces drawn last frame (hit testing / pointerOverContent) */
  private readonly hudRects: HudRect[] = [];
  private readonly badge = new Float32Array(4);
  private readonly obstacles: number[] = [];
  /** frame-time samples for perf logging (ms) */
  readonly perf = { frames: 0, total: 0, max: 0 };

  constructor(opts: EngineOptions) {
    this.canvas = opts.canvas;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas context unavailable');
    this.ctx = ctx;
    this.scene = opts.scene;
    this.locale = opts.locale;
    this.reduced = opts.reducedMotion ?? false;
    this.maxFps = opts.maxFps;
    this.scaleOpt = opts.scale ?? (opts.scene === 'widget' ? 2 : 'auto');
    this.autoMinFill = opts.autoMinFill;
    this.tagsAlways = opts.tagsAlways === true && opts.scene === 'office';
    this.pointerInput = opts.pointerInput !== false;
    this.now = opts.now ?? (() => Date.now());
    this.sound = new SoundFx(opts.sound ?? false);
    const world = opts.scene === 'widget' ? WIDGET_WORLD : OFFICE_WORLD;
    this.focusMode = opts.focusMode ?? false;
    this.sim = new OfficeSim(world, { seed: opts.seed ?? 1, scene: opts.scene, focus: this.focusMode, reduced: this.reduced });
    this.renderer = new SceneRenderer(world);
    const hour0 = localHour(this.now());
    this.frame = {
      t: 0,
      now: this.now(),
      hour: hour0,
      light: lightingAt(hour0),
      occ: new Map(),
      homes: new Map(),
      running: 0,
      reduced: this.reduced,
      focus: this.focusMode,
      focusT: 0,
      stats: null,
      board: null,
      doorOpen: 0,
      podNames: world.pods.map(() => null),
      podAccents: world.pods.map(() => 0),
      desks: new Map(),
      areas: world.areas.map(() => null),
      meetingLights: false,
      meetingReports: [],
      info: { waiting: 0, error: 0, maybe: 0, working: 0, line: null },
      spaceVersion: 0
    };
    this.frame.roomT = 0;
    this.camX = this.renderer.layout.W / 2;
    this.camY = this.renderer.layout.H / 2;
    this.sched = new FrameScheduler({ motionFps: this.fpsCap(), ambientFps: this.ambientCap(), probeMs: REST_PROBE_MS });
    this.bindInput();
    this.docHidden = typeof document !== 'undefined' && document.hidden;
    this.sched.setVisible(!this.docHidden);
    // The scheduler already owes 'start'. The first resize paints it, or it waits until visible.
    this.resize();
  }

  // ------------------------------------------------------------------ public API

  setAgents(agents: AgentSnapshot[]): void {
    if (this.destroyed) return;
    this.syncClock();
    this.latest = agents;
    const office = this.scene === 'office';
    if (office) {
      // (WP11) agents bound to a person sit at that person's desk
      const map = this.bindMap;
      map.clear();
      for (const a of agents) if (a.staffId && a.status !== 'offline') map.set(a.id, a.staffId);
      this.markMoved(this.sim.seating.bindAgents(map));
    }
    this.sim.setAgents(agents, this.now());
    if (office) this.markMoved(this.sim.seating.takeMoves());
    if (office) this.syncResidents();
    this.roster = buildRoster(agents);
    this.applyAppearance();
    this.refreshPods();
    this.refreshBoard();
    this.refreshSpace();
    if (this.followId && !this.sim.actors.has(this.followId)) this.followId = null;
    this.invalidate('state');
  }

  /** (WP11/WP12) latest staff directory; the space lane renders areas, plates and desks from it */
  private staff: StaffDirectory | null = null;
  private readonly staffById = new Map<string, StaffInfo>();
  private readonly bindMap = new Map<AgentId, string>();
  private roster: ReturnType<typeof buildRoster> = [];
  /** agent → appearance key applied (seed | kind | wardrobe override) */
  private readonly looks = new Map<AgentId, string>();
  /** (WP11) the meeting room's lights (WP11b switches them for meetings) */
  private meetingLights = false;

  setStaff(dir: StaffDirectory): void {
    if (this.destroyed) return;
    this.syncClock();
    this.staff = dir;
    this.staffById.clear();
    for (const s of dir.staff) this.staffById.set(s.id, s);
    if (this.scene === 'office') {
      this.markMoved(this.sim.seating.setStaff(dir));
      this.markMoved(this.sim.seating.takeMoves());
      this.syncResidents();
    }
    this.applyAppearance();
    this.refreshPods();
    this.refreshSpace();
    this.invalidate('state');
  }

  /** (v0.3.0) the hour the presence rules use (debugSetHour), else the local wall clock */
  private hourOverride: number | null = null;
  private residentsKey = '';

  /**
   * (v0.3.0) The team without a session (docs/OFFICE.md §8.1): everyone of a department with a
   * desk here is in the office, unless it is night (sim/presence.ts). Only when the directory says
   * where people are (`StaffInfo.presence`); without it nobody is drawn without a session (as before).
   */
  private syncResidents(): void {
    if (this.scene !== 'office') return;
    const dir = this.staff;
    const hour = this.hourOverride ?? localHour(this.now());
    const specs: ResidentSpec[] = [];
    let key = '';
    if (dir) {
      const seat = this.sim.seating;
      for (const st of dir.staff) {
        const p = residentPresence(st, !!seat.ownDeskOf(st.id), hour);
        if (!p) continue;
        const d = seat.department(st.departmentId);
        specs.push({
          staffId: st.id,
          name: st.name,
          seed: st.seed,
          departmentId: st.departmentId,
          project: { key: d?.projectKey ?? st.departmentId, cwd: d?.cwd ?? '', name: d?.name ?? '' },
          presence: p
        });
        key += `${st.id}|${st.name}|${st.seed}|${p}|${d?.projectKey ?? ''};`;
      }
    }
    // the list is fed again on every agents update: the residents themselves only change with it
    if (key === this.residentsKey && !this.residentsDirty) return;
    this.residentsKey = key;
    this.residentsDirty = false;
    this.sim.setResidents(specs);
    this.markMoved(this.sim.seating.takeMoves());
    this.applyAppearance();
  }

  private residentsDirty = true;

  /**
   * (v0.3.0) The user's figure (api.ts `setMe`): at the desk the floor plan reserves, a small name
   * tag; away from the computer the chair is empty.
   */
  setMe(me: MeView | null): void {
    if (this.destroyed) return;
    this.syncClock();
    this.meView = me;
    this.sim.setMe(me ? { name: me.name, seed: me.seed ?? ME_SEED, present: me.present } : null);
    const a = this.sim.me;
    if (a && me) {
      // (v0.3.0) do-not-disturb: headphones over the wardrobe's accessory
      const look = meLook(me.appearance, me.dnd === true);
      const key = `${me.seed ?? ME_SEED}|me|${overrideKey(look)}`;
      if (this.looks.get(a.id) !== key) {
        a.app = appearanceFor(me.seed ?? ME_SEED, 'main', look);
        a.dirty = true;
        this.looks.set(a.id, key);
      }
    }
    this.markMoved(this.sim.seating.takeMoves());
    this.refreshSpace();
    this.invalidate('state');
  }

  /** (v0.3.0) what `setMe` was last given (debug state) */
  private meView: MeView | null = null;

  /**
   * (v0.3.0) the collaboration record (api.ts `setCollab`): the wall screen's line and the
   * "和你在做" note on a colleague's desk
   */
  setCollab(state: CollabState | null): void {
    if (this.destroyed || state === this.collab) return;
    this.collab = state;
    this.refreshSpace();
    this.invalidate('state');
  }

  /** (v0.3.0) act out a moment of the collaboration record (api.ts `beat`) */
  beat(moment: OfficeBeat): boolean {
    if (this.destroyed) return false;
    this.syncClock();
    const ok = this.sim.play(moment);
    // a moment not acted out may still have moved someone (its end state) or left a copy on a desk
    if (!moment.live) this.refreshSpace();
    this.invalidate('state');
    return ok;
  }

  /**
   * Not part of the OfficeEngine contract (E2E tests): the local hour the presence rules use
   * (who of the team is off duty at night); null: the wall clock again.
   */
  debugSetHour(hour: number | null): void {
    this.hourOverride = hour;
    this.residentsDirty = true;
    this.syncResidents();
    this.refreshSpace();
    this.invalidate('state');
  }

  /**
   * (WP11, for the people lane WP11b) switch the meeting room's lights: on while a meeting is
   * held there, off (dim room, glass reflections kept) while unused.
   */
  setMeetingLights(on: boolean): void {
    if (on !== this.meetingLights) this.invalidate('state');
    this.meetingLights = on;
    this.frame.meetingLights = on;
  }

  get meetingLightsOn(): boolean {
    return this.meetingLights;
  }

  setStats(stats: OfficeStats): void {
    this.stats = stats;
    this.frame.stats = stats;
    this.invalidate('state');
  }

  private markMoved(ids: readonly AgentId[]): void {
    for (const id of ids) {
      const a = this.sim.actors.get(id);
      if (a) a.dirty = true;
    }
  }

  /** (WP12) the person's wardrobe override (and seed) dresses the character */
  private applyAppearance(): void {
    for (const a of this.sim.list) {
      // (v0.3.0) the user's look comes with setMe
      if (a.id === ME_ID) continue;
      const s = a.snap;
      const st = s.staffId ? this.staffById.get(s.staffId) : undefined;
      const ov = st?.appearance;
      const key = `${s.avatarSeed}|${s.kind}|${overrideKey(ov)}`;
      const prev = this.looks.get(a.id);
      if (prev === undefined && !ov) {
        // the sim dressed it from the seed already
        this.looks.set(a.id, key);
        continue;
      }
      if (prev === key) continue;
      a.app = appearanceFor(s.avatarSeed, s.kind, ov);
      this.looks.set(a.id, key);
    }
    if (this.looks.size > this.sim.list.length + 50) {
      for (const k of this.looks.keys()) if (!this.sim.actors.has(k)) this.looks.delete(k);
    }
  }

  select(id: AgentId | null): void {
    this.selected = id;
    this.refreshBoard();
    this.invalidate('state');
  }

  focus(id: AgentId): void {
    if (this.scene !== 'office') return;
    const a = this.sim.actors.get(id);
    if (!a) return;
    this.panTo(a.x, a.y - 12, !this.reduced);
    this.invalidate('state');
  }

  follow(id: AgentId | null): void {
    this.followId = id;
    if (id) this.focus(id);
    this.invalidate('state');
  }

  setLocale(locale: Locale): void {
    if (locale !== this.locale) this.invalidate('options');
    this.locale = locale;
  }

  setOptions(opts: Partial<Pick<EngineOptions, 'reducedMotion' | 'sound' | 'maxFps' | 'scale' | 'focusMode'>>): void {
    if (opts.focusMode !== undefined && opts.focusMode !== this.focusMode) {
      this.focusMode = opts.focusMode;
      this.sim.setFocus(opts.focusMode);
      this.frame.focus = opts.focusMode;
      // the room holds still where it is now
      this.frame.focusT = this.roomT;
    }
    if (opts.reducedMotion !== undefined) {
      this.reduced = opts.reducedMotion;
      this.sim.setReducedMotion(opts.reducedMotion);
      this.frame.reduced = opts.reducedMotion;
    }
    if (opts.sound !== undefined) this.sound.enabled = opts.sound;
    if (opts.maxFps !== undefined) this.maxFps = opts.maxFps;
    this.sched.setRates({ motionFps: this.fpsCap(), ambientFps: this.ambientCap() });
    if (opts.scale !== undefined) {
      // (v0.2.1) an office zoom at or below the smallest one is the auto fit (see onWheel)
      this.scaleOpt =
        this.scene === 'office' && typeof opts.scale === 'number' && opts.scale * this.dpr <= this.minK() * (1 + 1e-6) ? 'auto' : opts.scale;
      this.applyScale(null);
    }
    this.invalidate('options');
  }

  resize(): void {
    if (this.destroyed) return;
    const rect = this.canvas.getBoundingClientRect();
    const cssW = rect.width || this.canvas.clientWidth || 300;
    const cssH = rect.height || this.canvas.clientHeight || 150;
    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    const w = Math.max(1, Math.round(cssW * dpr));
    const h = Math.max(1, Math.round(cssH * dpr));
    // (v0.3.0) a resize report that changes nothing (a ResizeObserver callback for a layout pass
    // that kept the canvas' size) keeps the frame on screen: the canvas is not cleared
    if (this.sized && dpr === this.dpr && w === this.cw && h === this.ch && this.canvas.width === w && this.canvas.height === h) return;
    this.sized = true;
    this.dpr = dpr;
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    this.cw = w;
    this.ch = h;
    this.applyScale(null);
    // (a new canvas size clears it: paint now, not on the next frame)
    this.paintNow('resize');
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.syncVisibility();
  }

  on<E extends keyof EngineEvents>(event: E, cb: EngineEvents[E]): () => void {
    let set = this.handlers.get(event);
    if (!set) {
      set = new Set();
      this.handlers.set(event, set);
    }
    const h = cb as unknown as Handler;
    set.add(h);
    return () => {
      set.delete(h);
    };
  }

  resetView(): void {
    this.followId = null;
    this.camAnim = null;
    this.scaleOpt = this.scene === 'widget' ? this.scaleOpt : 'auto';
    this.camX = this.renderer.layout.W / 2;
    this.camY = this.renderer.layout.H / 2;
    this.applyScale(null);
    this.invalidate('state');
  }

  getScale(): number {
    return this.zoom;
  }

  step(ms: number): void {
    if (this.destroyed) return;
    this.advance(Math.max(0, ms), true, false);
    this.renderFrame();
    this.perf.frames++;
  }

  agentScreenRect(id: AgentId): { x: number; y: number; width: number; height: number } | null {
    const a = this.sim.actors.get(id);
    if (!a || a.hidden || a.alpha <= 0.01) return null;
    const v = resolveVisual(a, this.reduced, this.vis, this.focusMode, this.scene === 'widget', this.sim.time);
    const b = actorBox(a, v, this.box);
    const { ox, oy } = this.renderer.layout;
    const K = this.K;
    const d = this.dpr;
    const x0 = ((b[0]! + ox) * K + this.offX()) / d;
    const y0 = ((b[1]! + oy) * K + this.offY()) / d;
    const x1 = ((b[2]! + ox) * K + this.offX()) / d;
    const y1 = ((b[3]! + oy) * K + this.offY()) / d;
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  }

  /**
   * Not part of the OfficeEngine contract: internal state for E2E tests and debugging (the app
   * exposes it only when its page was loaded with `?e2e=1`, see ui/lib/e2e.ts).
   */
  debugState(): {
    scene: SceneKind;
    selected: AgentId | null;
    hovered: AgentId | null;
    followId: AgentId | null;
    scale: number;
    K: number;
    dpr: number;
    auto: boolean;
    paused: boolean;
    reducedMotion: boolean;
    focusMode: boolean;
    /** frames painted since the start (every paint: loop, resize, zoom, drag, `step`) */
    frames: number;
    /** (v0.3.0) wakes of the frame loop, painted or not */
    ticks: number;
    /** (v0.3.0) what the loop does now: 'motion' / 'ambient' (frames at their cap), 'rest' (asleep until a change or a deadline), 'hidden' */
    tier: FrameTier;
    /** (v0.3.0) the room's own animations run (someone walks or works) */
    roomLive: boolean;
    /** (v0.3.0) frames painted per reason (loop/scheduler.ts) */
    wakes: Record<WakeReason, number>;
    actors: number;
    hour: number;
    darkness: number;
    /** native scene size (world px) that auto-fit fits into the canvas */
    nativeW: number;
    nativeH: number;
    /**
     * (v0.3.0) everyone in the scene: presence (sim/presence.ts), the person (staff id), the home
     * spot, where they stand, the beat they play
     */
    people: { id: AgentId; presence: string; staffId: string | null; home: string | null; spot: string | null; atSpot: boolean; leaving: boolean; hidden: boolean; script: string | null; carry: string | null }[];
    /** (v0.3.0) my figure: the name tag, seated or not, the do-not-disturb headphones it wears; null: none */
    me: { name: string; seated: boolean; headphones: boolean; dnd: boolean } | null;
    /** (v0.3.0) the beats asked for, oldest first: acted out (`played`) or only their end state drawn (`settled`) */
    beats: { kind: string; agentId: AgentId; live: boolean; played: boolean; settled: boolean }[];
    /** (v0.3.0) the copy of a delivery lying on the user's desk */
    meDesk: { agentId: AgentId; at: number } | null;
  } {
    return {
      scene: this.scene,
      selected: this.selected,
      hovered: this.hovered,
      followId: this.followId,
      scale: this.zoom,
      K: this.K,
      dpr: this.dpr,
      auto: this.scaleOpt === 'auto',
      paused: this.paused || this.docHidden,
      reducedMotion: this.reduced,
      focusMode: this.focusMode,
      frames: this.perf.frames,
      ticks: this.sched.counters.ticks,
      tier: this.paused || this.docHidden ? 'hidden' : this.sched.tier,
      roomLive: this.roomLive,
      wakes: Object.fromEntries(WAKE_REASONS.map((r) => [r, this.sched.counters.byReason[r]])) as Record<WakeReason, number>,
      actors: this.sim.list.filter((a) => !a.hidden).length,
      hour: this.frame.hour,
      darkness: this.frame.light.darkness,
      nativeW: this.renderer.layout.W,
      nativeH: this.renderer.layout.H,
      people: this.sim.list.map((a) => ({
        id: a.id,
        presence: a.presence,
        staffId: this.sim.seating.staffOf(a.id)?.id ?? a.snap.staffId ?? null,
        home: this.sim.seating.homeOf(a.id)?.id ?? null,
        spot: a.spot?.id ?? null,
        atSpot: a.atSpot,
        leaving: a.leaving,
        hidden: a.hidden,
        script: a.script?.def.kind ?? null,
        carry: a.carry
      })),
      me: ((): { name: string; seated: boolean; headphones: boolean; dnd: boolean } | null => {
        const a = this.sim.me;
        if (!a || !this.meView) return null;
        return { name: a.snap.displayName, seated: !a.hidden, headphones: a.app.accessory === 'headphones', dnd: this.meView.dnd === true };
      })(),
      beats: this.sim.beatLog.map((b) => ({ ...b })),
      meDesk: this.sim.meDesk ? { ...this.sim.meDesk } : null
    };
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.stop();
    for (const c of this.cleanups) c();
    this.cleanups.length = 0;
    this.handlers.clear();
    this.sound.destroy();
  }

  // ------------------------------------------------------------------ events

  private emit<E extends keyof EngineEvents>(event: E, ...args: Parameters<EngineEvents[E]>): void {
    const set = this.handlers.get(event);
    if (!set) return;
    for (const h of set) {
      try {
        (h as unknown as (...a: Parameters<EngineEvents[E]>) => void)(...args);
      } catch (err) {
        console.error('[engine] handler failed', err);
      }
    }
  }

  // ------------------------------------------------------------------ camera

  /** recompute K from scaleOpt (core/fit.ts); keep the native point under `anchor` (device px) fixed */
  private applyScale(anchor: { x: number; y: number } | null): void {
    const { W, H } = this.renderer.layout;
    const oldK = this.K;
    const K =
      this.scaleOpt === 'auto'
        ? autoFitK(this.cw / this.dpr, this.ch / this.dpr, W, H, this.dpr, this.autoMinFill)
        : this.scene === 'widget'
          ? // the widget is not zoomable: whole device pixels only (its look stays pixel perfect)
            Math.max(1, Math.round(this.scaleOpt * this.dpr))
          : manualK(this.scaleOpt, this.dpr, this.minK(), maxZoomK(MAX_ZOOM, this.dpr));
    this.zoom = K / this.dpr;
    if (anchor && oldK > 0 && K !== oldK) {
      const nx = (anchor.x - this.offX()) / oldK;
      const ny = (anchor.y - this.offY()) / oldK;
      this.K = K;
      this.camX = nx + (this.cw / 2 - anchor.x) / K;
      this.camY = ny + (this.ch / 2 - anchor.y) / K;
    } else this.K = K;
    this.clampCam();
  }

  /** smallest manual K for the current canvas (core/fit.ts minZoomK) */
  private minK(): number {
    const { W, H } = this.renderer.layout;
    return minZoomK(this.cw / this.dpr, this.ch / this.dpr, W, H, this.dpr);
  }

  private clampCam(): void {
    const { W, H } = this.renderer.layout;
    const K = this.K;
    if (this.scene === 'widget' || W * K <= this.cw) this.camX = W / 2;
    else this.camX = Math.min(W - this.cw / (2 * K), Math.max(this.cw / (2 * K), this.camX));
    if (this.scene === 'widget' || H * K <= this.ch) this.camY = H / 2;
    else this.camY = Math.min(H - this.ch / (2 * K), Math.max(this.ch / (2 * K), this.camY));
  }

  private offX(): number {
    return Math.round(this.cw / 2 - this.camX * this.K);
  }

  private offY(): number {
    return Math.round(this.ch / 2 - this.camY * this.K);
  }

  private panTo(x: number, y: number, smooth: boolean): void {
    const { ox, oy } = this.renderer.layout;
    const tx = x + ox;
    const ty = y + oy;
    if (!smooth) {
      this.camAnim = null;
      this.camX = tx;
      this.camY = ty;
      this.clampCam();
      return;
    }
    this.camAnim = { fromX: this.camX, fromY: this.camY, toX: tx, toY: ty, t: 0, dur: 450 };
  }

  private updateCamera(dt: number): void {
    if (this.scene !== 'office') return;
    const { ox, oy } = this.renderer.layout;
    if (this.followId) {
      const a = this.sim.actors.get(this.followId);
      if (!a) this.followId = null;
      else if (!this.camAnim) {
        const tx = a.x + ox;
        const ty = a.y - 12 + oy;
        if (this.reduced) {
          this.camX = tx;
          this.camY = ty;
        } else {
          const k = 1 - Math.exp(-dt / 160);
          this.camX += (tx - this.camX) * k;
          this.camY += (ty - this.camY) * k;
        }
      }
    }
    const an = this.camAnim;
    if (an) {
      an.t += dt;
      const p = Math.min(1, an.t / an.dur);
      const e = 1 - Math.pow(1 - p, 3);
      this.camX = an.fromX + (an.toX - an.fromX) * e;
      this.camY = an.fromY + (an.toY - an.fromY) * e;
      if (p >= 1) this.camAnim = null;
    }
    this.clampCam();
  }

  // ------------------------------------------------------------------ input

  private bindInput(): void {
    const c = this.canvas;
    const add = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void, o?: AddEventListenerOptions): void => {
      c.addEventListener(type, fn, o);
      this.cleanups.push(() => c.removeEventListener(type, fn, o));
    };
    // (v0.3.0) the read-only board listens to nothing: no hover, select, zoom or pan
    if (this.pointerInput) {
      add('pointerdown', (e) => this.onDown(e));
      add('pointermove', (e) => this.onMove(e));
      add('pointerup', (e) => this.onUp(e));
      add('pointercancel', () => {
        this.down = null;
      });
      add('pointerleave', () => this.onLeave());
      add('dblclick', (e) => {
        const id = agentIdOf(this.hitAt(e.clientX, e.clientY));
        if (id) this.emit('activate', id);
      });
      add('contextmenu', (e) => {
        e.preventDefault();
        this.emit('contextMenu', agentIdOf(this.hitAt(e.clientX, e.clientY)), e.clientX, e.clientY);
      });
      if (this.scene === 'office') add('wheel', (e) => this.onWheel(e), { passive: false });
    }
    if (typeof document !== 'undefined') {
      const onVis = (): void => {
        this.docHidden = document.hidden;
        this.syncVisibility();
      };
      document.addEventListener('visibilitychange', onVis);
      this.cleanups.push(() => document.removeEventListener('visibilitychange', onVis));
    }
  }

  /** client → device px relative to the canvas */
  private toDevice(clientX: number, clientY: number): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    const sx = r.width > 0 ? this.cw / r.width : this.dpr;
    const sy = r.height > 0 ? this.ch / r.height : this.dpr;
    return { x: (clientX - r.left) * sx, y: (clientY - r.top) * sy };
  }

  private onDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    const p = this.toDevice(e.clientX, e.clientY);
    this.down = { id: e.pointerId, x: p.x, y: p.y, camX: this.camX, camY: this.camY, dragging: false };
  }

  private onMove(e: PointerEvent): void {
    const p = this.toDevice(e.clientX, e.clientY);
    this.lastPointer = p;
    const d = this.down;
    if (d && d.id === e.pointerId && this.scene === 'office') {
      const dx = p.x - d.x;
      const dy = p.y - d.y;
      if (!d.dragging && Math.hypot(dx, dy) > DRAG_THRESHOLD * this.dpr) {
        d.dragging = true;
        this.followId = null;
        this.camAnim = null;
        try {
          this.canvas.setPointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
        this.canvas.style.cursor = 'grabbing';
      }
      if (d.dragging) {
        this.camX = d.camX - dx / this.K;
        this.camY = d.camY - dy / this.K;
        this.clampCam();
        this.paintNow('input');
        return;
      }
    }
    this.updateHover(p);
  }

  private onUp(e: PointerEvent): void {
    const d = this.down;
    this.down = null;
    if (!d || d.id !== e.pointerId) return;
    if (d.dragging) {
      try {
        this.canvas.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      this.canvas.style.cursor = '';
      return;
    }
    const p = this.toDevice(e.clientX, e.clientY);
    // (WP11) the deliverable on a desk comes first: it opens the delivery card
    const del = this.deliveryAt(p.x, p.y);
    if (del) {
      this.emit('openDelivery', del);
      return;
    }
    const hit = this.hitDevice(p.x, p.y);
    // (v0.3.0) a person without a session opens their profile, like their desk does
    const resident = hit ? staffIdOfResident(hit) : null;
    if (resident) {
      this.emit('openStaff', resident);
      return;
    }
    const id = agentIdOf(hit);
    if (!id && this.scene === 'office') {
      const dept = this.plateAt(p.x, p.y);
      if (dept) {
        this.emit('openDepartment', dept);
        return;
      }
      const staff = this.absentDeskAt(p.x, p.y);
      if (staff) {
        this.emit('openStaff', staff);
        return;
      }
    }
    if (this.scene === 'office') this.selected = id;
    this.refreshBoard();
    this.invalidate('input');
    this.emit('select', id);
  }

  // ------------------------------------------------------------------ (WP11) space hit testing

  private toWorld(dx: number, dy: number): [number, number] {
    const { ox, oy } = this.renderer.layout;
    return [(dx - this.offX()) / this.K - ox, (dy - this.offY()) / this.K - oy];
  }

  private readonly anchors = new Map<string, [number, number] | null>();

  private anchorOf(spotId: string): [number, number] | null {
    // a bottom-row desk's deliverable moves aside while its owner sits there
    const seated = this.frame.occ.has(spotId);
    const key = seated ? `${spotId}|s` : spotId;
    let a = this.anchors.get(key);
    if (a === undefined) {
      a = deliveryAnchor(this.sim.world, spotId, seated, this.frame.desks.get(spotId)?.stand);
      this.anchors.set(key, a);
    }
    return a;
  }

  /** the agent whose deliverable lies under a device point */
  private deliveryAt(dx: number, dy: number): AgentId | null {
    const [wx, wy] = this.toWorld(dx, dy);
    for (const [spotId, v] of this.frame.desks) {
      if (!v.delivery) continue;
      const a = this.anchorOf(spotId);
      if (!a) continue;
      if (wx >= a[0] - DELIVERY_BOX.halfW && wx < a[0] + DELIVERY_BOX.halfW && wy >= a[1] - DELIVERY_BOX.up && wy < a[1] + DELIVERY_BOX.down) return v.delivery.agentId;
    }
    return null;
  }

  /** the department whose name plate lies under a device point */
  private plateAt(dx: number, dy: number): string | null {
    const [wx, wy] = this.toWorld(dx, dy);
    const areas = this.frame.areas;
    for (let i = 0; i < areas.length; i++) {
      const v = areas[i];
      if (!v || !v.departmentId) continue;
      const r = this.renderer.plateRect(i);
      if (r && wx >= r[0] && wx < r[2] && wy >= r[1] - 2 && wy < r[3]) return v.departmentId;
    }
    return null;
  }

  /** the person whose desk (they are not in) lies under a device point */
  private absentDeskAt(dx: number, dy: number): string | null {
    const [wx, wy] = this.toWorld(dx, dy);
    for (const [spotId, v] of this.frame.desks) {
      if (!v.staffId || v.present) continue;
      const r = deskRect(this.sim.world, spotId);
      if (r && wx >= r[0] && wx < r[0] + r[2] && wy >= r[1] && wy < r[1] + r[3]) return v.staffId;
    }
    return null;
  }

  private onLeave(): void {
    this.lastPointer = null;
    if (this.hovered !== null) {
      this.hovered = null;
      this.emit('hover', null);
      this.invalidate('input');
    }
    if (this.overContent) {
      this.overContent = false;
      this.emit('pointerOverContent', false);
    }
    this.canvas.style.cursor = '';
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    if (e.deltaY === 0) return;
    const p = this.toDevice(e.clientX, e.clientY);
    // ~10% per notch, proportional to the delta (smooth trackpad zoom); the unsnapped scale is
    // kept as the intent so small steps accumulate past a snapped whole device pixel
    const base = this.scaleOpt === 'auto' ? this.K / this.dpr : this.scaleOpt;
    const minK = this.minK();
    const zoomed = zoomScale(base, wheelZoomFactor(e.deltaY, e.deltaMode), this.dpr, minK, maxZoomK(MAX_ZOOM, this.dpr));
    // (v0.2.1) zoomed all the way out is the auto fit again: it follows the window from then on
    const next = zoomed * this.dpr <= minK * (1 + 1e-6) ? 'auto' : zoomed;
    if (next === this.scaleOpt) return;
    this.scaleOpt = next;
    this.camAnim = null;
    this.applyScale(p);
    this.paintNow('input');
  }

  private updateHover(p: { x: number; y: number }): void {
    // (v0.3.0) `hovered` is whoever is under the pointer (their tag is drawn); the UI hears of agents only
    const id = this.hitDevice(p.x, p.y);
    const space = id === null && !this.down && (this.deliveryAt(p.x, p.y) !== null || (this.scene === 'office' && (this.plateAt(p.x, p.y) !== null || this.absentDeskAt(p.x, p.y) !== null)));
    if (id !== this.hovered || space !== this.spaceHover) {
      if (agentIdOf(id) !== agentIdOf(this.hovered)) this.emit('hover', agentIdOf(id));
      this.hovered = id;
      this.spaceHover = space;
      this.canvas.style.cursor = (id && id !== ME_ID) || space ? 'pointer' : '';
      this.invalidate('input');
    }
    if (this.scene === 'widget') {
      const over = id !== null || this.contentAt(p.x, p.y);
      if (over !== this.overContent) {
        this.overContent = over;
        this.emit('pointerOverContent', over);
      }
    }
  }

  private spaceHover = false;

  private hitAt(clientX: number, clientY: number): AgentId | null {
    const p = this.toDevice(clientX, clientY);
    return this.hitDevice(p.x, p.y);
  }

  /** topmost agent under a device-pixel point */
  private hitDevice(dx: number, dy: number): AgentId | null {
    // widget HUD on top: a text bubble or the caption strip stands for its agent
    for (let i = 0; i < this.hudRects.length; i++) {
      const r = this.hudRects[i]!;
      if (r.id && dx >= r.x && dx < r.x + r.w && dy >= r.y && dy < r.y + r.h && this.sim.actors.has(r.id)) {
        const a = this.sim.actors.get(r.id)!;
        // a folded agent (not drawn) still answers through the caption: hover / click open its card
        if (!a.leaving) return r.id;
      }
    }
    const { ox, oy } = this.renderer.layout;
    const wx = (dx - this.offX()) / this.K - ox;
    const wy = (dy - this.offY()) / this.K - oy;
    let best: Actor | null = null;
    const list = this.sim.list;
    for (let i = 0; i < list.length; i++) {
      const a = list[i]!;
      if (a.hidden || a.alpha < 0.3) continue;
      const b = actorBox(a, resolveVisual(a, this.reduced, this.vis, this.focusMode, this.scene === 'widget', this.sim.time), this.box);
      if (wx >= b[0]! && wx < b[2]! && wy >= b[1]! && wy < b[3]!) {
        if (!best || a.y > best.y) best = a;
      }
    }
    return best ? best.id : null;
  }

  /** widget: opaque island / door / chip under a device point */
  private contentAt(dx: number, dy: number): boolean {
    for (let i = 0; i < this.hudRects.length; i++) {
      const r = this.hudRects[i]!;
      if (dx >= r.x && dx < r.x + r.w && dy >= r.y && dy < r.y + r.h) return true;
    }
    if (this.chipVisible) {
      const c = this.chip;
      if (dx >= c[0]! && dx < c[0]! + c[2]! && dy >= c[1]! && dy < c[1]! + c[3]!) return true;
    }
    const L = this.renderer.layout;
    const nx = Math.floor((dx - this.offX()) / this.K);
    const ny = Math.floor((dy - this.offY()) / this.K);
    if (nx < 0 || ny < 0 || nx >= L.W || ny >= L.H) return false;
    const m = this.renderer.islandMask;
    if (m && m[ny * L.W + nx]) return true;
    // the little door sticking up from the back edge
    const doorX = this.sim.world.doorX + L.ox;
    return nx >= doorX - 9 && nx < doorX + 9 && ny >= L.oy - 21 && ny < L.oy;
  }

  // ------------------------------------------------------------------ loop

  /** frame cap while something moves */
  private fpsCap(): number {
    const base = this.maxFps ?? (this.scene === 'widget' ? 15 : 30);
    return this.reduced ? Math.min(base, this.scene === 'widget' ? 10 : 20) : base;
  }

  /** (v0.3.0) frame cap for in-place animation only (never above the motion cap) */
  private ambientCap(): number {
    return Math.min(this.fpsCap(), AMBIENT_FPS[this.scene]);
  }

  private get running(): boolean {
    return !this.paused && !this.docHidden && !this.destroyed;
  }

  /** (v0.3.0) hidden or paused: no frames and no wakes; shown again: a frame at once */
  private syncVisibility(): void {
    this.sched.setVisible(!this.paused && !this.docHidden);
    if (this.running) this.requestWake(0);
    else this.stop();
  }

  /** (v0.3.0) something outside the scene changed: it is painted on the next frame */
  private invalidate(reason: WakeReason): void {
    if (this.destroyed) return;
    this.sched.invalidate(reason);
    this.requestWake(0);
  }

  /** (v0.3.0) paint right now, outside the loop (a resize clears the canvas, a drag / zoom follows the pointer) */
  private paintNow(reason: WakeReason): void {
    if (!this.running) return;
    this.renderFrame();
    this.perf.frames++;
    // (v0.3.0) that frame is on screen: the loop's next wake owes none for it (before, it painted
    // the same picture a second time)
    this.sched.paintedOutside(performance.now(), reason);
    this.tracker.differs(this.sim.list, this.scanOpts(), this.signatureExtra());
    this.tracker.commit();
    this.requestWake(0);
  }

  /**
   * (v0.3.0) Before a change from outside: bring the simulation up to now (the loop may have
   * slept), so the change happens at its real moment — not before the time slept, which the
   * next wake would then have to drop to avoid a jump.
   */
  private syncClock(): void {
    if (!this.running || this.moving || this.lastTs === 0 || typeof performance === 'undefined') return;
    const now = performance.now();
    const dt = now - this.lastTs;
    if (dt < SIM_STEP) return;
    this.lastTs = now;
    this.tracker.mark(this.sim.list);
    this.advance(Math.min(MAX_CATCHUP_MS, dt), false, true);
    // whatever started moving meanwhile is painted by the wake the change asks for
    if (this.tracker.moved(this.sim.list)) this.moving = true;
  }

  /** wake the loop at `at` (loop clock): on the next animation frame when that is close, else by a timer */
  private requestWake(at: number): void {
    if (!this.running || this.raf) return;
    if (typeof requestAnimationFrame === 'undefined') return;
    // after a frame that threw: not before the pause is over, whatever asks
    if (this.failStreak > 0 && at < this.retryAt) at = this.retryAt;
    const now = performance.now();
    if (at - now <= RAF_LEAD_MS) {
      this.clearTimer();
      this.raf = requestAnimationFrame(this.tick);
      return;
    }
    if (!Number.isFinite(at)) return;
    if (this.timer !== null && this.wakeAt <= at) return;
    this.clearTimer();
    this.wakeAt = at;
    // a little early: the animation frame that follows lands on time
    this.timer = setTimeout(this.onTimer, Math.max(0, at - now - 4));
  }

  private readonly onTimer = (): void => {
    this.timer = null;
    this.wakeAt = Infinity;
    if (this.running && !this.raf && typeof requestAnimationFrame !== 'undefined') this.raf = requestAnimationFrame(this.tick);
  };

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.wakeAt = Infinity;
  }

  private stop(): void {
    if (this.raf && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.clearTimer();
    this.lastTs = 0;
  }

  /**
   * One wake of the loop (loop/scheduler.ts): advance the simulation, see what changed, paint
   * only when there is a reason, plan the next wake.
   */
  private readonly tick = (ts: number): void => {
    this.raf = 0;
    if (!this.running) return;
    let next: number;
    try {
      const framesBefore = this.perf.frames;
      next = this.wake(ts);
      // a streak ends with a frame painted (a wake that paints nothing proves nothing)
      if (this.perf.frames !== framesBefore) this.failStreak = 0;
    } catch (err) {
      next = this.wakeFailed(err, ts);
    }
    this.requestWake(next);
  };

  /**
   * (v0.3.0) A wake threw (a bug, or a state the scene cannot draw): the loop must not stop with
   * it — nobody may click the widget or the board for hours. It tries again after a pause that
   * grows with every throw in a row; the error (its type only, see RootErrorBoundary.tsx) is
   * reported once per streak, not on every try.
   */
  private wakeFailed(err: unknown, ts: number): number {
    this.failStreak++;
    this.moving = false;
    this.acc = 0;
    // the frame it owed (the scheduler took it as painted) is owed again
    this.sched.invalidate('change');
    if (this.failStreak === 1) {
      if (typeof reportError === 'function') reportError(err);
      else console.error('[engine] frame failed', err);
    }
    this.retryAt = ts + Math.min(FRAME_RETRY_MAX_MS, FRAME_RETRY_MS * 2 ** (this.failStreak - 1));
    return this.retryAt;
  }

  /** one wake; returns the loop time of the next one */
  private wake(ts: number): number {
    const dt = this.lastTs === 0 ? 0 : Math.max(0, ts - this.lastTs);
    this.lastTs = ts;
    const list = this.sim.list;
    this.tracker.mark(list);
    const door = this.sim.doorOpen;
    const ox = this.offX();
    const oy = this.offY();
    // from rest: catch up with the time slept, stopping at the first step that moves anyone
    const catchUp = !this.moving;
    const steps = this.advance(Math.min(catchUp ? MAX_CATCHUP_MS : 250, dt), false, catchUp);
    const motion =
      // (a wake sooner than one simulation step moved nobody: what moved before still does)
      (steps === 0 && this.moving) ||
      this.tracker.moved(this.sim.list) ||
      this.sim.doorOpen !== door ||
      this.camAnim !== null ||
      this.offX() !== ox ||
      this.offY() !== oy ||
      (this.down?.dragging ?? false);
    const demand = this.sceneDemand(ts, motion);
    const changed = this.tracker.differs(this.sim.list, this.scanOpts(), this.signatureExtra());
    const d = this.sched.decide(ts, demand, changed);
    if (d.paint) {
      const t0 = performance.now();
      this.renderFrame();
      const ft = performance.now() - t0;
      this.perf.frames++;
      this.perf.total += ft;
      if (ft > this.perf.max) this.perf.max = ft;
      // what is on screen now (the HUD may have picked new bubbles while painting)
      this.tracker.differs(this.sim.list, this.scanOpts(), this.signatureExtra());
      this.tracker.commit();
    }
    this.moving = d.tier === 'motion';
    return d.next;
  }

  private scanOpts(): { reduced: boolean; focus: boolean; widget: boolean; time: number } {
    const o = this.scanOptsObj;
    o.reduced = this.reduced;
    o.focus = this.focusMode;
    o.widget = this.scene === 'widget';
    o.time = this.sim.time;
    return o;
  }

  private readonly scanOptsObj = { reduced: false, focus: false, widget: false, time: 0 };

  /**
   * scene values outside the people that a frame shows and the simulation can change; (v0.3.0)
   * with the wall-clock minute (daylight, the city lights, "N 分钟"): the deadline for the next
   * minute counts as due only within a few ms of it, and a wake that lands just past it plans the
   * one after, so without the minute here a scene at rest could keep showing an old minute
   */
  private signatureExtra(): readonly unknown[] {
    const x = this.sigExtra;
    x.length = 0;
    x.push(this.sim.doorOpen, this.sim.meetingVersion, this.sim.list.length, this.eventCount, this.selected, this.hovered, Math.floor(this.now() / 60_000));
    return x;
  }

  /** (v0.3.0) what the scene needs from the loop now: motion, in-place animation, the next deadline */
  private sceneDemand(ts: number, motion: boolean): FrameDemand {
    const act = this.tracker.scan(this.sim.list, this.scanOpts(), this.activity);
    // the room's own animations (screens, server lights, plants, fan …) run while someone walks
    // or works; they hold still in focus mode (frozen clock) and while the office is at rest
    this.roomLive = motion || act.working;
    const d = this.demand;
    d.motion = motion;
    d.ambient = act.ambient || (this.roomLive && !this.focusMode);
    let nextIn = act.nextIn;
    if (this.scene === 'widget') nextIn = Math.min(nextIn, this.caption.nextAt - this.sim.time);
    const wall = this.now();
    // the next minute: daylight, the city lights, "N 分钟" texts. Aimed a little past it: a wake
    // counts as due a few ms early, and a frame painted just before the minute would show the old
    // one and leave the new one to a second frame (the minute is in the scene signature)
    nextIn = Math.min(nextIn, (Math.floor(wall / 60_000) + 1) * 60_000 + MINUTE_LAG_MS - wall, this.textAt - wall, this.wallAt - wall);
    d.nextAt = ts + Math.max(0, nextIn);
    return d;
  }

  /**
   * advance the simulation by dt ms in fixed steps; `stopOnMotion`: stop (dropping the rest) once
   * anyone moves. Returns the number of steps taken.
   */
  private advance(dt: number, sync: boolean, stopOnMotion: boolean): number {
    this.acc += dt;
    let n = 0;
    const max = stopOnMotion ? Math.ceil(MAX_CATCHUP_MS / SIM_STEP) : 12;
    const door = this.sim.doorOpen;
    let steps = 0;
    while (this.acc >= SIM_STEP) {
      this.sim.update(SIM_STEP);
      this.syncMeeting();
      this.updateCamera(SIM_STEP);
      if (this.roomLive) this.roomT += SIM_STEP;
      this.acc -= SIM_STEP;
      steps++;
      if (sync) continue;
      if (stopOnMotion && (this.sim.doorOpen !== door || this.camAnim !== null || this.tracker.moved(this.sim.list))) {
        // the first moving step is shown as it is: no jump over the time slept
        this.acc = 0;
        break;
      }
      if (++n > max) {
        this.acc = 0;
        break;
      }
    }
    this.drainEvents();
    return steps;
  }

  private drainEvents(): void {
    const ev = this.sim.events;
    if (ev.length === 0) return;
    const t = this.sim.time;
    this.eventCount += ev.length;
    let placed = false;
    for (let i = 0; i < ev.length; i++) {
      const e = ev[i]!;
      if (e.type === 'done') this.sound.chime(t);
      else if (e.type === 'waiting') this.sound.ping(t);
      else if (e.type === 'placed') placed = true;
    }
    ev.length = 0;
    if (this.sim.list.length !== this.listLen) this.refreshPods();
    // (WP10) a deliverable was just put down: the desks show it now
    if (placed) this.refreshSpace();
  }

  /** (WP11b) the meeting room's lights and whiteboard follow the meeting the sim holds */
  private meetingSeen = 0;
  private syncMeeting(): void {
    if (this.sim.meetingVersion === this.meetingSeen) return;
    const was = this.meetingSeen;
    this.meetingSeen = this.sim.meetingVersion;
    const on = this.sim.meeting !== null;
    // the reports handed in lie on the table at their seats while the meeting lasts
    // (one entry per intern: a chair reused by a second intern repeats its seat id, a second sheet)
    this.frame.meetingReports = this.sim.meeting ? this.sim.meeting.reports.map((r) => r.seat) : [];
    if (was === 0 && !on) return;
    if (on !== this.meetingLights) this.setMeetingLights(on);
    this.refreshBoard();
  }

  // ------------------------------------------------------------------ frame state

  private refreshPods(): void {
    this.listLen = this.sim.list.length;
    const f = this.frame;
    for (let p = 0; p < f.podNames.length; p++) {
      const pp = this.sim.seating.podProject(p);
      f.podNames[p] = pp ? pp.name : null;
      f.podAccents[p] = pp ? hashString(pp.key) % ACCENTS.length : 0;
    }
  }

  /**
   * (WP11) What the space shows: each desk (owner, things, present or not, the deliverable on
   * it), the department in each area, the info screen. Recomputed on every agents / staff
   * change and once a second (seats change as people come and go).
   */
  private refreshSpace(): void {
    const f = this.frame;
    const sim = this.sim;
    const seat = sim.seating;
    const world = sim.world;
    const desks = f.desks;
    desks.clear();
    // who is in: a person is present while an agent bound to them is in the office
    const present = this.presentStaff;
    present.clear();
    for (const a of sim.list) {
      // (v0.3.0) "present" is a session at work for the person: without one, the desk rests
      if (a.presence === 'unbound' || a.presence === 'offDuty' || a.presence === 'me') continue;
      const st = seat.staffOf(a.id) ?? (a.snap.staffId ? this.staffById.get(a.snap.staffId) : undefined);
      if (st && !a.leaving) present.add(st.id);
    }
    if (this.scene === 'office') {
      for (const [spotId, st] of seat.ownedDesks()) {
        desks.set(spotId, { staffId: st.id, items: deskItemsOf(st), present: present.has(st.id), accent: null, delivery: null });
      }
    }
    for (const a of sim.list) {
      const home = seat.homeOf(a.id);
      // (WP11) every work place: desks, hot-desk stools and the overflow standing desks
      const standing = home?.id.startsWith('extra:') ?? false;
      if (!home || (home.kind !== 'desk' && home.kind !== 'laptop' && !standing)) continue;
      let v: DeskView | undefined = desks.get(home.id);
      if (!v) {
        const bound = seat.staffOf(a.id) ?? (a.snap.staffId ? this.staffById.get(a.snap.staffId) : undefined);
        v = { staffId: null, items: [], present: !a.hidden, accent: bound || a.id === ME_ID || this.scene === 'widget' ? null : a.accent, delivery: null };
        if (standing) v.stand = { x: home.x, y: home.y };
        desks.set(home.id, v);
      }
      const d = a.snap.delivery;
      // (WP10) only once the person has put it down (the stretch and put-down come first)
      if (d && a.snap.kind !== 'subagent' && a.placed) v.delivery = { agentId: a.id, kind: deliveryKind(d), count: d.items?.length ?? 0 };
    }
    // (v0.3.0) the copy a colleague left on the user's desk (the delivery beat), while it is unseen
    const md = sim.meDesk;
    if (md && sim.meSeat) {
      const owner = sim.actors.get(md.agentId);
      const d = owner?.snap.delivery;
      if (!d || d.at !== md.at) sim.meDesk = null;
      else {
        let v = desks.get(sim.meSeat.id);
        if (!v) {
          v = { staffId: null, items: [], present: false, accent: null, delivery: null };
          desks.set(sim.meSeat.id, v);
        }
        v.delivery = { agentId: md.agentId, kind: deliveryKind(d), count: d.items?.length ?? 0 };
      }
    }
    const view = collabView(this.collab ?? undefined, this.now());
    this.wallAt = Infinity;
    if (this.scene === 'office') this.markWithMe(view);
    // departments in the areas
    const areas = f.areas;
    for (let i = 0; i < areas.length; i++) areas[i] = null;
    if (this.scene === 'office') {
      const dir = this.staff;
      if (dir && dir.departments.length > 0) {
        const temp: string[] = [];
        for (const d of dir.departments) {
          if (d.area === undefined) continue;
          if (d.area === TEMP_AREA) {
            temp.push(d.name);
            continue;
          }
          if (d.area >= 0 && d.area < areas.length) areas[d.area] = { departmentId: d.id, name: d.name, theme: d.theme, temp: false, members: [] };
        }
        // the temporary group: its plate while someone works there
        const tempArea = world.areas[TEMP_AREA];
        let busy = false;
        if (tempArea) for (const id of tempArea.desks) if (f.homes.has(id) || seat.occupantOf(id)) busy = true;
        for (const sp of seat.spots('laptop')) if (seat.occupantOf(sp.id)) busy = true;
        if (tempArea && (busy || temp.length > 0)) {
          const names = [...new Set([...temp, ...this.tempMembers()])];
          areas[TEMP_AREA] = { departmentId: '', name: '', theme: 'general', temp: true, members: names };
        }
      } else {
        // no directory (older producers): the project groups of the pods, a neutral theme
        for (let p = 0; p < areas.length; p++) {
          const pp = seat.podProject(p);
          if (pp) areas[p] = { departmentId: '', name: pp.name, theme: 'general', temp: false, members: [] };
        }
      }
    }
    f.spaceVersion++;
    this.refreshInfo(view);
  }

  /**
   * (v0.3.0) The "和你在做" note on the desk of each colleague the user works with right now; after
   * the moment ends it fades for a moment (at once with reduced motion).
   */
  private markWithMe(view: CollabView): void {
    const now = this.now();
    const seat = this.sim.seating;
    const desks = this.frame.desks;
    const put = (id: AgentId, alpha: number): void => {
      const home = seat.homeOf(id);
      const v = home ? desks.get(home.id) : undefined;
      if (v && alpha > (v.withMe ?? 0)) v.withMe = alpha;
    };
    for (const [id, endAt] of workingWithEnds(view)) {
      if (endAt === undefined) put(id, 1);
      else if (!this.reduced && now - endAt < WITH_ME_FADE_MS && now >= endAt) {
        put(id, 1 - (now - endAt) / WITH_ME_FADE_MS);
        this.wallAt = Math.min(this.wallAt, now + 250);
      }
    }
  }

  private readonly presentStaff = new Set<string>();

  /** departments / projects of the people working at the temporary group's desks right now */
  private tempMembers(): string[] {
    const seat = this.sim.seating;
    const tempArea = this.sim.world.areas[TEMP_AREA];
    const out: string[] = [];
    for (const a of this.sim.list) {
      const home = seat.homeOf(a.id);
      if (!home) continue;
      const inTemp = home.kind === 'laptop' || (tempArea !== undefined && tempArea.desks.includes(home.id));
      if (!inTemp || a.snap.kind === 'subagent') continue;
      const dept = seat.department(a.snap.departmentId) ?? seat.department(seat.staffOf(a.id)?.departmentId);
      out.push(dept ? dept.name : a.snap.project.name);
    }
    return out;
  }

  /**
   * (WP11) the wall info screen: counts of right now from the shared attention levels; (v0.3.0)
   * below them one line about the user and the team (wallLine.ts), never a running total
   */
  private refreshInfo(view: CollabView): void {
    const info = this.frame.info;
    const c = countAttention(this.roster);
    // errors are their own red count: the top bar's 等你 does not include them
    info.waiting = c.waiting;
    info.error = c.error;
    info.maybe = c.maybeWaiting;
    info.working = c.working;
    const now = this.now();
    const latest = this.latestDelivery();
    const names = this.nameOf;
    info.line = this.scene === 'office' ? wallLine(view, names, latest, now, spaceStrings(this.locale)) : null;
    if (this.scene === 'office') this.wallAt = Math.min(this.wallAt, wallLineChangesAt(view, latest, now));
  }

  /** a colleague's name as the office shows it (null: not on the floor) */
  private readonly nameOf = (id: AgentId): string | null => {
    const a = this.sim.actors.get(id);
    return a && !a.hidden ? a.snap.displayName : null;
  };

  /** the newest delivery with files verified on disk: on a desk right now, or in a person's record */
  private latestDelivery(): WallDelivery | null {
    let out: WallDelivery | null = null;
    for (const a of this.latest) {
      const d = a.delivery;
      const file = d?.items?.[0]?.name;
      if (!d || !file || a.kind === 'subagent' || (out && d.at <= out.at)) continue;
      out = { name: a.displayName, file, at: d.at };
    }
    if (this.staff) {
      for (const st of this.staff.staff) {
        const r = st.recent[0];
        const file = r?.items?.[0]?.name;
        if (!r || !file || (out && r.at <= out.at)) continue;
        out = { name: st.name, file, at: r.at };
      }
    }
    return out;
  }

  private refreshBoard(): void {
    if (this.sim.meeting) {
      // (WP11b) the meeting's whiteboard replaces the todo list while the room is in use
      this.frame.board = null;
      return;
    }
    let best: AgentSnapshot | null = null;
    const sel = this.selected ? this.sim.actors.get(this.selected) : undefined;
    if (sel?.snap.todos?.length) best = sel.snap;
    else {
      for (const s of this.latest) {
        if (!s.todos?.length || s.status === 'offline') continue;
        if (!best || s.lastActivityAt > best.lastActivityAt) best = s;
      }
    }
    const b = this.frame.board;
    if (!best?.todos) this.frame.board = null;
    else if (!b || b.name !== best.displayName || b.todos !== best.todos) this.frame.board = { name: best.displayName, todos: best.todos };
  }

  private updateFrameInfo(): void {
    const f = this.frame;
    const sim = this.sim;
    f.t = sim.time;
    f.roomT = this.roomT;
    const now = this.now();
    f.now = now;
    const sec = Math.floor(now / 1000);
    if (sec !== this.lastSecond || now >= this.wallAt) {
      this.lastSecond = sec;
      f.hour = localHour(now);
      this.refreshSpace();
      const minute = Math.floor(now / 60000);
      if (minute !== this.lastMinute) {
        this.lastMinute = minute;
        f.light = lightingAt(f.hour);
        // (v0.3.0) the evening sends the team home, the morning brings it back
        this.syncResidents();
      }
    }
    f.reduced = this.reduced;
    f.focus = this.focusMode;
    f.doorOpen = sim.doorOpen;
    f.occ.clear();
    f.homes.clear();
    let running = 0;
    let typing = false;
    for (let i = 0; i < sim.list.length; i++) {
      const a = sim.list[i]!;
      if (a.hidden) continue;
      if (a.atSpot && a.spot) f.occ.set(a.spot.id, a);
      // (v0.3.0) a desk whose person has no session rests: monitor off while they are away from it
      const home = a.presence === 'unbound' || a.presence === 'offDuty' ? undefined : sim.seating.homeOf(a.id);
      if (home) f.homes.set(home.id, a);
      if (a.snap.status === 'working' && a.level !== 'unconfirmed') {
        if (a.snap.activity === 'running') running++;
        if (a.atSpot && (a.pose === 'type' || a.pose === 'typeFast')) typing = true;
      }
    }
    f.running = running;
    this.sound.typing(typing, sim.time);
  }

  private renderFrame(): void {
    if (this.destroyed) return;
    this.updateFrameInfo();
    if (this.scene === 'widget') this.chooseHud();
    const r = this.renderer;
    r.render(this.sim.list, this.frame, this.scene === 'office' ? this.selected : null, this.hovered);
    const ctx = this.ctx;
    const { W, H } = r.layout;
    const K = this.K;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, this.cw, this.ch);
    const offX = this.offX();
    const offY = this.offY();
    const sx0 = Math.max(0, Math.floor(-offX / K));
    const sy0 = Math.max(0, Math.floor(-offY / K));
    const sx1 = Math.min(W, Math.ceil((this.cw - offX) / K));
    const sy1 = Math.min(H, Math.ceil((this.ch - offY) / K));
    if (sx1 > sx0 && sy1 > sy0) {
      if (K === Math.round(K)) {
        // whole device pixels: plain nearest-neighbour blit (pixel perfect)
        ctx.drawImage(r.canvas, sx0, sy0, sx1 - sx0, sy1 - sy0, offX + sx0 * K, offY + sy0 * K, (sx1 - sx0) * K, (sy1 - sy0) * K);
      } else this.blitSharp(ctx, r.canvas, sx0, sy0, sx1 - sx0, sy1 - sy0, offX, offY);
    }
    this.drawOverlay(ctx, offX, offY);
  }

  /**
   * "Sharp bilinear" for a fractional K: nearest-neighbour upscale of the visible native region
   * by n = ceil(K) into a cached canvas, then one smoothed blit at exactly K. Every native pixel
   * gets the same size, with at most a 1 device px soft edge (no uneven fat/thin columns). The
   * cache only grows (or is rebuilt when n changes), so a frame allocates nothing.
   */
  private blitSharp(ctx: CanvasRenderingContext2D, src: HTMLCanvasElement, sx: number, sy: number, sw: number, sh: number, offX: number, offY: number): void {
    const K = this.K;
    const n = Math.ceil(K);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'low';
    if (n <= 1) {
      // zoomed out below one device px per native px: a smoothed downscale
      ctx.drawImage(src, sx, sy, sw, sh, offX + sx * K, offY + sy * K, sw * K, sh * K);
      ctx.imageSmoothingEnabled = false;
      return;
    }
    const uw = sw * n;
    const uh = sh * n;
    let up = this.up;
    let uc = this.upCtx;
    if (!up || !uc || this.upN !== n || up.width < uw || up.height < uh) {
      const { W, H } = this.renderer.layout;
      // room for the largest visible region at this n (canvas size / K + edge pixels)
      const needW = Math.min(W, Math.ceil(this.cw / K) + 2) * n;
      const needH = Math.min(H, Math.ceil(this.ch / K) + 2) * n;
      up ??= document.createElement('canvas');
      const w = Math.max(uw, needW, this.upN === n ? up.width : 0);
      const h = Math.max(uh, needH, this.upN === n ? up.height : 0);
      if (up.width !== w) up.width = w;
      if (up.height !== h) up.height = h;
      uc = up.getContext('2d');
      if (!uc) {
        ctx.drawImage(src, sx, sy, sw, sh, offX + sx * K, offY + sy * K, sw * K, sh * K);
        ctx.imageSmoothingEnabled = false;
        return;
      }
      this.up = up;
      this.upCtx = uc;
      this.upN = n;
    }
    uc.imageSmoothingEnabled = false;
    uc.clearRect(0, 0, uw, uh);
    uc.drawImage(src, sx, sy, sw, sh, 0, 0, uw, uh);
    ctx.drawImage(up, 0, 0, uw, uh, offX + sx * K, offY + sy * K, sw * K, sh * K);
    ctx.imageSmoothingEnabled = false;
  }

  // ------------------------------------------------------------------ overlay

  private tagFor(a: Actor): TagText {
    let c = this.tags.get(a.id);
    if (!c) {
      c = { snap: null, locale: null, tag: { name: '', detail: '', status: 'idle' } };
      this.tags.set(a.id, c);
      if (this.tags.size > 200) {
        for (const k of this.tags.keys()) {
          if (!this.sim.actors.has(k)) this.tags.delete(k);
        }
      }
    }
    if (c.snap !== a.snap || c.locale !== this.locale) {
      const s = a.snap;
      if (a.presence === 'me') {
        // (v0.3.0) the user: a small tag with the name alone ("我")
        c.tag.name = s.displayName;
        c.tag.detail = '';
        c.tag.dot = undefined;
        c.tag.muted = false;
        c.tag.plain = true;
      } else if (a.presence === 'unbound' || a.presence === 'offDuty') fillUnboundTag(c.tag, s.displayName, this.locale);
      else {
        c.tag.muted = false;
        c.tag.plain = false;
        fillNameTag(c.tag, s, this.locale);
      }
      c.snap = s;
      c.locale = this.locale;
    }
    return c.tag;
  }

  private sx(wx: number): number {
    return wx * this.K + this.ox0;
  }

  private sy(wy: number): number {
    return wy * this.K + this.oy0;
  }

  private drawOverlay(ctx: CanvasRenderingContext2D, offX: number, offY: number): void {
    const K = this.K;
    /** text scale: CSS px × dpr, growing a little when zoomed in */
    const d = this.dpr * (this.scene === 'office' ? Math.min(1.5, Math.max(1, this.zoom * 0.375)) : 1);
    this.ox0 = this.renderer.layout.ox * K + offX;
    this.oy0 = this.renderer.layout.oy * K + offY;
    const f = this.frame;
    if (this.scene === 'office') {
      this.drawSpaceText(ctx, d);
      // (WP11b) the meeting's whiteboard, readable at the fitted scale
      const mb = this.sim.meetingBoardView(this.locale);
      const wb = this.board;
      if (mb && wb) drawMeetingBoard(ctx, mb, this.sx(wb.tx * TILE), this.sy(3), wb.w * TILE * K, 42 * K, d);
      // whiteboard text when zoomed in
      const b = f.board;
      if (b && !mb && this.zoom >= 3) {
        const wb = this.board;
        if (wb) {
          const x0 = this.sx(wb.tx * TILE + 2 + 4);
          const y0 = this.sy(9 + 3);
          const w = (wb.w * TILE - 12) * K;
          const lh = 5 * K;
          const px = Math.min(4.3 * K, 16 * d);
          drawLabel(ctx, b.name, x0 + 3 * K, y0 - lh * 0.1, w, lh * 0.9, px * 0.9, '#236a72', true, 'left');
          const n = Math.min(4, b.todos.length);
          for (let i = 0; i < n; i++) {
            const td = b.todos[i]!;
            const color = td.status === 'completed' ? '#8a8796' : td.status === 'in_progress' ? '#26325a' : '#5f5d72';
            drawLabel(ctx, td.content, x0 + 6 * K, y0 + (i + 0.95) * lh, w - 8 * K, lh, px, color, td.status === 'in_progress', 'left');
          }
        }
      }
    }
    // speech bubbles + name tags
    // (v0.2.1) the ones who need the user are placed first (they keep the spot over their head);
    // the others step up out of their way, and every box stays inside the canvas
    const list = this.scene === 'office' ? this.overlayOrder() : this.sim.list;
    const v = this.vis;
    const placed = this.bubbleBoxes;
    placed.length = 0;
    for (let i = 0; i < list.length; i++) {
      const a = list[i]!;
      if (a.hidden || a.alpha < 0.5) continue;
      // (v0.3.0) the user's small "我" tag is always there
      const showTag = this.scene === 'office' && (this.tagsAlways || a.id === this.selected || a.id === this.hovered || a.presence === 'me');
      const bubble = this.scene === 'office' ? a.bubble : null;
      if (!showTag && !bubble) continue;
      resolveVisual(a, this.reduced, v, this.focusMode, false, this.sim.time);
      const cx = this.sx(Math.round(a.x));
      let top = this.sy(v.headTop - 2 - (a.beh.headIcon && a.beh.headIcon !== 'zz' ? 12 : 0));
      if (cx < -300 * d || cx > this.cw + 300 * d || top < -200 * d || top > this.ch + 200 * d) continue;
      if (bubble) {
        const left = a.bubbleUntil - this.sim.time;
        const alpha = this.reduced ? 1 : Math.max(0, Math.min(1, left / 400));
        // (WP11) a bubble never covers a name plate: it rises above the plate instead
        const m = measureSpeech(ctx, bubble, d);
        const bx0 = Math.max(4 * d, Math.min(this.cw - 4 * d - m.w, cx - m.w / 2));
        const bh = m.h + 4 * d;
        top = this.clearOfPlates(bx0, bx0 + m.w, top, bh);
        // (v0.2.1) nor another bubble: it rises above that one
        for (let k = 0; k < 4; k++) {
          let moved = false;
          for (let j = 0; j < placed.length; j += 4) {
            if (bx0 < placed[j + 2]! && bx0 + m.w > placed[j]! && top - bh < placed[j + 3]! && top > placed[j + 1]!) {
              top = placed[j + 1]! - 2 * d;
              moved = true;
            }
          }
          if (!moved) break;
        }
        top = drawSpeech(ctx, cx, top, bubble, d, alpha, { w: this.cw, h: this.ch });
        placed.push(bx0, top, bx0 + m.w, top + bh);
      }
      if (showTag && a.presence === 'me') drawNameTag(ctx, cx, top, this.tagFor(a), d);
      else if (showTag && this.tagsAlways) this.drawBoardTag(ctx, a, cx, top, d, placed);
      else if (showTag) drawNameTag(ctx, cx, this.clearOfPlates(cx - 90 * d, cx + 90 * d, top, 40 * d), this.tagFor(a), d);
    }
    if (this.scene === 'widget') this.drawHud(ctx);
    if (this.lastPointer && !this.down) {
      // keep hover / pointerOverContent fresh while things move under a still pointer
      this.updateHover(this.lastPointer);
    }
  }

  /** (v0.3.0) the board's name-only tag (scratch, no per-frame allocation) */
  private readonly boardTagText: TagText = { name: '', detail: '', status: 'idle' };

  /**
   * (v0.3.0) The board (`tagsAlways`): everyone's name, name only (the board's strip says the
   * rest), lifted clear of the name plates and of the bubbles and tags placed before it (the same
   * rule the bubbles follow), and kept inside the canvas.
   */
  private drawBoardTag(ctx: CanvasRenderingContext2D, a: Actor, cx: number, top: number, d: number, placed: number[]): void {
    const src = this.tagFor(a);
    const tag = this.boardTagText;
    tag.name = src.name;
    tag.status = src.status;
    tag.dot = src.dot;
    tag.muted = src.muted;
    const m = measureNameTag(ctx, tag, d);
    const x0 = Math.max(0, Math.min(this.cw - m.w, Math.round(cx - m.w / 2)));
    const bh = m.h + 4 * d;
    let bottom = this.clearOfPlates(x0, x0 + m.w, top, bh);
    for (let k = 0; k < 4; k++) {
      let moved = false;
      for (let j = 0; j < placed.length; j += 4) {
        if (x0 < placed[j + 2]! && x0 + m.w > placed[j]! && bottom - bh < placed[j + 3]! && bottom > placed[j + 1]!) {
          bottom = placed[j + 1]! - 2 * d;
          moved = true;
        }
      }
      if (!moved) break;
    }
    bottom = Math.max(bottom, bh + 2 * d);
    const y = drawNameTag(ctx, x0 + m.w / 2, bottom, tag, d);
    placed.push(x0, y, x0 + m.w, bottom);
  }

  /** (v0.2.1) screen rects (x0, y0, x1, y1) of the speech bubbles placed in this overlay pass */
  private readonly bubbleBoxes: number[] = [];
  private readonly overlayList: Actor[] = [];

  /**
   * (v0.2.1) actors in overlay order: whoever needs the user first (waiting, then errors), then
   * the rest in their usual order, so their bubbles get the spot over their head
   */
  private overlayOrder(): readonly Actor[] {
    const out = this.overlayList;
    out.length = 0;
    const list = this.sim.list;
    const rank = (a: Actor): number => {
      const s = a.snap?.status;
      return s === 'waiting' ? 0 : s === 'error' ? 1 : 2;
    };
    for (let r = 0; r <= 2; r++) for (let i = 0; i < list.length; i++) if (rank(list[i]!) === r) out.push(list[i]!);
    return out;
  }

  /** screen rects (x0, y0, x1, y1) of the plates shown in the last overlay pass */
  private readonly plateBoxes: number[] = [];

  /**
   * (WP11) bottom y for a box of height h spanning [x0, x1] that sits at `bottom` unless it would
   * cover a name plate — then it goes just above that plate
   */
  private clearOfPlates(x0: number, x1: number, bottom: number, h: number): number {
    const P = this.plateBoxes;
    let b = bottom;
    for (let k = 0; k < 3; k++) {
      let moved = false;
      for (let i = 0; i < P.length; i += 4) {
        if (x0 < P[i + 2]! && x1 > P[i]! && b - h < P[i + 3]! && b > P[i + 1]!) {
          b = P[i + 1]! - 2;
          moved = true;
        }
      }
      if (!moved) break;
    }
    return b;
  }

  /** (WP11) the space's words: name plates, the info screen, the temporary group's board */
  private drawSpaceText(ctx: CanvasRenderingContext2D, d: number): void {
    const K = this.K;
    const f = this.frame;
    const S = spaceStrings(this.locale);
    const P = this.plateBoxes;
    P.length = 0;
    // name plates: the department's name beside its theme icon
    for (let i = 0; i < f.areas.length; i++) {
      const v = f.areas[i];
      if (!v) continue;
      const r = this.renderer.plateRect(i);
      if (!r) continue;
      const x0 = this.sx(r[0]);
      const y0 = this.sy(r[1]);
      const x1 = this.sx(r[2]);
      const y1 = this.sy(r[3]);
      P.push(x0, y0, x1, y1);
      if (x0 > this.cw || y0 > this.ch || x1 < 0 || y1 < 0) continue;
      const px = Math.max(9 * d, Math.min(6.6 * K, 15 * d));
      drawLabel(ctx, v.temp ? S.tempGroup : v.name, this.sx(r[0] + PLATE.textX), y0, PLATE.textW * K, (r[3] - r[1]) * K, px, '#2b1d2b', true);
    }
    // (v0.3.0) the meeting room's sign on its glass
    const sr = this.signRect;
    if (sr) {
      const x0 = this.sx(sr.x);
      const y0 = this.sy(sr.y);
      if (x0 < this.cw && y0 < this.ch && x0 + sr.w * K > 0 && y0 + sr.h * K > 0) {
        const px = Math.max(8 * d, Math.min(5.6 * K, 14 * d));
        drawLabel(ctx, S.meetingRoom, x0, y0, sr.w * K, sr.h * K, px, '#2b1d2b', true);
      }
    }
    // (v0.3.0) "和你在做" above the note on the desk of a colleague the user works with (legible from K 2)
    if (K >= 2) {
      for (const [spot, v] of f.desks) {
        if (!v.withMe) continue;
        const r = withMeNoteRect(this.sim.world, spot);
        if (!r) continue;
        const px = Math.max(8 * d, Math.min(3.4 * K, 11 * d));
        ctx.font = font(px, true);
        const w = Math.ceil(ctx.measureText(S.withMe).width + px * 0.8);
        const h = Math.ceil(px * 1.45);
        const x0 = Math.round(this.sx(r[0] + r[2] / 2) - w / 2);
        const y0 = Math.round(this.sy(r[1]) - h - d);
        if (x0 > this.cw || y0 > this.ch || x0 + w < 0 || y0 + h < 0) continue;
        // a pale teal tag (never amber: nobody waits)
        ctx.globalAlpha = v.withMe;
        ctx.fillStyle = '#2f6f6a';
        ctx.fillRect(x0, y0, w, h);
        ctx.fillStyle = '#e3f4f1';
        ctx.fillRect(x0 + d, y0 + d, w - 2 * d, h - 2 * d);
        drawLabel(ctx, S.withMe, x0, y0, w, h, px, '#2f6f6a', true);
        ctx.globalAlpha = 1;
      }
    }
    // the info screen: "等你 N · 工作中 N", "出错 N" and "可能 N" apart; (v0.3.0) the wall line below
    const ir = this.infoRect;
    if (ir) {
      const x0 = this.sx(ir.x);
      const y0 = this.sy(ir.y);
      const w = ir.w * K;
      const h = ir.h * K;
      if (x0 < this.cw && y0 < this.ch && x0 + w > 0 && y0 + h > 0) {
        const info = f.info;
        const px = Math.max(8 * d, Math.min(5.4 * K, 16 * d));
        const pad = 3 * K;
        // the counts fit the upper half: smaller type, then two lines, then fewer segments
        // (working first); a number is never cut (infoLayout.ts)
        const L = this.infoLayout(info, S, w - 2 * pad, h * 0.52, px, 8 * d);
        ctx.save();
        ctx.beginPath();
        ctx.rect(x0, y0, w, h);
        ctx.clip();
        ctx.font = font(L.px, true);
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        for (const line of L.lines) {
          const lx = x0 + Math.max(pad, (w - line.width) / 2);
          const ly = y0 + h * 0.04 + line.cy;
          for (const it of line.items) {
            ctx.fillStyle = it.color;
            ctx.fillText(it.text, lx + it.dx, ly);
          }
        }
        // (v0.3.0) one line about the user and the team, or nothing (never a running total)
        if (info.line) drawLabel(ctx, info.line.text, x0 + pad, y0 + h * 0.52, w - 2 * pad, h * 0.4, px * 0.92, info.line.color, false);
        ctx.restore();
      }
    }
    // the temporary group's rolling whiteboard: the departments working there
    const tb = this.boardRect;
    const tv = f.areas[TEMP_AREA];
    if (tb && tv && tv.members.length > 0 && K >= 2) {
      const px = Math.max(7 * d, Math.min(3.6 * K, 13 * d));
      const n = Math.min(3, tv.members.length);
      for (let i = 0; i < n; i++) {
        drawLabel(ctx, tv.members[i]!, this.sx(tb.x + 4), this.sy(tb.y + i * 5 - 1), (tb.w - 4) * K, 5 * K, px, '#3d4a6a', false, 'left');
      }
    }
  }

  private infoKey = '';
  private infoCache: InfoLayout | null = null;

  /** (WP11) the info screen's count line, laid out to fit (cached while nothing changes) */
  private infoLayout(info: InfoView, S: SpaceStrings, w: number, h: number, pxMax: number, pxMin: number): InfoLayout {
    const segs = infoSegments(info, S);
    // the fonts' load state is part of the key: widths measured before the UI font loaded are off
    const fonts = typeof document !== 'undefined' ? (document.fonts?.status ?? '') : '';
    const key = `${segs.map((s) => s.text + s.color).join('|')}|${w.toFixed(1)}|${h.toFixed(1)}|${pxMax.toFixed(2)}|${pxMin}|${fonts}`;
    if (key !== this.infoKey || !this.infoCache) {
      const ctx = this.ctx;
      this.infoKey = key;
      this.infoCache = layoutInfoCounts(segs, { w, h }, pxMax, pxMin, (t, px) => {
        ctx.font = font(px, true);
        return ctx.measureText(t).width;
      });
    }
    return this.infoCache;
  }

  private readonly infoRect = infoScreenRect(OFFICE_WORLD);
  private readonly signRect = roomSignRect(OFFICE_WORLD);
  private readonly boardRect = rollingBoardText(OFFICE_WORLD);

  // ------------------------------------------------------------------ (WP8) widget HUD

  /**
   * Before the scene is drawn: who gets one of the two text bubbles (their pixel head icon is
   * then left out, the bubble carries the marker) and whom the caption strip shows.
   */
  private chooseHud(): void {
    if (this.captionRoster !== this.sim.roster) {
      this.captionRoster = this.sim.roster;
      this.captionCands = this.sim.roster.map((e) => ({ id: e.agent.id, level: e.level }));
    }
    this.captionId = this.caption.pick(this.captionCands, this.sim.time);
    const list = this.sim.list;
    const cands = this.bubbleCands;
    cands.length = 0;
    for (let i = 0; i < list.length; i++) {
      const a = list[i]!;
      a.textBubble = false;
      if (a.hidden || a.alpha < 0.5 || a.leaving || a.folding || !a.atSpot) continue;
      // (v0.2.1) the caption strip already says it in full: no second, clipped copy above the head
      // (the person keeps the pixel marker), and the bubble goes to the next one instead
      if (a.id === this.captionId) continue;
      cands.push({ id: a.id, level: a.level, since: a.levelSince, liveAt: a.snap.liveText?.at, order: a.order });
    }
    const ids = pickBubbles(cands);
    this.hudBubbles.length = 0;
    for (const id of ids) {
      const a = this.sim.actors.get(id);
      if (!a) continue;
      a.textBubble = true;
      this.hudBubbles.push(a);
    }
  }

  /**
   * device-px rects (x0, y0, x1, y1 …) a text bubble must not cover: pixel markers of agents who
   * need the user or whose state cannot be confirmed (WP9: the grey "?"), the door
   */
  private hudObstacles(): number[] {
    const out = this.obstacles;
    out.length = 0;
    for (const a of this.sim.list) {
      if (a.hidden || a.textBubble || a.alpha < 0.5 || !(needsMe(a.level) || a.level === 'unconfirmed') || !a.beh.headIcon) continue;
      const v = resolveVisual(a, this.reduced, this.vis, this.focusMode, true, this.sim.time);
      out.push(this.sx(Math.round(a.x) - 6), this.sy(v.headTop - BUBBLE_H - 4), this.sx(Math.round(a.x) + 6), this.sy(v.headTop));
    }
    const door = WIDGET_WORLD.furniture.find((fd) => fd.kind === 'miniDoor');
    if (door) out.push(this.sx(door.tx * TILE - 1), this.sy(-21), this.sx(door.tx * TILE + 17), this.sy(0));
    return out;
  }

  /** text bubbles (≤ 2, kept apart and inside the canvas), caption strip, badges and "+N" */
  private drawHud(ctx: CanvasRenderingContext2D): void {
    const d = this.dpr;
    const K = this.K;
    const now = this.now();
    const S = engineStrings(this.locale);
    const rects = this.hudRects;
    rects.length = 0;
    this.textAt = Infinity;
    const margin = 2 * d;
    const u = Math.max(1, Math.round(d * 1.5));

    // --- bubbles
    const n = this.hudBubbles.length;
    const xs = [0, 0];
    const ys = [0, 0];
    const cxs = [0, 0];
    const styles: HudStyle[] = [HUD_STYLE.working, HUD_STYLE.working];
    const texts = ['', ''];
    const budget = bubbleBudget('widget', this.locale);
    const maxW = 176 * d;
    for (let i = 0; i < n; i++) {
      const a = this.hudBubbles[i]!;
      const v = resolveVisual(a, this.reduced, this.vis, this.focusMode, true, this.sim.time);
      const st = hudStyleOf(a.level);
      styles[i] = st;
      texts[i] = clipUnits(levelLine(a.level, a.levelSnap, now, this.locale), budget);
      this.textAt = Math.min(this.textAt, levelLineChangesAt(a.level, a.levelSnap, now));
      const box = measureHudBubble(ctx, texts[i]!, st, d, maxW, this.boxes[i]!);
      const cx = this.sx(Math.round(a.x));
      // needs-me bubbles bob like the pixel "!" they replace (not in reduced motion)
      const bob = a.level !== 'working' && !this.reduced && markerBob(a, this.sim.time, true) === 1 ? d : 0;
      cxs[i] = cx;
      xs[i] = Math.min(this.cw - margin - box.w, Math.max(margin, cx - box.w / 2));
      ys[i] = Math.max(margin, this.sy(v.headTop - 1) - 3 * u - box.h - bob);
    }
    // horizontal room per bubble: never over another needs-me agent's pixel marker or the door
    const obs = this.hudObstacles();
    const gap = 3 * d;
    const minRoom = 48 * d;
    const los = [margin, margin];
    const his = [this.cw - margin, this.cw - margin];
    for (let i = 0; i < n; i++) {
      const h = this.boxes[i]!.h;
      for (let k = 0; k < obs.length; k += 4) {
        const x0 = obs[k]!;
        const y0 = obs[k + 1]!;
        const x1 = obs[k + 2]!;
        const y1 = obs[k + 3]!;
        if (y1 <= ys[i]! || y0 >= ys[i]! + h) continue;
        if (x1 + gap <= cxs[i]! - 6 * d) los[i] = Math.max(los[i]!, x1 + gap);
        else if (x0 - gap >= cxs[i]! + 6 * d) his[i] = Math.min(his[i]!, x0 - gap);
      }
      if (his[i]! - los[i]! < minRoom) {
        los[i] = margin;
        his[i] = this.cw - margin;
      }
    }
    if (n === 2) {
      const [b0, b1] = this.boxes;
      const overlapY = ys[0]! < ys[1]! + b1.h + 2 * u && ys[1]! < ys[0]! + b0.h + 2 * u;
      const overlapX = xs[0]! < xs[1]! + b1.w + margin && xs[1]! < xs[0]! + b0.w + margin;
      if (overlapY && overlapX) {
        // left one ends before the midpoint between the two agents, right one starts after it
        const L = cxs[0]! <= cxs[1]! ? 0 : 1;
        const R = 1 - L;
        const mid = (cxs[L]! + cxs[R]!) / 2;
        his[L] = Math.min(his[L]!, mid - gap / 2);
        los[R] = Math.max(los[R]!, mid + gap / 2);
      }
    }
    for (let i = 0; i < n; i++) {
      const room = his[i]! - los[i]!;
      if (this.boxes[i]!.w > room) measureHudBubble(ctx, texts[i]!, styles[i]!, d, room, this.boxes[i]!);
      const w = this.boxes[i]!.w;
      xs[i] = Math.max(los[i]!, Math.min(his[i]! - w, cxs[i]! - w / 2));
    }
    for (let i = 0; i < n; i++) {
      const box = this.boxes[i]!;
      paintHudBubble(ctx, box, styles[i]!, xs[i]!, ys[i]!, cxs[i]!, d);
      rects.push({ id: this.hudBubbles[i]!.id, x: xs[i]!, y: ys[i]!, w: box.w, h: box.h });
    }

    // --- caption strip
    const L = this.renderer.layout;
    const stripX = Math.round((L.ox + WIDGET_STRIP.x) * K + this.offX());
    const stripY = Math.round((L.oy + WIDGET_STRIP.y) * K + this.offY());
    const stripW = Math.round(WIDGET_STRIP.w * K);
    const stripH = Math.round(WIDGET_STRIP.h * K);
    const subj = this.captionId ? this.sim.actors.get(this.captionId) : undefined;
    if (subj) {
      const level = subj.level;
      const calmish = level === 'working' || level === 'calm';
      const st = calmish ? HUD_STYLE.strip : hudStyleOf(level);
      const name = calmish ? `${subj.snap.displayName}${S.colon}` : `${subj.snap.displayName} `;
      drawStrip(ctx, stripX, stripY, stripW, stripH, name, levelLine(level, subj.levelSnap, now, this.locale), st, d);
      this.textAt = Math.min(this.textAt, levelLineChangesAt(level, subj.levelSnap, now));
      rects.push({ id: subj.id, x: stripX, y: stripY, w: stripW, h: stripH });
    } else {
      drawStrip(ctx, stripX, stripY, stripW, stripH, '', this.sim.roster.length > 0 ? S.calm : S.empty, HUD_STYLE.quiet, d);
      rects.push({ id: null, x: stripX, y: stripY, w: stripW, h: stripH });
    }

    // --- badges (top right): waits for me (amber "!"), may wait (pale amber "?", counted apart:
    // a guess is never added to the certain count, TRUST.md §2.4), errors (red), deliveries
    // (blue); hidden at 0
    const c = countAttention(this.sim.roster);
    const right = Math.round((L.ox + WIDGET_ISLAND.w + 6) * K + this.offX());
    let top = Math.round((L.oy + 1) * K + this.offY());
    const items: [number, HudStyle][] = [
      [c.waiting, HUD_STYLE.waiting],
      [c.maybeWaiting, HUD_STYLE.maybeWaiting],
      [c.error, HUD_STYLE.error],
      [c.delivered, HUD_STYLE.delivered]
    ];
    for (const [count, st] of items) {
      if (count <= 0) continue;
      const r = drawBadge(ctx, count, st, right, top, d, this.badge);
      rects.push({ id: null, x: r[0]!, y: r[1]!, w: r[2]!, h: r[3]! });
      top += r[3]! + 2 * d;
    }

    // --- "+N" chip (bottom left): (WP9) waits, errors and guesses worded apart, coloured by the most urgent
    this.chipVisible = false;
    const sim = this.sim;
    const hidden = sim.hiddenCount;
    if (hidden > 0) {
      const key = `${hidden}|${sim.hiddenWaiting}|${sim.hiddenError}|${sim.hiddenMaybe}|${this.locale}`;
      if (key !== this.chipKey) {
        this.chipKey = key;
        const chip = foldedChip({ hidden, waiting: sim.hiddenWaiting, error: sim.hiddenError, maybe: sim.hiddenMaybe }, S);
        this.chipText = chip.text;
        this.chipHeat = chip.heat;
      }
      drawChip(ctx, this.chipText, this.sx(1), this.sy(WIDGET_ISLAND.h + 7), d, this.chip, this.chipHeat, true);
      this.chipVisible = true;
    }
  }
}

// ------------------------------------------------------------------ (WP8) widget HUD

export function createEngine(opts: EngineOptions): OfficeEngine {
  return new Engine(opts);
}

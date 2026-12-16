/**
 * The pixel office engine: owns the simulation, the scene renderer, the camera, input and the
 * frame loop. Implements the `OfficeEngine` contract from ./api.ts.
 */
import { attentionOf, countAttention, needsMe, type AttentionLevel } from '../../../shared/attention';
import { LEGEND_COLOR } from '../../../shared/legend';
import type { AgentId, AgentSnapshot, Locale, OfficeStats } from '../../../shared/types';
import type { StaffDirectory } from '../../../shared/staff';
import { activityLabel, statusLabel } from '../../../shared/tools';
import type { EngineEvents, EngineOptions, OfficeEngine, SceneKind } from './api';
import { lightingAt, localHour } from './core/daynight';
import { autoFitK, manualK, maxZoomK, minZoomK, wheelZoomFactor, zoomScale } from './core/fit';
import { ACCENTS } from './core/palette';
import { hashString } from './core/rng';
import type { FrameInfo } from './render/frame';
import {
  drawBadge,
  drawChip,
  drawLabel,
  drawNameTag,
  drawSpeech,
  drawStrip,
  HUD_STYLE,
  measureHudBubble,
  paintHudBubble,
  type BubbleBox,
  type HudStyle,
  type TagText
} from './render/overlay';
import { BUBBLE_H } from './render/icons';
import { actorBox, newVisual, resolveVisual, SceneRenderer, WIDGET_ISLAND, WIDGET_STRIP } from './render/scene';
import { CaptionRotator, pickBubbles, type BubbleCandidate, type CaptionCandidate } from './sim/hud';
import { OfficeSim, type Actor } from './sim/sim';
import { bubbleBudget, clipUnits, engineStrings, lastActivityPhrase, levelLine } from './text';
import { SoundFx } from './sound';
import { OFFICE_WORLD } from './world/officeMap';
import { TILE } from './world/types';
import { WIDGET_WORLD } from './world/widgetMap';

/** fixed simulation step (ms) */
export const SIM_STEP = 1000 / 30;
const MAX_ZOOM = 8;
const DRAG_THRESHOLD = 4;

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
 * delivered blue, an unconfirmed agent says it cannot confirm (grey).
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
    if (level === 'delivered') tag.dot = LEGEND_COLOR.delivered;
  }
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
  private readonly now: () => number;
  private readonly sound: SoundFx;
  private readonly handlers = new Map<keyof EngineEvents, Set<Handler>>();
  private readonly frame: FrameInfo;

  // viewport
  private dpr = 1;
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
  private lastTs = 0;
  private lastFrameTs = 0;
  private acc = 0;
  private lastSecond = -1;
  private lastMinute = -1;
  private listLen = -1;
  private stats: OfficeStats | null = null;
  private latest: readonly AgentSnapshot[] = [];

  // scratch (no per-frame allocation)
  private readonly vis = newVisual();
  private readonly box = new Float32Array(4);
  private readonly chip = new Float32Array(4);
  private chipVisible = false;
  private chipKey = '';
  private chipText = '';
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
    this.now = opts.now ?? (() => Date.now());
    this.sound = new SoundFx(opts.sound ?? false);
    const world = opts.scene === 'widget' ? WIDGET_WORLD : OFFICE_WORLD;
    this.focusMode = opts.focusMode ?? false;
    this.sim = new OfficeSim(world, { seed: opts.seed ?? 1, scene: opts.scene, focus: this.focusMode });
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
      podAccents: world.pods.map(() => 0)
    };
    this.camX = this.renderer.layout.W / 2;
    this.camY = this.renderer.layout.H / 2;
    this.bindInput();
    this.docHidden = typeof document !== 'undefined' && document.hidden;
    this.resize();
    this.schedule();
  }

  // ------------------------------------------------------------------ public API

  setAgents(agents: AgentSnapshot[]): void {
    if (this.destroyed) return;
    this.latest = agents;
    this.sim.setAgents(agents, this.now());
    this.refreshPods();
    this.refreshBoard();
    if (this.followId && !this.sim.actors.has(this.followId)) this.followId = null;
  }

  /** (WP11/WP12) latest staff directory; the space lane renders areas, plates and desks from it */
  private staff: StaffDirectory | null = null;

  setStaff(dir: StaffDirectory): void {
    this.staff = dir;
  }

  setStats(stats: OfficeStats): void {
    this.stats = stats;
    this.frame.stats = stats;
  }

  select(id: AgentId | null): void {
    this.selected = id;
    this.refreshBoard();
  }

  focus(id: AgentId): void {
    if (this.scene !== 'office') return;
    const a = this.sim.actors.get(id);
    if (!a) return;
    this.panTo(a.x, a.y - 12, !this.reduced);
  }

  follow(id: AgentId | null): void {
    this.followId = id;
    if (id) this.focus(id);
  }

  setLocale(locale: Locale): void {
    this.locale = locale;
  }

  setOptions(opts: Partial<Pick<EngineOptions, 'reducedMotion' | 'sound' | 'maxFps' | 'scale' | 'focusMode'>>): void {
    if (opts.focusMode !== undefined && opts.focusMode !== this.focusMode) {
      this.focusMode = opts.focusMode;
      this.sim.setFocus(opts.focusMode);
      this.frame.focus = opts.focusMode;
      this.frame.focusT = this.sim.time;
    }
    if (opts.reducedMotion !== undefined) {
      this.reduced = opts.reducedMotion;
      this.frame.reduced = opts.reducedMotion;
    }
    if (opts.sound !== undefined) this.sound.enabled = opts.sound;
    if (opts.maxFps !== undefined) this.maxFps = opts.maxFps;
    if (opts.scale !== undefined) {
      this.scaleOpt = opts.scale;
      this.applyScale(null);
    }
  }

  resize(): void {
    if (this.destroyed) return;
    const rect = this.canvas.getBoundingClientRect();
    const cssW = rect.width || this.canvas.clientWidth || 300;
    const cssH = rect.height || this.canvas.clientHeight || 150;
    this.dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    const w = Math.max(1, Math.round(cssW * this.dpr));
    const h = Math.max(1, Math.round(cssH * this.dpr));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    this.cw = w;
    this.ch = h;
    this.applyScale(null);
    if (!this.paused && !this.docHidden) this.renderFrame();
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused) this.stop();
    else this.schedule();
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
  }

  getScale(): number {
    return this.zoom;
  }

  step(ms: number): void {
    if (this.destroyed) return;
    this.advance(Math.max(0, ms), true);
    this.renderFrame();
  }

  agentScreenRect(id: AgentId): { x: number; y: number; width: number; height: number } | null {
    const a = this.sim.actors.get(id);
    if (!a || a.hidden || a.alpha <= 0.01) return null;
    const v = resolveVisual(a, this.reduced, this.vis, this.focusMode, this.scene === 'widget');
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
    frames: number;
    actors: number;
    hour: number;
    darkness: number;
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
      actors: this.sim.list.filter((a) => !a.hidden).length,
      hour: this.frame.hour,
      darkness: this.frame.light.darkness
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
        ? autoFitK(this.cw / this.dpr, this.ch / this.dpr, W, H, this.dpr)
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
    add('pointerdown', (e) => this.onDown(e));
    add('pointermove', (e) => this.onMove(e));
    add('pointerup', (e) => this.onUp(e));
    add('pointercancel', () => {
      this.down = null;
    });
    add('pointerleave', () => this.onLeave());
    add('dblclick', (e) => {
      const id = this.hitAt(e.clientX, e.clientY);
      if (id) this.emit('activate', id);
    });
    add('contextmenu', (e) => {
      e.preventDefault();
      this.emit('contextMenu', this.hitAt(e.clientX, e.clientY), e.clientX, e.clientY);
    });
    if (this.scene === 'office') add('wheel', (e) => this.onWheel(e), { passive: false });
    if (typeof document !== 'undefined') {
      const onVis = (): void => {
        this.docHidden = document.hidden;
        if (this.docHidden) this.stop();
        else this.schedule();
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
        if (this.paused || this.docHidden) return;
        this.renderFrame();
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
    const id = this.hitAt(e.clientX, e.clientY);
    if (this.scene === 'office') this.selected = id;
    this.refreshBoard();
    this.emit('select', id);
  }

  private onLeave(): void {
    this.lastPointer = null;
    if (this.hovered !== null) {
      this.hovered = null;
      this.emit('hover', null);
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
    const next = zoomScale(base, wheelZoomFactor(e.deltaY, e.deltaMode), this.dpr, this.minK(), maxZoomK(MAX_ZOOM, this.dpr));
    if (next === this.scaleOpt) return;
    this.scaleOpt = next;
    this.camAnim = null;
    this.applyScale(p);
    if (!this.paused && !this.docHidden) this.renderFrame();
  }

  private updateHover(p: { x: number; y: number }): void {
    const id = this.hitDevice(p.x, p.y);
    if (id !== this.hovered) {
      this.hovered = id;
      this.emit('hover', id);
      this.canvas.style.cursor = id ? 'pointer' : '';
    }
    if (this.scene === 'widget') {
      const over = id !== null || this.contentAt(p.x, p.y);
      if (over !== this.overContent) {
        this.overContent = over;
        this.emit('pointerOverContent', over);
      }
    }
  }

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
      const b = actorBox(a, resolveVisual(a, this.reduced, this.vis, this.focusMode, this.scene === 'widget'), this.box);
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

  private fpsCap(): number {
    const base = this.maxFps ?? (this.scene === 'widget' ? 15 : 30);
    return this.reduced ? Math.min(base, this.scene === 'widget' ? 10 : 20) : base;
  }

  private schedule(): void {
    if (this.raf || this.paused || this.docHidden || this.destroyed) return;
    if (typeof requestAnimationFrame === 'undefined') return;
    this.raf = requestAnimationFrame(this.tick);
  }

  private stop(): void {
    if (this.raf && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.lastTs = 0;
  }

  private readonly tick = (ts: number): void => {
    this.raf = 0;
    if (this.paused || this.docHidden || this.destroyed) return;
    this.schedule();
    if (this.lastTs === 0) {
      this.lastTs = ts;
      this.lastFrameTs = ts - 1000;
    }
    const minDt = 1000 / this.fpsCap();
    if (ts - this.lastFrameTs < minDt - 2) return;
    this.lastFrameTs = ts;
    const dt = Math.min(250, ts - this.lastTs);
    this.lastTs = ts;
    const t0 = performance.now();
    this.advance(dt, false);
    this.renderFrame();
    const ft = performance.now() - t0;
    this.perf.frames++;
    this.perf.total += ft;
    if (ft > this.perf.max) this.perf.max = ft;
  };

  /** advance the simulation by dt ms in fixed steps */
  private advance(dt: number, sync: boolean): void {
    this.acc += dt;
    let n = 0;
    while (this.acc >= SIM_STEP) {
      this.sim.update(SIM_STEP);
      this.updateCamera(SIM_STEP);
      this.acc -= SIM_STEP;
      if (!sync && ++n > 12) {
        this.acc = 0;
        break;
      }
    }
    this.drainEvents();
  }

  private drainEvents(): void {
    const ev = this.sim.events;
    if (ev.length === 0) return;
    const t = this.sim.time;
    for (let i = 0; i < ev.length; i++) {
      const e = ev[i]!;
      if (e.type === 'done') this.sound.chime(t);
      else if (e.type === 'waiting') this.sound.ping(t);
    }
    ev.length = 0;
    if (this.sim.list.length !== this.listLen) this.refreshPods();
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

  private refreshBoard(): void {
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
    const now = this.now();
    f.now = now;
    const sec = Math.floor(now / 1000);
    if (sec !== this.lastSecond) {
      this.lastSecond = sec;
      f.hour = localHour(now);
      const minute = Math.floor(now / 60000);
      if (minute !== this.lastMinute) {
        this.lastMinute = minute;
        f.light = lightingAt(f.hour);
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
      const home = sim.seating.homeOf(a.id);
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
    ctx.imageSmoothingQuality = 'high';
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
      fillNameTag(c.tag, s, this.locale);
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
      // pod name plates
      const pods = this.sim.world.pods;
      for (let p = 0; p < pods.length; p++) {
        const name = f.podNames[p];
        if (!name) continue;
        const pod = pods[p]!;
        const x = this.sx(pod.plateX - 30 + 5);
        const y = this.sy(pod.plateY - 2 + 2);
        const w = 54 * K;
        const h = 10 * K;
        if (x > this.cw || y > this.ch || x + w < 0 || y + h < 0) continue;
        drawLabel(ctx, name, x, y, w - 2 * K, h, Math.max(9 * d, Math.min(6.2 * K, 15 * d)), '#2b1d2b', true);
      }
      // whiteboard text when zoomed in
      const b = f.board;
      if (b && this.zoom >= 3) {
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
    const list = this.sim.list;
    const v = this.vis;
    for (let i = 0; i < list.length; i++) {
      const a = list[i]!;
      if (a.hidden || a.alpha < 0.5) continue;
      const showTag = this.scene === 'office' && (a.id === this.selected || a.id === this.hovered);
      const bubble = this.scene === 'office' ? a.bubble : null;
      if (!showTag && !bubble) continue;
      resolveVisual(a, this.reduced, v, this.focusMode, false);
      const cx = this.sx(Math.round(a.x));
      let top = this.sy(v.headTop - 2 - (a.beh.headIcon && a.beh.headIcon !== 'zz' ? 12 : 0));
      if (cx < -300 * d || cx > this.cw + 300 * d || top < -200 * d || top > this.ch + 200 * d) continue;
      if (bubble) {
        const left = a.bubbleUntil - this.sim.time;
        const alpha = this.reduced ? 1 : Math.max(0, Math.min(1, left / 400));
        top = drawSpeech(ctx, cx, top, bubble, d, alpha);
      }
      if (showTag) drawNameTag(ctx, cx, top, this.tagFor(a), d);
    }
    if (this.scene === 'widget') this.drawHud(ctx);
    if (this.lastPointer && !this.down) {
      // keep hover / pointerOverContent fresh while things move under a still pointer
      this.updateHover(this.lastPointer);
    }
  }

  // ------------------------------------------------------------------ (WP8) widget HUD

  /**
   * Before the scene is drawn: who gets one of the two text bubbles (their pixel head icon is
   * then left out, the bubble carries the marker) and whom the caption strip shows.
   */
  private chooseHud(): void {
    const list = this.sim.list;
    const cands = this.bubbleCands;
    cands.length = 0;
    for (let i = 0; i < list.length; i++) {
      const a = list[i]!;
      a.textBubble = false;
      if (a.hidden || a.alpha < 0.5 || a.leaving || a.folding || !a.atSpot) continue;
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
    if (this.captionRoster !== this.sim.roster) {
      this.captionRoster = this.sim.roster;
      this.captionCands = this.sim.roster.map((e) => ({ id: e.agent.id, level: e.level }));
    }
    this.captionId = this.caption.pick(this.captionCands, this.sim.time);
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
      const v = resolveVisual(a, this.reduced, this.vis, this.focusMode, true);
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
      const v = resolveVisual(a, this.reduced, this.vis, this.focusMode, true);
      const st = hudStyleOf(a.level);
      styles[i] = st;
      texts[i] = clipUnits(levelLine(a.level, a.levelSnap, now, this.locale), budget);
      const box = measureHudBubble(ctx, texts[i]!, st, d, maxW, this.boxes[i]!);
      const cx = this.sx(Math.round(a.x));
      // needs-me bubbles bob like the pixel "!" they replace (not in reduced motion)
      const bob = a.level !== 'working' && !this.reduced && Math.floor(a.t / 300) % 2 === 1 ? d : 0;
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

    // --- "+N" chip (bottom left): amber when some of the folded agents need the user
    this.chipVisible = false;
    const hidden = this.sim.hiddenCount;
    if (hidden > 0) {
      const need = this.sim.hiddenNeedsMe;
      const maybe = this.sim.hiddenMaybe;
      const key = `${hidden}|${need}|${maybe}|${this.locale}`;
      if (key !== this.chipKey) {
        this.chipKey = key;
        const parts = [`+${hidden}`];
        if (need - maybe > 0) parts.push(S.foldedNeed(need - maybe));
        if (maybe > 0) parts.push(S.foldedMaybe(maybe));
        this.chipText = parts.join(' · ');
      }
      drawChip(ctx, this.chipText, this.sx(1), this.sy(WIDGET_ISLAND.h + 7), d, this.chip, need > 0, true);
      this.chipVisible = true;
    }
  }
}

// ------------------------------------------------------------------ (WP8) widget HUD

export function createEngine(opts: EngineOptions): OfficeEngine {
  return new Engine(opts);
}

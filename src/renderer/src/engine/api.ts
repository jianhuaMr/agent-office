/**
 * Office engine public API. Owned by the architect.
 * The engine is pure TS + Canvas 2D: no React, no Electron, no Node APIs.
 * UI (WP4) only talks to the engine through this file's types + `createOfficeEngine`
 * exported from `./index.ts`.
 */
import type { CollabBeatKind, CollabState } from '../../../shared/collab';
import type { AppearanceOverride, StaffDirectory } from '../../../shared/staff';
import type { AgentId, AgentSnapshot, DeliveryKind, Locale, OfficeStats } from '../../../shared/types';

export type SceneKind = 'office' | 'widget';

export interface EngineOptions {
  canvas: HTMLCanvasElement;
  scene: SceneKind;
  locale: Locale;
  /**
   * Scale in CSS px per world pixel. Office: any float, clamped to [min, 8] where min = the scale
   * at which the whole office fits or 1 device px per world px, whichever is smaller, but not
   * below 0.5 CSS px; within 3% of a whole number of *device* pixels it snaps to it (pixel
   * perfect, so 1.5 is exact on a 2x display); any other value is rendered "sharp bilinear"
   * (nearest-neighbour ×ceil(K), then a smoothed blit at K: uniform pixels, at most a 1 device
   * px soft edge). Widget: whole device pixels only. 'auto' fits the scene to the canvas (office
   * default): whole device pixels when that fills >= 85% of the fit, otherwise the fractional
   * fit (docs/tasks/FOLLOWUPS.md item 23).
   */
  scale?: number | 'auto';
  reducedMotion?: boolean;
  sound?: boolean;
  /** frame cap; default 30 (office) / 15 (widget) */
  maxFps?: number;
  /** fixed clock for deterministic screenshots/tests (epoch ms provider) */
  now?: () => number;
  /** deterministic RNG seed for idle behaviours (tests/screenshots) */
  seed?: number;
  /**
   * (WP8) focus mode: ambient life stops (no wandering, no idle gestures, no celebration hop,
   * typing at a slow 2-frame rate); only "needs me" agents (docs/WIDGET.md §6) keep moving.
   */
  focusMode?: boolean;
  /**
   * (v0.3.0) 'auto' scale: the share of the exact fit that whole device pixels must fill before
   * they are used (default 0.95, see core/fit.ts). 0 = always the largest whole number of device
   * pixels that fits (the board on a second display, docs/BOARD.md).
   */
  autoMinFill?: number;
  /** (v0.3.0) office scene: draw everyone's name tag, not only the hovered / selected one (board) */
  tagsAlways?: boolean;
  /**
   * (v0.3.0) false: the canvas gets no pointer, wheel or context-menu listeners at all (the
   * read-only board); default true
   */
  pointerInput?: boolean;
}

export interface EngineEvents {
  /** user clicked an agent (null = clicked empty space) */
  select: (id: AgentId | null) => void;
  /** user double-clicked an agent */
  activate: (id: AgentId) => void;
  hover: (id: AgentId | null) => void;
  /** widget scene: whether the pointer is over opaque content (for click-through) */
  pointerOverContent: (over: boolean) => void;
  /** right click (widget menu); id = agent under cursor or null */
  contextMenu: (id: AgentId | null, clientX: number, clientY: number) => void;
  /** (WP10) the user clicked the deliverable on an agent's desk (office or widget island) */
  openDelivery: (id: AgentId) => void;
  /** (WP11) the user clicked a department's name plate */
  openDepartment: (departmentId: string) => void;
  /** (WP12) the user clicked the desk of a person who is not in the office */
  openStaff: (staffId: string) => void;
}

export interface OfficeEngine {
  /** full current list (engine diffs internally; offline agents walk out and despawn) */
  setAgents(agents: AgentSnapshot[]): void;
  setStats(stats: OfficeStats): void;
  /**
   * (WP11/WP12) The staff directory (docs/OFFICE.md §6.3): department areas, name plates and
   * themes; each person's desk, wardrobe override, traits and desk items — including the desks
   * of people who are not in the office. Agents link to it through `AgentSnapshot.staffId`.
   */
  setStaff(dir: StaffDirectory): void;
  select(id: AgentId | null): void;
  /** pan the camera to the agent (office scene) */
  focus(id: AgentId): void;
  /** follow the agent with the camera until user pans */
  follow(id: AgentId | null): void;
  setLocale(locale: Locale): void;
  setOptions(opts: Partial<Pick<EngineOptions, 'reducedMotion' | 'sound' | 'maxFps' | 'scale' | 'focusMode'>>): void;
  /** call when the canvas' CSS size or devicePixelRatio changes */
  resize(): void;
  /** pause rendering (window hidden) / resume */
  setPaused(paused: boolean): void;
  on<E extends keyof EngineEvents>(event: E, cb: EngineEvents[E]): () => void;
  /** reset camera to fit the scene */
  resetView(): void;
  /**
   * (v0.3.0) The user's figure (docs/OFFICE.md §8.2): an ordinary staff figure at the desk the
   * floor plan reserves for "me", with a small name tag. null (default): no figure. Optional:
   * engines without it draw no figure for the user.
   */
  setMe?(me: MeView | null): void;
  /**
   * (v0.3.0) Act out a moment of the collaboration record (docs/OFFICE.md §8.3). A moment that
   * is not live never animates; a beat that does not fit the agent's state, or needs the user's
   * figure that is not there, is not played (the state alone is shown). Returns whether it plays.
   * A moment that is not live still leaves its end state, drawn at once without any walk (a
   * request still open: the colleague stands at the user's desk with it; a delivery: its copy
   * lies on the user's desk) — when the user's figure is not there yet, as soon as it is.
   */
  beat?(moment: OfficeBeat): boolean;
  /**
   * (v0.3.0) The collaboration record (`AgentsUpdate.collab`; the engine reads it through
   * `collabView` only): the wall screen's second line ("你不在时：…", "我 ↔ 花花", "刚完成：…") and
   * the "和你在做" note on the desk of a colleague the user works with. Optional; the widget gets
   * none (it shows states only).
   */
  setCollab?(state: CollabState | null): void;
  /** current scale in CSS px per world px, the unit `setOptions({ scale })` accepts (also after
   *  an 'auto' fit); any float (snapped as described at `EngineOptions.scale`). The UI zooms by
   *  multiplying it: `setOptions({ scale: getScale() * 1.2 })` (or `/ 1.2`); the engine clamps.
   *  The engine's own wheel zoom is ~10% per notch around the cursor. Hit-testing,
   *  `agentScreenRect` and focus/follow use the same scale. */
  getScale(): number;
  /** for tests: advance simulation by ms synchronously (no rAF) and render one frame */
  step(ms: number): void;
  /** screen-space bounding box of an agent in CSS px (for UI anchoring), or null */
  agentScreenRect(id: AgentId): { x: number; y: number; width: number; height: number } | null;
  destroy(): void;
}

export type CreateOfficeEngine = (opts: EngineOptions) => OfficeEngine;

/** (v0.3.0) the user's figure in the office (`OfficeEngine.setMe`) */
export interface MeView {
  /** the name tag: "我" unless the user chose a name — never the OS user name */
  name: string;
  /** look: appearance seed (default: a fixed one) and the wardrobe override */
  seed?: number;
  appearance?: AppearanceOverride;
  /** the computer is in use: the figure sits at the desk; false: the chair is empty */
  present: boolean;
  /** (v0.3.0) do-not-disturb is on: headphones on my figure (blue, never amber); optional */
  dnd?: boolean;
}

/**
 * (v0.3.0) A moment of the collaboration record the office can act out (`OfficeEngine.beat`):
 * - handover    — the user hands a task over: the user's figure walks to the colleague's desk and back
 * - asksMe      — a certain wait: the colleague brings the document (a question: the notebook) to
 *                 the user's desk and waits there
 * - approved    — allowed and run: the document gets its ✓ and the colleague carries it back
 * - notApproved — not run (never said whether denied or blocked): back empty-handed
 * - requestGone — the request is gone (session ended, interrupted): the grey document goes back
 * - longRun     — the request had no answer for a minute and may be running: back to the own
 *                 desk with the document marked "?" (docs/STATE-TABLE.md row wait.long)
 * - delivery    — a finished turn with verified files: the result goes to the user's desk (a copy
 *                 stays there), the colleague's own copy is put down at their desk
 */
export interface OfficeBeat {
  /** the record's own kind (src/shared/collab.ts): the office picks the script by it, never makes one */
  kind: CollabBeatKind;
  /** the colleague: an agent id */
  agentId: AgentId;
  /** false: history, a replay, after a gap — never acted out */
  live: boolean;
  /** asksMe: what is asked */
  reason?: 'permission' | 'question';
  /** (v0.3.0) delivery: the delivery's time (`Delivery.at`): only that delivery's copy goes to the user's desk */
  at?: number;
}

/**
 * Render an agent's pixel avatar (head + shoulders, facing the viewer) as a PNG data URL,
 * for use in UI lists/panels. Same deterministic appearance as in the office.
 * `scale` = integer upscale of the native pixel art (default 3).
 */
export type RenderAvatar = (
  seed: number,
  opts?: {
    kind?: import('../../../shared/types').AgentKind;
    scale?: number;
    colorHint?: number;
    /** (WP12) wardrobe override (the profile / wardrobe preview) */
    appearance?: AppearanceOverride;
  }
) => string;

/**
 * (WP8) Poses of a standalone figure, as the roster / pill widget forms draw them. They match the
 * office: the same character art, and the same pose for the same attention level
 * (`src/shared/attention.ts`): waiting / maybeWaiting -> 'raiseHand', error -> 'error',
 * delivered -> 'holdFile', working -> 'work' (or 'think' while the activity is thinking),
 * calm -> 'idle' (or 'sleep' while resting).
 * (WP9) unconfirmed -> 'idle' with `uncertain: true`: the idle look held still (no motion, no
 * mug), with a grey "?" marker — a still pose of its own without a new FigurePose value.
 */
export type FigurePose = 'work' | 'think' | 'raiseHand' | 'holdFile' | 'error' | 'idle' | 'sleep';

export interface FigureOptions {
  pose: FigurePose;
  /** animation clock in ms (the caller drives it; poses loop on their own period) */
  t: number;
  kind?: import('../../../shared/types').AgentKind;
  colorHint?: number;
  /** draw the pose's head marker ("!" / "?" / "×" / document / "zZ"); default true */
  marker?: boolean;
  /**
   * 'maybeWaiting' draws "?" instead of "!" on 'raiseHand'; (WP9) on 'idle' it means unconfirmed:
   * a still figure with a grey "?"
   */
  uncertain?: boolean;
  /** focus mode / reduced motion: hold a still frame except for 'raiseHand' */
  still?: boolean;
  /** (WP12) wardrobe override */
  appearance?: AppearanceOverride;
  /**
   * (WP10) draw this deliverable on the little desk in front of the figure (docs/OFFICE.md
   * §2.6: the roster card shows the person as they are, the deliverable in front of them)
   */
  deskItem?: DeliveryKind;
}

/**
 * Draw a figure (seated-at-a-tiny-desk bust: head, torso, arms, desk edge) into a 2D context at
 * device-pixel position (x, y) = top-left, upscaled by the integer `scale`, nearest neighbour.
 * Native size = `FIGURE_SIZE` world px (scaled box = FIGURE_SIZE × scale). Never throws.
 */
export type RenderFigure = (ctx: CanvasRenderingContext2D, seed: number, x: number, y: number, scale: number, opts: FigureOptions) => void;

/*
 * `./index.ts` must export:
 *   export const createOfficeEngine: CreateOfficeEngine
 *   export const renderAvatarDataUrl: RenderAvatar
 *   export const renderFigure: RenderFigure                       (WP8)
 *   export const FIGURE_SIZE: { width: number; height: number }   (WP8, native world px)
 *   export const APPEARANCE_CHOICES                                (WP12) the wardrobe's options:
 *     { hairStyle: readonly string[]; accessory: readonly string[]; hair / shirt / pants / shoes /
 *       accColor: readonly string[] (swatch colours, index = AppearanceOverride value) }
 */

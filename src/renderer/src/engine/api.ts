/**
 * Office engine public API. Owned by the architect.
 * The engine is pure TS + Canvas 2D: no React, no Electron, no Node APIs.
 * UI (WP4) only talks to the engine through this file's types + `createOfficeEngine`
 * exported from `./index.ts`.
 */
import type { AgentId, AgentSnapshot, Locale, OfficeStats } from '../../../shared/types';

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
}

export interface OfficeEngine {
  /** full current list (engine diffs internally; offline agents walk out and despawn) */
  setAgents(agents: AgentSnapshot[]): void;
  setStats(stats: OfficeStats): void;
  select(id: AgentId | null): void;
  /** pan the camera to the agent (office scene) */
  focus(id: AgentId): void;
  /** follow the agent with the camera until user pans */
  follow(id: AgentId | null): void;
  setLocale(locale: Locale): void;
  setOptions(opts: Partial<Pick<EngineOptions, 'reducedMotion' | 'sound' | 'maxFps' | 'scale'>>): void;
  /** call when the canvas' CSS size or devicePixelRatio changes */
  resize(): void;
  /** pause rendering (window hidden) / resume */
  setPaused(paused: boolean): void;
  on<E extends keyof EngineEvents>(event: E, cb: EngineEvents[E]): () => void;
  /** reset camera to fit the scene */
  resetView(): void;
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

/**
 * Render an agent's pixel avatar (head + shoulders, facing the viewer) as a PNG data URL,
 * for use in UI lists/panels. Same deterministic appearance as in the office.
 * `scale` = integer upscale of the native pixel art (default 3).
 */
export type RenderAvatar = (
  seed: number,
  opts?: { kind?: import('../../../shared/types').AgentKind; scale?: number; colorHint?: number }
) => string;

/*
 * `./index.ts` must export:
 *   export const createOfficeEngine: CreateOfficeEngine
 *   export const renderAvatarDataUrl: RenderAvatar
 */

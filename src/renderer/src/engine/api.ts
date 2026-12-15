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
   * Scale in CSS px per world pixel. A number is snapped to a whole number of *device* pixels
   * (so 1.5 is pixel-perfect on a 2x display). 'auto' fits the scene to the canvas (office
   * default): whole device pixels when that fills >= 85% of the fit, otherwise a fractional
   * nearest-neighbour fill (docs/tasks/FOLLOWUPS.md item 23).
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
  /** current scale in the unit `setOptions({ scale })` accepts (also after 'auto' fit); may be
   *  fractional (HiDPI, or an 'auto' fill). The UI zooms by one device pixel per step:
   *  `setOptions({ scale: (Math.round(getScale() * devicePixelRatio) + dir) / devicePixelRatio })` */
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

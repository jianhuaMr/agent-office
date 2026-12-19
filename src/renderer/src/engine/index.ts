/**
 * Pixel office engine entry point (contract: ./api.ts).
 *   createOfficeEngine — the office / widget scene on a canvas
 *   renderAvatarDataUrl — head-and-shoulders portrait PNG for UI lists
 *   renderFigure / FIGURE_SIZE — (WP8) posed seated figure for the roster / pill widget forms
 */
import type { AgentKind } from '../../../shared/types';
import type { CreateOfficeEngine, RenderAvatar, RenderFigure } from './api';
import { appearanceFor, overrideKey } from './core/appearance';
import { ACCENTS } from './core/palette';
import { Engine } from './engine';
import { composePortrait } from './render/characters';
import { drawFigure, FIGURE_H, FIGURE_W } from './render/figure';
import { ctxOf, makeCanvas } from './render/pixbuf';

export const createOfficeEngine: CreateOfficeEngine = (opts) => new Engine(opts);
/** (v0.3.0) the seed my figure is drawn from (Settings → 我 previews the wardrobe on it) */
export { ME_SEED } from './sim/presence';

const avatarCache = new Map<string, string>();

/** portrait crop inside the 16×26 character frame (head + shoulders) */
const CROP = { x: 0, y: 0, w: 16, h: 20, pad: 1 } as const;

export const renderAvatarDataUrl: RenderAvatar = (seed, opts = {}) => {
  const kind: AgentKind = opts.kind ?? 'main';
  const scale = Math.max(1, Math.min(16, Math.round(opts.scale ?? 3)));
  const key = `${seed >>> 0}|${kind}|${scale}|${opts.colorHint ?? ''}|${overrideKey(opts.appearance)}`;
  const hit = avatarCache.get(key);
  if (hit) return hit;
  const app = appearanceFor(seed >>> 0, kind, opts.appearance, opts.colorHint);
  const accent = (opts.colorHint ?? seed >>> 0) % ACCENTS.length;
  const src = composePortrait(app, accent).toCanvas();
  const P = CROP.pad;
  const out = makeCanvas((CROP.w + 2 * P) * scale, (CROP.h + P) * scale);
  const g = ctxOf(out);
  g.imageSmoothingEnabled = false;
  g.drawImage(src, CROP.x, CROP.y, CROP.w, CROP.h, P * scale, P * scale, CROP.w * scale, CROP.h * scale);
  const url = out.toDataURL('image/png');
  if (avatarCache.size > 500) avatarCache.clear();
  avatarCache.set(key, url);
  return url;
};

/** (WP8) native size of a `renderFigure` box (world px): seated bust + desk edge + head marker */
export const FIGURE_SIZE = { width: FIGURE_W, height: FIGURE_H } as const;

/**
 * (WP8) A posed, animated figure for the roster / pill widget forms (render/figure.ts). Same art
 * and poses as the office; frames are cached. Never throws (e.g. no DOM in a test runner).
 */
export const renderFigure: RenderFigure = (ctx, seed, x, y, scale, opts) => {
  try {
    drawFigure(ctx, seed, x, y, scale, opts);
  } catch {
    /* never throws */
  }
};

export { APPEARANCE_CHOICES } from './core/appearance';
export type { FigurePose, FigureOptions, RenderFigure } from './api';
export type { OfficeEngine, EngineOptions, EngineEvents, CreateOfficeEngine, RenderAvatar, SceneKind } from './api';

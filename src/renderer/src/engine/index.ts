/**
 * Pixel office engine entry point (contract: ./api.ts).
 *   createOfficeEngine — the office / widget scene on a canvas
 *   renderAvatarDataUrl — head-and-shoulders portrait PNG for UI lists
 */
import type { AgentKind } from '../../../shared/types';
import type { CreateOfficeEngine, RenderAvatar, RenderFigure } from './api';
import { appearanceFromSeed } from './core/appearance';
import { ACCENTS } from './core/palette';
import { Engine } from './engine';
import { composePortrait } from './render/characters';
import { ctxOf, makeCanvas } from './render/pixbuf';

export const createOfficeEngine: CreateOfficeEngine = (opts) => new Engine(opts);

const avatarCache = new Map<string, string>();

/** portrait crop inside the 16×26 character frame (head + shoulders) */
const CROP = { x: 0, y: 0, w: 16, h: 20, pad: 1 } as const;

export const renderAvatarDataUrl: RenderAvatar = (seed, opts = {}) => {
  const kind: AgentKind = opts.kind ?? 'main';
  const scale = Math.max(1, Math.min(16, Math.round(opts.scale ?? 3)));
  const key = `${seed >>> 0}|${kind}|${scale}|${opts.colorHint ?? ''}`;
  const hit = avatarCache.get(key);
  if (hit) return hit;
  const app = appearanceFromSeed(seed >>> 0, kind, opts.colorHint);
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

/** (WP8) native size of a `renderFigure` box in world px. Placeholder until WP8b. */
export const FIGURE_SIZE = { width: 18, height: 22 } as const;

const figureCache = new Map<string, HTMLCanvasElement>();

/**
 * (WP8) Placeholder: draws the portrait without a pose so the roster / pill UI can be built in
 * parallel. WP8b replaces it with the posed, animated figure (contract: api.ts `RenderFigure`).
 */
export const renderFigure: RenderFigure = (ctx, seed, x, y, scale, opts) => {
  try {
    const kind: AgentKind = opts.kind ?? 'main';
    const key = `${seed >>> 0}|${kind}|${opts.colorHint ?? ''}`;
    let src = figureCache.get(key);
    if (!src) {
      const app = appearanceFromSeed(seed >>> 0, kind, opts.colorHint);
      const accent = (opts.colorHint ?? seed >>> 0) % ACCENTS.length;
      src = composePortrait(app, accent).toCanvas();
      if (figureCache.size > 200) figureCache.clear();
      figureCache.set(key, src);
    }
    const s = Math.max(1, Math.round(scale));
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(src, CROP.x, CROP.y, CROP.w, CROP.h, x + 1 * s, y + 2 * s, CROP.w * s, CROP.h * s);
  } catch {
    /* never throws */
  }
};

export type { FigurePose, FigureOptions, RenderFigure } from './api';
export type { OfficeEngine, EngineOptions, EngineEvents, CreateOfficeEngine, RenderAvatar, SceneKind } from './api';

/**
 * (WP8) Standalone posed figures for the roster / pill widget forms (contract: api.ts
 * `RenderFigure`): a seated bust behind a tiny desk, in the same character art and with the same
 * pose per attention level as the office and the mini office, plus a compact head marker.
 *
 *   box (FIGURE_SIZE, native px):   24 × 28
 *   character frame (16 × 26) at (4, 3), clipped below its row 20 (seated behind the desk)
 *   desk edge: rows 21..27          marker (7 × 8): top right (17, 0), above the raised hand
 *
 * Composition is pure (`composeFigure` → PixBuf); frames are baked once per look / pose / frame
 * into small canvases and then drawn with one nearest-neighbour drawImage, so the DOM side can
 * draw 20 figures at 4–6 fps for next to nothing.
 */
import type { AgentKind } from '../../../../shared/types';
import type { FigureOptions, FigurePose } from '../api';
import { appearanceFor, overrideKey, type Appearance } from '../core/appearance';
import { ACCENTS, PAL } from '../core/palette';
import type { Pose } from '../sim/director';
import { animFor, characterColors, composeFrame, frameIndex, frozen, quietTyping, type AnimDef } from './characters';
import { stampMarker, type FigureMarker } from './icons';
import { packKeys, PixBuf } from './pixbuf';

export const FIGURE_W = 24;
export const FIGURE_H = 28;
const CHAR_X = 4;
const CHAR_Y = 3;
const MARKER_X = 17;

/** figure pose → the seated (behind a desk) animation of the office / mini office */
const POSE_ANIM: Record<FigurePose, Pose> = {
  work: 'type',
  think: 'think',
  raiseHand: 'raiseHand',
  holdFile: 'holdFile',
  error: 'error',
  idle: 'idle',
  sleep: 'sleep'
};

export function figureAnim(pose: FigurePose, uncertain: boolean): AnimDef {
  if (pose === 'raiseHand' && uncertain) return animFor('deskBehind', 'down', 'raiseHalf');
  // (WP9) unconfirmed: sits still (the idle look, frozen)
  if (pose === 'idle' && uncertain) return frozen(animFor('deskBehind', 'down', 'idle'));
  const a = animFor('deskBehind', 'down', POSE_ANIM[pose] ?? 'idle');
  return pose === 'work' ? quietTyping(a, false) : a;
}

export function figureMarker(pose: FigurePose, uncertain: boolean): FigureMarker | null {
  switch (pose) {
    case 'raiseHand':
      return uncertain ? 'question' : 'exclaim';
    case 'error':
      return 'cross';
    case 'holdFile':
      return 'file';
    case 'sleep':
      return 'zz';
    case 'idle':
      return uncertain ? 'unknown' : null;
    default:
      return null;
  }
}

/** what changes between baked frames of a figure: body frame + marker / sweat phase */
export interface FigureFrame {
  fi: number;
  /** 0/1 marker bob (raised hand), 0..2 rising zZ, 0..4 falling sweat drop */
  phase: number;
}

export function figureFrame(opts: FigureOptions): FigureFrame {
  const uncertain = opts.uncertain === true;
  const anim = figureAnim(opts.pose, uncertain);
  const t = Number.isFinite(opts.t) ? Math.max(0, opts.t) : 0;
  // still (focus / reduced motion): hold the first frame — except a raised hand, which needs me
  const moving = !opts.still || opts.pose === 'raiseHand';
  if (!moving) return { fi: 0, phase: 0 };
  const fi = frameIndex(anim, t);
  let phase = 0;
  if (opts.pose === 'raiseHand') phase = Math.floor(t / (uncertain ? 520 : 300)) % 2;
  else if (opts.pose === 'sleep') phase = Math.floor(t / 700) % 3;
  else if (opts.pose === 'error') phase = Math.floor(t / 160) % 5;
  return { fi, phase };
}

const DESK = {
  o: PAL.ink,
  s: '#e9bf86',
  S: '#f6d9a8',
  e: '#c4844f',
  f: '#a86a3f',
  F: '#7a4a33',
  k: PAL.grey1,
  K: PAL.grey2,
  m: PAL.cream2,
  M: PAL.wood2
};

/** compose one figure frame (pure; no DOM) */
export function composeFigure(app: Appearance, accent: number, opts: FigureOptions, fr: FigureFrame = figureFrame(opts)): PixBuf {
  const uncertain = opts.uncertain === true;
  const anim = figureAnim(opts.pose, uncertain);
  const frame = anim.frames[fr.fi] ?? anim.frames[0]!;
  const col = characterColors(app, accent);
  const ch = composeFrame(app, frame, false, col);
  const out = new PixBuf(FIGURE_W, FIGURE_H);
  const desk = packKeys(DESK);
  // desk: top outline, surface, edge, front, bottom outline
  out.stamp(
    [21, ['.oooooooooooooooooooooo.', 'osSSSSSSSSSSSSSSSSSSSSso', 'osssssssssssssssssssssso', 'oeeeeeeeeeeeeeeeeeeeeeeo', 'offffffffffffffffffffffo', 'oFFFFFFFFFFFFFFFFFFFFFFo', '.oooooooooooooooooooooo.']],
    desk,
    0,
    0,
    false,
    FIGURE_W
  );
  if (opts.pose === 'work' || opts.pose === 'think') out.stamp([22, ['.........okKKKKko.......']], desk, 0, 0, false, FIGURE_W);
  if (opts.pose === 'idle' && !uncertain) out.stamp([18, ['..................omo...', '..................omMo..', '..................omo...']], desk, 0, 0, false, FIGURE_W);
  // the character (already clipped below its row 20)
  for (let y = 0; y < ch.h; y++) {
    for (let x = 0; x < ch.w; x++) {
      const c = ch.get(x, y);
      if (c !== 0) out.set(x + CHAR_X, y + CHAR_Y, c);
    }
  }
  if (opts.pose === 'error') {
    // a sweat drop sliding down beside the head
    const sweat = packKeys({ o: PAL.blue, s: PAL.sky1, S: PAL.sky });
    out.stamp([0, ['.o.', 'oso', 'oSo', '.o.']], sweat, 2, 6 + Math.min(3, fr.phase), false, FIGURE_W);
  }
  if (opts.marker !== false) {
    const m = figureMarker(opts.pose, uncertain);
    if (m) stampMarker(out, m, MARKER_X, m === 'zz' ? Math.max(0, 1 - fr.phase) : fr.phase === 1 ? 1 : 0);
  }
  return out;
}

// ------------------------------------------------------------------ cached drawing

const looks = new Map<string, { app: Appearance; accent: number }>();
const baked = new Map<string, HTMLCanvasElement>();

function lookOf(seed: number, kind: AgentKind, colorHint: number | undefined, override: FigureOptions['appearance']): { app: Appearance; accent: number } {
  const key = `${seed}|${kind}|${colorHint ?? ''}|${overrideKey(override)}`;
  let l = looks.get(key);
  if (!l) {
    l = { app: appearanceFor(seed, kind, override, colorHint), accent: (colorHint ?? seed) % ACCENTS.length };
    if (looks.size > 300) looks.clear();
    looks.set(key, l);
  }
  return l;
}

/** a baked native-size frame (cached) */
export function figureCanvas(seed: number, opts: FigureOptions): HTMLCanvasElement {
  const s = seed >>> 0;
  const kind: AgentKind = opts.kind ?? 'main';
  const fr = figureFrame(opts);
  const key = `${s}|${kind}|${opts.colorHint ?? ''}|${overrideKey(opts.appearance)}|${opts.deskItem ?? ''}|${opts.pose}|${opts.uncertain ? 1 : 0}|${opts.marker === false ? 0 : 1}|${fr.fi}|${fr.phase}`;
  let c = baked.get(key);
  if (!c) {
    const l = lookOf(s, kind, opts.colorHint, opts.appearance);
    c = composeFigure(l.app, l.accent, opts, fr).toCanvas();
    if (baked.size > 1500) baked.clear();
    baked.set(key, c);
  }
  return c;
}

export function drawFigure(ctx: CanvasRenderingContext2D, seed: number, x: number, y: number, scale: number, opts: FigureOptions): void {
  const k = Math.max(1, Math.round(Number.isFinite(scale) ? scale : 1));
  const img = figureCanvas(seed, opts);
  const smooth = ctx.imageSmoothingEnabled;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, Math.round(x), Math.round(y), FIGURE_W * k, FIGURE_H * k);
  ctx.imageSmoothingEnabled = smooth;
}

/**
 * Screen-space overlay drawn after the pixel blit (device pixels, identity transform):
 * name tags, speech bubbles, pod plate text, whiteboard text and the widget "+N" chip.
 * System font so CJK stays crisp; pixel-style frames (notched corners, hard shadow).
 * Text measurement / ellipsizing is cached so steady frames do not allocate.
 */
import type { AgentStatus } from '../../../../shared/types';
import { LEGEND_COLOR, LEGEND_INK } from '../../../../shared/legend';
import { PAL } from '../core/palette';

export const FONT_STACK = '"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",system-ui,sans-serif';

/** name-tag status dot (WP9: the shared legend, src/shared/legend.ts) */
export const STATUS_COLOR: Record<AgentStatus, string> = {
  working: LEGEND_COLOR.working,
  waiting: LEGEND_COLOR.waiting,
  done: LEGEND_COLOR.delivered,
  idle: LEGEND_COLOR.calm,
  resting: LEGEND_COLOR.calm,
  error: LEGEND_COLOR.error,
  offline: '#8a8296'
};

const fonts = new Map<number, string>();
export function font(px: number, bold: boolean): string {
  const key = Math.round(px) * 2 + (bold ? 1 : 0);
  let f = fonts.get(key);
  if (!f) {
    f = `${bold ? 700 : 400} ${Math.round(px)}px ${FONT_STACK}`;
    fonts.set(key, f);
  }
  return f;
}

const widths = new Map<string, Map<string, number>>();
export function textWidth(ctx: CanvasRenderingContext2D, f: string, text: string): number {
  let m = widths.get(f);
  if (!m) {
    m = new Map();
    widths.set(f, m);
  }
  let w = m.get(text);
  if (w === undefined) {
    ctx.font = f;
    w = ctx.measureText(text).width;
    if (m.size > 800) m.clear();
    m.set(text, w);
  }
  return w;
}

const fits = new Map<string, Map<number, Map<string, string>>>();
/** ellipsize `text` to at most `maxW` px (cached per font / width / text) */
export function fitText(ctx: CanvasRenderingContext2D, f: string, text: string, maxW: number): string {
  const mw = Math.floor(maxW);
  let byW = fits.get(f);
  if (!byW) {
    byW = new Map();
    fits.set(f, byW);
  }
  let m = byW.get(mw);
  if (!m) {
    m = new Map();
    byW.set(mw, m);
  }
  let out = m.get(text);
  if (out === undefined) {
    if (textWidth(ctx, f, text) <= mw) out = text;
    else {
      const chars = Array.from(text);
      let lo = 0;
      let hi = chars.length;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (textWidth(ctx, f, chars.slice(0, mid).join('') + '…') <= mw) lo = mid;
        else hi = mid - 1;
      }
      out = chars.slice(0, lo).join('').trimEnd() + '…';
    }
    if (m.size > 400) m.clear();
    m.set(text, out);
  }
  return out;
}

/** notched pixel box with a hard drop shadow */
export function pixelBox(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, u: number, border: string, fill: string, shadow = true): void {
  x = Math.round(x);
  y = Math.round(y);
  w = Math.round(w);
  h = Math.round(h);
  if (shadow) {
    ctx.fillStyle = 'rgba(30,18,32,0.35)';
    ctx.fillRect(x + u, y + h, w - 2 * u, u);
    ctx.fillRect(x + w - u, y + 2 * u, u, h - 2 * u);
  }
  ctx.fillStyle = border;
  ctx.fillRect(x + u, y, w - 2 * u, h);
  ctx.fillRect(x, y + u, w, h - 2 * u);
  ctx.fillStyle = fill;
  ctx.fillRect(x + u, y + u, w - 2 * u, h - 2 * u);
}

/** small downward tail centred at cx, starting at y (box bottom) */
function tail(ctx: CanvasRenderingContext2D, cx: number, y: number, u: number, border: string, fill: string): void {
  cx = Math.round(cx);
  ctx.fillStyle = border;
  ctx.fillRect(cx - 3 * u, y - u, 6 * u, u);
  ctx.fillRect(cx - 2 * u, y, 4 * u, u);
  ctx.fillRect(cx - u, y + u, 2 * u, u);
  ctx.fillStyle = fill;
  ctx.fillRect(cx - 2 * u, y - u, 4 * u, u);
  ctx.fillRect(cx - u, y, 2 * u, u);
}

export interface TagText {
  name: string;
  detail: string;
  status: AgentStatus;
  /** (WP9) dot colour override (unconfirmed: grey) */
  dot?: string;
}

/**
 * Name tag centred on cx whose tail tip ends at `bottom`. Returns the top y (for stacking).
 * d = devicePixelRatio (all sizes are CSS px × d).
 */
export function drawNameTag(ctx: CanvasRenderingContext2D, cx: number, bottom: number, t: TagText, d: number): number {
  const u = Math.max(1, Math.round(d * 1.5));
  const f1 = font(12.5 * d, true);
  const f2 = font(11.5 * d, false);
  const maxW = 280 * d;
  const name = fitText(ctx, f1, t.name, maxW - 14 * d);
  const detail = t.detail ? fitText(ctx, f2, t.detail, maxW) : '';
  const w1 = textWidth(ctx, f1, name) + 12 * d;
  const w2 = detail ? textWidth(ctx, f2, detail) : 0;
  const padX = 7 * d;
  const w = Math.ceil(Math.max(w1, w2) + padX * 2);
  const h = Math.round((detail ? 36 : 21) * d);
  const x = Math.round(cx - w / 2);
  const y = Math.round(bottom - 3 * u - h);
  pixelBox(ctx, x, y, w, h, u, PAL.ink, '#3b2a3f');
  tail(ctx, cx, y + h, u, PAL.ink, '#3b2a3f');
  // status dot
  const ds = Math.round(7 * d);
  ctx.fillStyle = t.dot ?? STATUS_COLOR[t.status];
  ctx.fillRect(x + padX, y + Math.round(7 * d), ds, ds);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.font = f1;
  ctx.fillStyle = '#fffaf0';
  ctx.fillText(name, x + padX + 12 * d, y + Math.round(11 * d));
  if (detail) {
    ctx.font = f2;
    ctx.fillStyle = '#c9e6cf';
    ctx.fillText(detail, x + padX, y + Math.round(26.5 * d));
  }
  return y;
}

/** speech bubble with the tail tip at (cx, bottom). Returns the top y. */
export function drawSpeech(ctx: CanvasRenderingContext2D, cx: number, bottom: number, text: string, d: number, alpha = 1): number {
  const u = Math.max(1, Math.round(d * 1.5));
  const f = font(12 * d, false);
  const s = fitText(ctx, f, text, 230 * d);
  const padX = 7 * d;
  const w = Math.ceil(textWidth(ctx, f, s) + padX * 2);
  const h = Math.round(22 * d);
  const x = Math.round(cx - w / 2);
  const y = Math.round(bottom - 3 * u - h);
  ctx.globalAlpha = alpha;
  pixelBox(ctx, x, y, w, h, u, PAL.ink, '#fffaf0');
  tail(ctx, cx, y + h, u, PAL.ink, '#fffaf0');
  ctx.font = f;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = PAL.ink;
  ctx.fillText(s, x + padX, y + h / 2 + 0.5 * d);
  ctx.globalAlpha = 1;
  return y;
}

/** centred single-line label clipped to a box (pod plates, whiteboard) */
export function drawLabel(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, w: number, h: number, px: number, color: string, bold: boolean, align: 'center' | 'left' = 'center'): void {
  const f = font(px, bold);
  const s = fitText(ctx, f, text, w);
  ctx.font = f;
  ctx.textBaseline = 'middle';
  ctx.textAlign = align;
  ctx.fillStyle = color;
  ctx.fillText(s, align === 'center' ? Math.round(x + w / 2) : Math.round(x), Math.round(y + h / 2 + px * 0.05));
}

/**
 * "+N" chip; anchor = (left or right edge, bottom). `hot` = some of the folded agents need the
 * user (amber), else a quiet cream chip. Returns [x, y, w, h].
 */
export function drawChip(ctx: CanvasRenderingContext2D, text: string, edge: number, bottom: number, d: number, out: Float32Array, hot = true, anchorLeft = false): Float32Array {
  const u = Math.max(1, Math.round(d));
  const f = font(11 * d, true);
  const w = Math.ceil(textWidth(ctx, f, text) + 12 * d);
  const h = Math.round(18 * d);
  const x = Math.round(anchorLeft ? edge : edge - w);
  const y = Math.round(bottom - h);
  pixelBox(ctx, x, y, w, h, u, PAL.ink, hot ? PAL.yellow : PAL.cream2);
  ctx.fillStyle = hot ? PAL.yellow1 : PAL.white;
  ctx.fillRect(x + 2 * u, y + u, w - 4 * u, u);
  ctx.font = f;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillStyle = PAL.ink;
  ctx.fillText(text, x + w / 2, y + h / 2 + 0.5 * d);
  out[0] = x;
  out[1] = y;
  out[2] = w;
  out[3] = h;
  return out;
}

// ------------------------------------------------------------------ (WP8) widget HUD

/** look of a widget bubble / caption / badge by attention level */
export interface HudStyle {
  fill: string;
  text: string;
  /** marker cell: glyph + its colours ('' = no marker cell) */
  glyph: '' | '!' | '?' | '×' | 'doc' | 'live';
  glyphFill: string;
  glyphInk: string;
}

export const HUD_STYLE = {
  waiting: { fill: LEGEND_COLOR.waiting, text: LEGEND_INK.waiting, glyph: '!', glyphFill: PAL.ink, glyphInk: LEGEND_COLOR.waiting },
  maybeWaiting: { fill: LEGEND_COLOR.maybeWaiting, text: LEGEND_INK.maybeWaiting, glyph: '?', glyphFill: PAL.ink, glyphInk: LEGEND_COLOR.maybeWaiting },
  error: { fill: LEGEND_COLOR.error, text: LEGEND_INK.error, glyph: '×', glyphFill: PAL.ink, glyphInk: '#ff8a97' },
  delivered: { fill: LEGEND_COLOR.delivered, text: LEGEND_INK.delivered, glyph: 'doc', glyphFill: PAL.ink, glyphInk: LEGEND_COLOR.delivered },
  /** (WP9) grey "?" — we cannot confirm it is still working (no raised hand, no amber) */
  unconfirmed: { fill: LEGEND_COLOR.unconfirmed, text: LEGEND_INK.unconfirmed, glyph: '?', glyphFill: PAL.ink, glyphInk: '#d4d2de' },
  working: { fill: '#fffaf0', text: PAL.ink, glyph: '', glyphFill: '', glyphInk: '' },
  /** caption strip while it rotates through working agents */
  strip: { fill: '#3b2a3f', text: '#f4ead8', glyph: 'live', glyphFill: '#3b2a3f', glyphInk: LEGEND_COLOR.working },
  quiet: { fill: '#3b2a3f', text: '#b9a7c9', glyph: '', glyphFill: '', glyphInk: '' }
} as const satisfies Record<string, HudStyle>;

/** a small document glyph (ink outline, white sheet) centred at (cx, cy), size ≈ 8 × 10 CSS px */
function docGlyph(ctx: CanvasRenderingContext2D, cx: number, cy: number, d: number, ink: string): void {
  const u = Math.max(1, Math.round(d));
  const w = 7 * u;
  const h = 9 * u;
  const x = Math.round(cx - w / 2);
  const y = Math.round(cy - h / 2);
  ctx.fillStyle = ink;
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = '#fffaf0';
  ctx.fillRect(x + u, y + u, w - 2 * u, h - 2 * u);
  ctx.fillStyle = ink;
  ctx.fillRect(x + 2 * u, y + 3 * u, w - 4 * u, u);
  ctx.fillRect(x + 2 * u, y + 5 * u, w - 4 * u, u);
}

/** marker cell (square, glyph-coloured on dark) at (x, y) of size s; returns its width */
function markerCell(ctx: CanvasRenderingContext2D, st: HudStyle, x: number, y: number, s: number, d: number): number {
  if (!st.glyph) return 0;
  if (st.glyph === 'live') {
    // a small "on air" dot
    const r = Math.round(3 * d);
    ctx.fillStyle = st.glyphInk;
    ctx.fillRect(Math.round(x + s / 2 - r), Math.round(y + s / 2 - r), 2 * r, 2 * r);
    return s;
  }
  ctx.fillStyle = st.glyphFill;
  ctx.fillRect(Math.round(x), Math.round(y), Math.round(s), Math.round(s));
  if (st.glyph === 'doc') docGlyph(ctx, x + s / 2, y + s / 2, d * 0.85, PAL.ink);
  else {
    ctx.font = font(s * 0.78, true);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = st.glyphInk;
    ctx.fillText(st.glyph, Math.round(x + s / 2), Math.round(y + s / 2 + 0.5 * d));
  }
  return s;
}

export interface BubbleBox {
  /** fitted text */
  text: string;
  w: number;
  h: number;
}

/** measure a widget bubble (text fitted to `maxW` device px incl. padding and marker cell) */
export function measureHudBubble(ctx: CanvasRenderingContext2D, text: string, st: HudStyle, d: number, maxW: number, out: BubbleBox): BubbleBox {
  const f = font(10.5 * d, st.glyph !== '');
  const h = Math.round(17 * d);
  const cell = st.glyph ? h : 0;
  const pad = 6 * d;
  const s = fitText(ctx, f, text, Math.max(10 * d, maxW - pad * 2 - cell));
  out.text = s;
  out.w = Math.ceil(textWidth(ctx, f, s) + pad * 2 + cell);
  out.h = h;
  return out;
}

/** paint a measured widget bubble with its box at (x, y) and the tail tip at (cx, y + h + 3u) */
export function paintHudBubble(ctx: CanvasRenderingContext2D, b: BubbleBox, st: HudStyle, x: number, y: number, cx: number, d: number): void {
  const u = Math.max(1, Math.round(d * 1.5));
  const ui = Math.max(1, Math.round(d));
  x = Math.round(x);
  y = Math.round(y);
  pixelBox(ctx, x, y, b.w, b.h, ui, PAL.ink, st.fill);
  // tail (clamped inside the box)
  const tx = Math.min(x + b.w - 4 * u, Math.max(x + 4 * u, cx));
  ctx.fillStyle = PAL.ink;
  ctx.fillRect(tx - 2 * u, y + b.h - ui, 4 * u, ui);
  ctx.fillRect(tx - u, y + b.h, 2 * u, 2 * u);
  ctx.fillStyle = st.fill;
  ctx.fillRect(tx - u, y + b.h - ui, 2 * u, ui);
  ctx.fillRect(Math.round(tx - u / 2), y + b.h, Math.max(1, Math.round(u)), u);
  const cell = st.glyph ? b.h : 0;
  if (cell) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x + ui, y + ui, cell - ui, b.h - 2 * ui);
    ctx.clip();
    markerCell(ctx, st, x + ui, y + ui, b.h - 2 * ui, d);
    ctx.restore();
  }
  ctx.font = font(10.5 * d, st.glyph !== '');
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = st.text;
  ctx.fillText(b.text, x + cell + 6 * d, y + b.h / 2 + 0.5 * d);
}

/**
 * The caption strip under the island: [marker] name + text, one line, ellipsized (no marquee).
 * (x, y, w, h) in device px.
 */
export function drawStrip(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, name: string, text: string, st: HudStyle, d: number): void {
  const u = Math.max(1, Math.round(d));
  pixelBox(ctx, x, y, w, h, u, PAL.ink, st.fill, false);
  ctx.fillStyle = 'rgba(255,255,255,0.12)';
  ctx.fillRect(Math.round(x + 2 * u), Math.round(y + u), Math.round(w - 4 * u), u);
  const cellS = h - 2 * u;
  const cell = markerCell(ctx, st, x + u, y + u, cellS, d);
  let cx = x + u + (cell ? cell + 5 * d : 8 * d);
  const right = x + w - 8 * d;
  const fb = font(11 * d, true);
  const fr = font(11 * d, false);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const cy = Math.round(y + h / 2 + 0.5 * d);
  if (name) {
    const n = fitText(ctx, fb, name, Math.max(20 * d, (right - cx) * 0.45));
    ctx.font = fb;
    ctx.fillStyle = st === HUD_STYLE.strip ? LEGEND_COLOR.working : st.text;
    ctx.fillText(n, cx, cy);
    cx += textWidth(ctx, fb, n);
  }
  if (text) {
    const t = fitText(ctx, fr, text, Math.max(10 * d, right - cx));
    ctx.font = fr;
    ctx.fillStyle = st.text;
    ctx.fillText(t, cx, cy);
  }
}

/** a count badge ([marker] n) with its top-right corner at (right, top); returns [x, y, w, h] */
export function drawBadge(ctx: CanvasRenderingContext2D, n: number, st: HudStyle, right: number, top: number, d: number, out: Float32Array): Float32Array {
  const u = Math.max(1, Math.round(d));
  const f = font(11 * d, true);
  const label = n > 99 ? '99+' : String(n);
  const h = Math.round(16 * d);
  const cell = h - 2 * u;
  const w = Math.ceil(cell + textWidth(ctx, f, label) + 8 * d);
  const x = Math.round(right - w);
  const y = Math.round(top);
  pixelBox(ctx, x, y, w, h, u, PAL.ink, st.fill);
  markerCell(ctx, st, x + u, y + u, cell, d);
  ctx.font = f;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = st.text;
  ctx.fillText(label, x + u + cell + 3 * d, y + h / 2 + 0.5 * d);
  out[0] = x;
  out[1] = y;
  out[2] = w;
  out[3] = h;
  return out;
}

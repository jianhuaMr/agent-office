/**
 * Screen-space overlay drawn after the pixel blit (device pixels, identity transform):
 * name tags, speech bubbles, pod plate text, whiteboard text and the widget "+N" chip.
 * System font so CJK stays crisp; pixel-style frames (notched corners, hard shadow).
 * Text measurement / ellipsizing is cached so steady frames do not allocate.
 */
import type { AgentStatus } from '../../../../shared/types';
import { PAL } from '../core/palette';

export const FONT_STACK = '"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",system-ui,sans-serif';

export const STATUS_COLOR: Record<AgentStatus, string> = {
  working: '#4ad6c4',
  waiting: '#ffd23f',
  done: '#8be37a',
  idle: '#ff9e4a',
  resting: '#9b8cff',
  error: '#ff5d73',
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
  ctx.fillStyle = STATUS_COLOR[t.status];
  ctx.fillRect(x + padX, y + Math.round(7 * d), ds, ds);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.font = f1;
  ctx.fillStyle = '#fffaf0';
  ctx.fillText(name, x + padX + 12 * d, y + Math.round(11 * d));
  if (detail) {
    ctx.font = f2;
    ctx.fillStyle = '#9fe6d6';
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

/** "+N" chip; (right, bottom) = anchor corner. Returns [x, y, w, h]. */
export function drawChip(ctx: CanvasRenderingContext2D, text: string, right: number, bottom: number, d: number, out: Float32Array): Float32Array {
  const u = Math.max(1, Math.round(d));
  const f = font(11 * d, true);
  const w = Math.ceil(textWidth(ctx, f, text) + 12 * d);
  const h = Math.round(18 * d);
  const x = Math.round(right - w);
  const y = Math.round(bottom - h);
  pixelBox(ctx, x, y, w, h, u, PAL.ink, PAL.yellow);
  ctx.fillStyle = PAL.yellow1;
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

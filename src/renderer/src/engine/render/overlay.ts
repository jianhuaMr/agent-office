/**
 * Screen-space overlay drawn after the pixel blit (device pixels, identity transform):
 * name tags, speech bubbles, pod plate text, whiteboard text and the widget "+N" chip.
 * System font so CJK stays crisp; pixel-style frames (notched corners, hard shadow).
 * Text measurement / ellipsizing is cached so steady frames do not allocate.
 */
import type { AgentStatus } from '../../../../shared/types';
import { LEGEND_COLOR, LEGEND_INK } from '../../../../shared/legend';
import { PAL } from '../core/palette';
import { foldBoard, type BoardRow, type BoardTone, type MeetingBoardView } from '../sim/meeting';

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
  /** (v0.3.0) a person without a session: the whole tag in grey (docs/OFFICE.md §8.1) */
  muted?: boolean;
  /** (v0.3.0) the user's small tag: the name alone, no dot, no detail */
  plain?: boolean;
}

/** (v0.3.0) the user's small name tag ("我"): name only, smaller */
function plainTagSize(ctx: CanvasRenderingContext2D, t: TagText, d: number): { w: number; h: number; name: string; f: string } {
  const f = font(10.5 * d, true);
  const name = fitText(ctx, f, t.name, 120 * d);
  return { w: Math.ceil(textWidth(ctx, f, name) + 5 * d * 2), h: Math.round(15 * d), name, f };
}

/**
 * (v0.3.0) Size of the box `drawNameTag` draws for `t` (device px), without the tail: the board
 * places every tag clear of the others before drawing it.
 */
export function measureNameTag(ctx: CanvasRenderingContext2D, t: TagText, d: number): { w: number; h: number } {
  if (t.plain) {
    const p = plainTagSize(ctx, t, d);
    return { w: p.w, h: p.h };
  }
  const f1 = font(12.5 * d, true);
  const f2 = font(11.5 * d, false);
  const maxW = 280 * d;
  const name = fitText(ctx, f1, t.name, maxW - 14 * d);
  const detail = t.detail ? fitText(ctx, f2, t.detail, maxW) : '';
  const w1 = textWidth(ctx, f1, name) + 12 * d;
  const w2 = detail ? textWidth(ctx, f2, detail) : 0;
  return { w: Math.ceil(Math.max(w1, w2) + 7 * d * 2), h: Math.round((detail ? 36 : 21) * d) };
}

/**
 * Name tag centred on cx whose tail tip ends at `bottom`. Returns the top y (for stacking).
 * d = devicePixelRatio (all sizes are CSS px × d).
 */
export function drawNameTag(ctx: CanvasRenderingContext2D, cx: number, bottom: number, t: TagText, d: number): number {
  const u = Math.max(1, Math.round(d * 1.5));
  if (t.plain) {
    const p = plainTagSize(ctx, t, d);
    const x = Math.round(cx - p.w / 2);
    const y = Math.round(bottom - 2 * u - p.h);
    pixelBox(ctx, x, y, p.w, p.h, u, PAL.ink, '#fbf6ea');
    tail(ctx, cx, y + p.h, u, PAL.ink, '#fbf6ea');
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.font = p.f;
    ctx.fillStyle = '#2b1d2b';
    ctx.fillText(p.name, x + p.w / 2, y + p.h / 2 + 0.5 * d);
    return y;
  }
  const bg = t.muted ? '#5b5866' : '#3b2a3f';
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
  pixelBox(ctx, x, y, w, h, u, PAL.ink, bg);
  tail(ctx, cx, y + h, u, PAL.ink, bg);
  // status dot
  const ds = Math.round(7 * d);
  ctx.fillStyle = t.dot ?? STATUS_COLOR[t.status];
  ctx.fillRect(x + padX, y + Math.round(7 * d), ds, ds);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.font = f1;
  ctx.fillStyle = t.muted ? '#d8d5de' : '#fffaf0';
  ctx.fillText(name, x + padX + 12 * d, y + Math.round(11 * d));
  if (detail) {
    ctx.font = f2;
    ctx.fillStyle = t.muted ? '#b9b6c2' : '#c9e6cf';
    ctx.fillText(detail, x + padX, y + Math.round(26.5 * d));
  }
  return y;
}

/** (v0.2.1) the widest an office speech bubble gets (CSS px): narrow enough to cover few heads */
export const SPEECH_MAX_W = 200;

/** size of an office speech bubble for `text` (device px), the tail not included */
export function measureSpeech(ctx: CanvasRenderingContext2D, text: string, d: number): { w: number; h: number; text: string } {
  const f = font(12 * d, false);
  const s = fitText(ctx, f, text, SPEECH_MAX_W * d);
  return { w: Math.ceil(textWidth(ctx, f, s) + 14 * d), h: Math.round(22 * d), text: s };
}

/**
 * Speech bubble with the tail tip at (cx, bottom). Returns the top y. (v0.2.1) `bounds` keeps
 * the box inside the canvas: it slides sideways (the tail stays over the speaker, inside the
 * box) and never rises above the top edge.
 */
export function drawSpeech(
  ctx: CanvasRenderingContext2D,
  cx: number,
  bottom: number,
  text: string,
  d: number,
  alpha = 1,
  bounds?: { w: number; h: number }
): number {
  const u = Math.max(1, Math.round(d * 1.5));
  const f = font(12 * d, false);
  const m = measureSpeech(ctx, text, d);
  const s = m.text;
  const padX = 7 * d;
  const w = m.w;
  const h = m.h;
  let x = Math.round(cx - w / 2);
  let y = Math.round(bottom - 3 * u - h);
  if (bounds) {
    const margin = Math.round(4 * d);
    x = Math.max(margin, Math.min(bounds.w - margin - w, x));
    y = Math.max(margin, y);
  }
  const tailX = Math.max(x + 4 * u, Math.min(x + w - 4 * u, cx));
  ctx.globalAlpha = alpha;
  pixelBox(ctx, x, y, w, h, u, PAL.ink, '#fffaf0');
  tail(ctx, tailX, y + h, u, PAL.ink, '#fffaf0');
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
 * user: true / 'waiting' amber, (WP9) 'error' red, 'maybeWaiting' pale amber (the most urgent
 * folded level, TRUST.md §2.6); false / null a quiet cream chip. Returns [x, y, w, h].
 */
export function drawChip(ctx: CanvasRenderingContext2D, text: string, edge: number, bottom: number, d: number, out: Float32Array, hot: boolean | 'waiting' | 'error' | 'maybeWaiting' | null = true, anchorLeft = false): Float32Array {
  const u = Math.max(1, Math.round(d));
  const f = font(11 * d, true);
  const w = Math.ceil(textWidth(ctx, f, text) + 12 * d);
  const h = Math.round(18 * d);
  const x = Math.round(anchorLeft ? edge : edge - w);
  const y = Math.round(bottom - h);
  const level = hot === true ? 'waiting' : hot || null;
  const fill = level === 'waiting' ? PAL.yellow : level ? LEGEND_COLOR[level] : PAL.cream2;
  pixelBox(ctx, x, y, w, h, u, PAL.ink, fill);
  ctx.fillStyle = level === 'waiting' ? PAL.yellow1 : level ? 'rgba(255,255,255,0.35)' : PAL.white;
  ctx.fillRect(x + 2 * u, y + u, w - 4 * u, u);
  ctx.font = f;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillStyle = level && level !== 'waiting' ? LEGEND_INK[level] : PAL.ink;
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

// ------------------------------------------------------------------ (WP11b) the meeting whiteboard

/** whiteboard ink per row tone: [chip fill, chip text] (null fill = plain text) */
const BOARD_TONE: Record<BoardTone, readonly [string | null, string]> = {
  ok: [null, '#2f7a46'],
  muted: [null, '#77748a'],
  wait: [LEGEND_COLOR.waiting, LEGEND_INK.waiting],
  maybe: [LEGEND_COLOR.maybeWaiting, LEGEND_INK.maybeWaiting],
  error: [LEGEND_COLOR.error, LEGEND_INK.error]
};

/** smallest board type (device px per dpr) and the type-to-line ratio */
const BOARD_MIN_PX = 8;
const BOARD_MAX_PX = 13.5;
const BOARD_TYPE = 0.74;

export interface MeetingBoardLayout {
  /** the title line (dropped before a row that needs the user) */
  title: boolean;
  rows: BoardRow[];
  more: string | null;
  /** "+N 在工位" on its own line (null: none, or folded into the phase line) */
  away: string | null;
  /** the phase line, "+N 在工位" appended when it has no line of its own; null: one line, an urgent row */
  phase: string | null;
  lines: number;
  /** line height and type size, device px */
  lh: number;
  px: number;
  padY: number;
}

/** rows that need the user: a raised hand, a guessed one, an intern in trouble */
function urgentTone(t: BoardTone): boolean {
  return t === 'wait' || t === 'maybe' || t === 'error';
}

/** at most this many row lines (the rest fold into "还有 N 位") */
const BOARD_MAX_ROWS = 4;

/**
 * (WP11b) What fits on the whiteboard at height `h` (device px): lines never get smaller than the
 * minimum type, so things fold or go before anything overprints. Rows that need the user (most
 * urgent first) win over the title and "+N 在工位": first "+N 在工位" joins the phase line, then
 * ordinary rows fold into "还有 N 位", then the title goes. With rows dropped, "还有 N 位" or the
 * most urgent row stays; with a single line, an urgent row takes the phase line's place.
 */
export function meetingBoardLayout(v: MeetingBoardView, h: number, d: number): MeetingBoardLayout {
  const padY = Math.max(3 * d, h * 0.05);
  const avail = Math.max(0, h - padY * 2);
  const minLine = (BOARD_MIN_PX * d) / BOARD_TYPE;
  const maxLines = Math.max(1, Math.floor(avail / minLine + 1e-9));
  const n = v.rows.length;
  let urgent = 0;
  for (const r of v.rows) if (urgentTone(r.tone)) urgent++;
  // the row lines the board should keep: every urgent row, and "还有 N 位" for the others
  const want = n === 0 ? 0 : Math.min(BOARD_MAX_ROWS, n, Math.max(1, urgent + (n > urgent ? 1 : 0)));
  const besides = maxLines - 1; // lines besides the phase
  let away = v.away;
  if (away && besides - 2 < want) away = null;
  const title = besides - (away ? 1 : 0) >= 1 + want;
  let rowLines = Math.min(BOARD_MAX_ROWS, besides - (title ? 1 : 0) - (away ? 1 : 0));
  let phase: string | null = !away && v.away ? `${v.phase} · ${v.away}` : v.phase;
  if (besides === 0 && urgent > 0) {
    // one line: the most urgent row rather than the summary
    phase = null;
    rowLines = 1;
  }
  const fold = foldBoard(v, rowLines);
  const lines = (title ? 1 : 0) + fold.rows.length + (fold.more ? 1 : 0) + (away ? 1 : 0) + (phase !== null ? 1 : 0);
  const lh = Math.min(avail / Math.max(1, lines), (BOARD_MAX_PX * d) / BOARD_TYPE * 1.6);
  const px = Math.max(BOARD_MIN_PX * d, Math.min(BOARD_MAX_PX * d, lh * BOARD_TYPE));
  return { title, rows: fold.rows, more: fold.more, away, phase, lines, lh, px: Math.min(px, lh), padY };
}

/**
 * (WP11b, docs/OFFICE.md §4) The meeting room's whiteboard in screen space, over the pixel board
 * (x, y, w, h device px): the title with how many take part, one row per intern (name, what it
 * was asked to do, ✓ handed in / … / a raised hand in amber), "+N 在工位", and the phase at the
 * bottom. Readable at the fitted (1×) office scale; at smaller scales rows fold (see
 * `meetingBoardLayout`), they never overprint.
 */
export function drawMeetingBoard(ctx: CanvasRenderingContext2D, v: MeetingBoardView, x: number, y: number, w: number, h: number, d: number): void {
  x = Math.round(x);
  y = Math.round(y);
  w = Math.round(w);
  h = Math.round(h);
  const u = Math.max(1, Math.round(d));
  pixelBox(ctx, x, y, w, h, u, '#5d5a6e', '#f7f6ee', false);
  const L = meetingBoardLayout(v, h, d);
  const { lh, px } = L;
  const padX = Math.max(5 * d, w * 0.035);
  const inner = w - padX * 2;
  let cy = y + L.padY;
  if (L.title) {
    // title · "N 位员工参与"
    const fc = font(px * 0.88, false);
    // a little slack: fitText measures at its own rounding and would clip a word that just fits
    const cw = textWidth(ctx, fc, v.count) + 2 * d;
    drawLabel(ctx, v.title, x + padX, cy, inner - cw - 8 * d, lh, px, '#26325a', true, 'left');
    drawLabel(ctx, v.count, x + w - padX - cw, cy, cw, lh, px * 0.88, '#6b6880', false, 'left');
    cy += lh;
    ctx.fillStyle = '#c9c6d6';
    ctx.fillRect(x + padX, Math.round(cy - lh * 0.08), Math.round(inner), Math.max(1, Math.round(d)));
  }
  // rows: name · task · state
  const fn = font(px, true);
  const fm = font(px * 0.9, true);
  for (const r of L.rows) {
    const [chip, ink] = BOARD_TONE[r.tone];
    const mw = textWidth(ctx, fm, r.mark) + (chip ? 8 * d : 2 * d);
    const nameW = Math.min(textWidth(ctx, fn, r.name) + 2 * d, inner * 0.32);
    drawLabel(ctx, r.name, x + padX, cy, nameW, lh, px, '#3b3550', true, 'left');
    const dx = x + padX + nameW + 6 * d;
    drawLabel(ctx, r.desc, dx, cy, Math.max(0, x + w - padX - mw - 6 * d - dx), lh, px * 0.92, '#5f5d72', false, 'left');
    const mx = x + w - padX - mw;
    if (chip) {
      const ch = Math.round(lh * 0.78);
      ctx.fillStyle = chip;
      ctx.fillRect(Math.round(mx), Math.round(cy + (lh - ch) / 2), Math.round(mw), ch);
      drawLabel(ctx, r.mark, mx, cy, mw, lh, px * 0.9, ink, true, 'center');
    } else drawLabel(ctx, r.mark, mx, cy, mw, lh, px * 0.9, ink, true, 'left');
    cy += lh;
  }
  if (L.more) {
    drawLabel(ctx, L.more, x + padX, cy, inner, lh, px * 0.88, '#77748a', false, 'left');
    cy += lh;
  }
  if (L.away) {
    drawLabel(ctx, L.away, x + padX, cy, inner, lh, px * 0.88, '#77748a', false, 'left');
    cy += lh;
  }
  // phase
  if (L.phase !== null) drawLabel(ctx, L.phase, x + padX, cy, inner, lh, px, v.summing ? '#2b5fb0' : '#26325a', true, 'left');
}

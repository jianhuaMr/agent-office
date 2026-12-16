/** Head icons (thought bubbles) and tool badges, as pixel maps baked once. */
import { LEGEND_COLOR } from '../../../../shared/legend';
import { PAL } from '../core/palette';
import type { HeadIcon, ToolIcon } from '../sim/director';
import { PixBuf, packKeys, type Map2 } from './pixbuf';

const BUBBLE: Map2 = [
  0,
  ['.ooooooooo.', 'owwwwwwwwwo', 'owwwwwwwwwo', 'owwwwwwwwwo', 'owwwwwwwwwo', 'owwwwwwwwwo', 'owwwwwwwwwo', '.oooowwoooo', '....owo....', '.....o.....']
];

const GLYPH: Record<Exclude<HeadIcon, null | 'zz'>, Map2> = {
  dots: [4, ['..x..x..x..']],
  exclaim: [1, ['.....x.....', '....xxx....', '....xxx....', '.....x.....', '...........', '.....x.....']],
  question: [1, ['....xxx....', '...x...x...', '......x....', '.....x.....', '...........', '.....x.....']],
  // (WP9) unconfirmed: the same "?" in grey (no raised hand)
  unknown: [1, ['....xxx....', '...x...x...', '......x....', '.....x.....', '...........', '.....x.....']],
  check: [1, ['........x..', '.......xx..', '..x...xx...', '..xx.xx....', '...xxx.....', '....x......']],
  cross: [1, ['...x...x...', '....x.x....', '.....x.....', '....x.x....', '...x...x...']],
  // (WP8) a document (delivered work); drawn white on blue (WP9 legend) with ink lines, see bakeBubble
  file: [1, ['...xxxx....', '...x..xx...', '...x...x...', '...x.x.x...', '...x...x...', '...xxxxx...']]
};

/** (WP9) bubble fills follow the status legend (src/shared/legend.ts) */
const BUBBLE_FILL: Record<Exclude<HeadIcon, null | 'zz'>, [string, string]> = {
  dots: [PAL.white, PAL.grey1],
  exclaim: [LEGEND_COLOR.waiting, PAL.ink],
  question: [LEGEND_COLOR.maybeWaiting, PAL.ink],
  unknown: [LEGEND_COLOR.unconfirmed, PAL.ink],
  check: [PAL.green2, PAL.white],
  cross: [LEGEND_COLOR.error, PAL.white],
  file: [LEGEND_COLOR.delivered, PAL.ink]
};

export const BUBBLE_W = 11;
export const BUBBLE_H = 10;

const BADGE: Map2 = [0, ['.ooooo.', 'oFFFFFo', 'oFFFFFo', 'oFFFFFo', 'oFFFFFo', 'oFFFFFo', '.ooooo.']];

/**
 * Tool badges are neutral (ink, white, wood, greys): the legend's status colours (amber waiting,
 * pale amber maybe, blue delivered, red error, grey unconfirmed) belong to the status bubbles
 * and halos alone (TRUST.md §2.6), so a reading intern never looks "delivered" at 1×.
 */
const TOOL_GLYPH: Record<Exclude<ToolIcon, null>, [Map2, string]> = {
  // a wooden pencil, grey eraser, ink tip
  pencil: [[1, ['....kk', '...ttk', '..ttt.', '.xtt..', '.xx...']], PAL.white],
  // an open book: white pages with grey lines, a brown spine, on a light grey badge
  book: [[1, ['.cc.cc', '.lcscl', '.clscc', '.lcscl', '.xxsxx']], PAL.grey3],
  magnifier: [[1, ['.xxx..', 'x.wwx.', 'x.w.x.', '.xxx..', '....xx']], PAL.white],
  terminal: [[1, ['......', '.k....', '..k...', '.k.kk.', '......']], PAL.grey0],
  // a wireframe globe in ink
  globe: [[1, ['..xxx.', '.x.x.x', '.xxxxx', '.x.x.x', '..xxx.']], PAL.white],
  phone: [[1, ['.xx...', '.x....', '.x....', '.xx.x.', '..xxx.']], PAL.white],
  // a white note with ink lines on a light grey badge (never yellow: amber means waiting)
  note: [[1, ['.cccc.', '.cxxc.', '.cccc.', '.cxcc.', '.cccc.']], PAL.grey3],
  gear: [[1, ['..x.x.', '.xxxxx', '.xx.xx', '.xxxxx', '..x.x.']], PAL.white],
  // (WP8) thinking: a light bulb instead of a "…" bubble (white, not amber)
  bulb: [[1, ['..ww..', '.wwwk.', '.wwww.', '..ww..', '..xx..']], PAL.navy]
};

export const BADGE_W = 7;

const KEYS = {
  o: PAL.ink,
  x: PAL.ink,
  w: PAL.white,
  c: PAL.white,
  l: PAL.grey1,
  s: PAL.wood1,
  t: PAL.wood1,
  k: PAL.grey3
};

/** (tests) every colour a tool badge is drawn with */
export function toolBadgeColors(tool: Exclude<ToolIcon, null>): string[] {
  const [[, rows], fill] = TOOL_GLYPH[tool];
  const out = new Set<string>([fill, PAL.ink]);
  for (const r of rows) for (const ch of r) if (ch !== '.') out.add(KEYS[ch as keyof typeof KEYS]);
  return [...out];
}

let bubbles: Map<string, HTMLCanvasElement> | null = null;
let badges: Map<string, HTMLCanvasElement> | null = null;

function bakeBubble(icon: Exclude<HeadIcon, null | 'zz'>, dotsN: number): HTMLCanvasElement {
  const [fill, ink] = BUBBLE_FILL[icon];
  const b = new PixBuf(BUBBLE_W, BUBBLE_H);
  b.stamp(BUBBLE, packKeys({ o: PAL.ink, w: fill }), 0, 0, false, BUBBLE_W);
  let g = GLYPH[icon];
  if (icon === 'dots') g = [4, [['..x........', '..x..x.....', '..x..x..x..'][Math.min(2, Math.max(0, dotsN - 1))]!]];
  if (icon === 'file') {
    // white sheet with an ink outline and two text lines
    b.stamp([2, ['....ww.....', '....www....', '....www....', '....www....']], packKeys({ w: PAL.white }), 0, 0, false, BUBBLE_W);
    b.stamp([4, ['.....x.....']], packKeys({ x: PAL.grey2 }), 0, 0, false, BUBBLE_W);
  }
  b.stamp(g, packKeys({ x: ink }), 0, 0, false, BUBBLE_W);
  return b.toCanvas();
}

/** frame: dots animate 1→2→3 */
export function headIconCanvas(icon: Exclude<HeadIcon, null | 'zz'>, frame = 0): HTMLCanvasElement {
  if (!bubbles) bubbles = new Map();
  const n = icon === 'dots' ? frame % 3 : 0;
  const key = icon === 'dots' ? `dots${n}` : icon;
  let c = bubbles.get(key);
  if (!c) {
    c = bakeBubble(icon, n + 1);
    bubbles.set(key, c);
  }
  return c;
}

export function toolBadgeCanvas(tool: Exclude<ToolIcon, null>): HTMLCanvasElement {
  if (!badges) badges = new Map();
  let c = badges.get(tool);
  if (!c) {
    const [glyph, fill] = TOOL_GLYPH[tool];
    const b = new PixBuf(BADGE_W, BADGE_W);
    b.stamp(BADGE, packKeys({ o: PAL.ink, F: fill }), 0, 0, false, BADGE_W);
    b.stamp(glyph, packKeys(KEYS), 0, 0, false, BADGE_W);
    c = b.toCanvas();
    badges.set(tool, c);
  }
  return c;
}

const Z_BIG: Map2 = [0, ['xxxx', '..x.', '.x..', 'xxxx']];
const Z_SMALL: Map2 = [0, ['xxx', '.x.', 'xxx']];
let zs: [HTMLCanvasElement, HTMLCanvasElement] | null = null;

/** glyph with a 1px ink outline (canvas is 2px larger than the map) */
function outlined(map: Map2, w: number, fill: string): HTMLCanvasElement {
  const h = map[1].length;
  const b = new PixBuf(w + 2, h + 2);
  const ink = packKeys({ x: PAL.ink });
  for (const [dx, dy] of [[0, 1], [2, 1], [1, 0], [1, 2], [0, 0], [2, 2], [0, 2], [2, 0]] as const) b.stamp(map, ink, dx, dy, false, w + 2);
  b.stamp(map, packKeys({ x: fill }), 1, 1, false, w + 2);
  return b.toCanvas();
}

export function zCanvases(): [HTMLCanvasElement, HTMLCanvasElement] {
  if (!zs) zs = [outlined(Z_BIG, 4, PAL.sky1), outlined(Z_SMALL, 3, PAL.sky1)];
  return zs;
}

let sweat: HTMLCanvasElement | null = null;
export function sweatCanvas(): HTMLCanvasElement {
  if (!sweat) {
    const b = new PixBuf(3, 4);
    b.stamp([0, ['.o.', 'oso', 'oSo', '.o.']], packKeys({ o: PAL.blue, s: PAL.sky1, S: PAL.sky }), 0, 0, false, 3);
    sweat = b.toCanvas();
  }
  return sweat;
}

// ------------------------------------------------------------------ (WP8) attention pulse

const rings = new Map<string, HTMLCanvasElement>();

/**
 * 1px pixel ellipse outline (rx × ry) in `color`, for the faint "still waiting" pulse around an
 * agent that has needed the user for more than 2 minutes. Canvas size (2rx+1) × (2ry+1).
 */
export function ringCanvas(rx: number, ry: number, color: string): HTMLCanvasElement {
  const key = `${rx}|${ry}|${color}`;
  let c = rings.get(key);
  if (!c) {
    const w = 2 * rx + 1;
    const h = 2 * ry + 1;
    const b = new PixBuf(w, h);
    const col = packKeys({ x: color }).x!;
    for (let k = 0; k < 360; k++) {
      const a = (k / 360) * Math.PI * 2;
      b.set(Math.round(rx + Math.cos(a) * rx), Math.round(ry + Math.sin(a) * ry), col);
    }
    c = b.toCanvas();
    rings.set(key, c);
  }
  return c;
}

// ------------------------------------------------------------------ (WP8) figure markers

/** (WP9) 'unknown': the grey "?" of an unconfirmed agent */
export type FigureMarker = 'exclaim' | 'question' | 'unknown' | 'cross' | 'file' | 'zz';

/** compact head markers for `renderFigure` (7 × 9 px incl. outline), as pixel maps */
export const MARKER_W = 7;
export const MARKER_H = 9;

const MARKER_BOX: Map2 = [0, ['.ooooo.', 'oFFFFFo', 'oFFFFFo', 'oFFFFFo', 'oFFFFFo', 'oFFFFFo', 'oFFFFFo', 'oFFFFFo', '.ooooo.']];
const MARKER_GLYPH: Record<Exclude<FigureMarker, 'zz'>, Map2> = {
  exclaim: [2, ['...x...', '...x...', '...x...', '.......', '...x...']],
  question: [2, ['..xxx..', '.x...x.', '....x..', '...x...', '.......', '...x...']],
  unknown: [2, ['..xxx..', '.x...x.', '....x..', '...x...', '.......', '...x...']],
  cross: [2, ['.xx.xx.', '..xxx..', '...x...', '..xxx..', '.xx.xx.']],
  file: [1, ['.wwww..', '.wXXww.', '.wwwww.', '.wXXXw.', '.wwwww.', '.wwwww.']]
};
const MARKER_FILL: Record<Exclude<FigureMarker, 'zz'>, [string, string]> = {
  exclaim: [LEGEND_COLOR.waiting, PAL.ink],
  question: [LEGEND_COLOR.maybeWaiting, PAL.ink],
  unknown: [LEGEND_COLOR.unconfirmed, PAL.ink],
  cross: [LEGEND_COLOR.error, PAL.white],
  file: [LEGEND_COLOR.delivered, PAL.ink]
};

/** stamp a figure marker into a pixel buffer at (x, y) */
export function stampMarker(b: PixBuf, m: FigureMarker, x: number, y: number): void {
  if (m === 'zz') {
    // a big outlined "Z" and a small one above it
    const ink = packKeys({ x: PAL.ink });
    const big: Map2 = [0, ['xxxx', '..x.', '.x..', 'xxxx']];
    const small: Map2 = [0, ['xxx', '.x.', 'xxx']];
    for (const [m2, ox, oy] of [[big, x, y + 3], [small, x + 4, y]] as const) {
      for (const [dx, dy] of [[0, 1], [2, 1], [1, 0], [1, 2], [0, 0], [2, 2], [0, 2], [2, 0]] as const) b.stamp(m2, ink, ox + dx, oy + dy, false, 64);
      b.stamp(m2, packKeys({ x: PAL.sky1 }), ox + 1, oy + 1, false, 64);
    }
    return;
  }
  const [fill, ink] = MARKER_FILL[m];
  b.stamp(MARKER_BOX, packKeys({ o: PAL.ink, F: fill }), x, y, false, 64);
  b.stamp(MARKER_GLYPH[m], packKeys({ x: ink, w: PAL.white, X: PAL.grey2 }), x, y, false, 64);
}

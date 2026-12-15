/** Head icons (thought bubbles) and tool badges, as pixel maps baked once. */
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
  check: [1, ['........x..', '.......xx..', '..x...xx...', '..xx.xx....', '...xxx.....', '....x......']],
  cross: [1, ['...x...x...', '....x.x....', '.....x.....', '....x.x....', '...x...x...']]
};

const BUBBLE_FILL: Record<Exclude<HeadIcon, null | 'zz'>, [string, string]> = {
  dots: [PAL.white, PAL.grey1],
  exclaim: [PAL.yellow, PAL.ink],
  question: [PAL.yellow1, PAL.ink],
  check: [PAL.green2, PAL.white],
  cross: [PAL.red, PAL.white]
};

export const BUBBLE_W = 11;
export const BUBBLE_H = 10;

const BADGE: Map2 = [0, ['.ooooo.', 'oFFFFFo', 'oFFFFFo', 'oFFFFFo', 'oFFFFFo', 'oFFFFFo', '.ooooo.']];

const TOOL_GLYPH: Record<Exclude<ToolIcon, null>, [Map2, string]> = {
  pencil: [[1, ['....rr', '...yyr', '..yyy.', '.xyy..', '.xx...']], PAL.white],
  book: [[1, ['.bbbb.', '.bwwb.', '.bwwb.', '.bwwb.', '.bbbb.']], PAL.white],
  magnifier: [[1, ['.xxx..', 'x.wwx.', 'x.w.x.', '.xxx..', '....xx']], PAL.white],
  terminal: [[1, ['......', '.g....', '..g...', '.g.gg.', '......']], PAL.grey0],
  globe: [[1, ['..bb..', '.bgbb.', '.bggb.', '.bbgb.', '..bb..']], PAL.white],
  phone: [[1, ['.xx...', '.x....', '.x....', '.xx.x.', '..xxx.']], PAL.white],
  note: [[1, ['.yyyy.', '.yxxy.', '.yyyy.', '.yxyy.', '.yyyy.']], PAL.white],
  gear: [[1, ['..x.x.', '.xxxxx', '.xx.xx', '.xxxxx', '..x.x.']], PAL.white]
};

export const BADGE_W = 7;

const KEYS = {
  o: PAL.ink,
  x: PAL.ink,
  r: PAL.pink,
  y: PAL.yellow,
  b: PAL.blue,
  g: PAL.green2,
  w: PAL.white
};

let bubbles: Map<string, HTMLCanvasElement> | null = null;
let badges: Map<string, HTMLCanvasElement> | null = null;

function bakeBubble(icon: Exclude<HeadIcon, null | 'zz'>, dotsN: number): HTMLCanvasElement {
  const [fill, ink] = BUBBLE_FILL[icon];
  const b = new PixBuf(BUBBLE_W, BUBBLE_H);
  b.stamp(BUBBLE, packKeys({ o: PAL.ink, w: fill }), 0, 0, false, BUBBLE_W);
  let g = GLYPH[icon];
  if (icon === 'dots') g = [4, [['..x........', '..x..x.....', '..x..x..x..'][Math.min(2, Math.max(0, dotsN - 1))]!]];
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
export function zCanvases(): [HTMLCanvasElement, HTMLCanvasElement] {
  if (!zs) {
    const k = packKeys({ x: PAL.sky1 });
    const a = new PixBuf(4, 4);
    a.stamp(Z_BIG, k, 0, 0, false, 4);
    const b = new PixBuf(3, 3);
    b.stamp(Z_SMALL, k, 0, 0, false, 3);
    zs = [a.toCanvas(), b.toCanvas()];
  }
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

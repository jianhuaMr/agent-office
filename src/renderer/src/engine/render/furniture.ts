/**
 * Furniture & props: crisp pixel art baked once (rect painting / string maps), wrapped into
 * z-sorted drawables with optional per-frame animation and night light sources.
 */
import { ACCENTS, PAL, mixHex } from '../core/palette';
import { hash01 } from '../core/rng';
import { SCREEN_GLOW, type ScreenMode } from '../sim/director';
import { REPORT_STACK } from '../sim/meeting';
import type { DepartmentTheme } from '../../../../shared/staff';
import { TILE, type CeilingLightDef, type FurnitureDef, type PodDef, type SpotDef, type WorldDef } from '../world/types';
import { WIDGET_SOFA } from '../world/widgetMap';
import { compactNumber, drawPixelText, textWidth } from './font';
import { LIGHT_COLORS, type Drawable, type FrameInfo, type LightPool } from './frame';
import { bake, Painter } from './paint';
import { deskSlots, drawAt, drawDelivery, drawTray, itemSprite, lampSprite, screenBarSprite, slotOf, type DeskSlots } from './deskItems';
import { drawScreen } from './screens';

const O = PAL.ink;
/** office chairs / stools: low-saturation neutral (docs/OFFICE.md §3.1) */
const CHAIR = { l: '#b3b0c0', c: '#9693a8', d: '#78758c', dd: '#6c6980' } as const;
/** the lounge sofa: a calm sage teal */
const SOFA = { l: '#9cc5bd', c: '#6f9f99', d: '#557f7b', dd: '#456a67' } as const;

// ------------------------------------------------------------------ shared small sprites

interface Sprites {
  monFront: HTMLCanvasElement;
  monBack: HTMLCanvasElement;
  keyboard: HTMLCanvasElement;
  mugs: HTMLCanvasElement[];
  papers: HTMLCanvasElement;
  cactus: HTMLCanvasElement;
  books: HTMLCanvasElement;
  notes: HTMLCanvasElement;
  chairDown: HTMLCanvasElement;
  chairUp: HTMLCanvasElement;
  stool: HTMLCanvasElement;
  laptopBack: HTMLCanvasElement;
  laptopFront: HTMLCanvasElement;
  shadow: HTMLCanvasElement;
}

let S: Sprites | null = null;

function sprites(): Sprites {
  if (S) return S;
  const monFront = bake(14, 12, (p) => {
    p.box(0, 0, 14, 10, PAL.grey0, O);
    p.px(11, 8, PAL.teal3);
    p.r(6, 10, 2, 1, O).r(4, 11, 6, 1, O).r(5, 11, 4, 1, PAL.grey1);
  });
  const monBack = bake(14, 12, (p) => {
    p.box(0, 0, 14, 10, PAL.grey1, O);
    p.hl(1, 1, 12, PAL.grey2);
    p.r(3, 3, 8, 4, mixHex(PAL.grey1, PAL.grey0, 0.35));
    p.px(6, 4, PAL.grey3).px(7, 4, PAL.grey3);
    p.r(6, 10, 2, 1, O).r(4, 11, 6, 1, O).r(5, 11, 4, 1, PAL.grey1);
  });
  const keyboard = bake(11, 3, (p) => {
    p.r(0, 0, 11, 2, PAL.grey3).hl(0, 2, 11, mixHex(PAL.ink, PAL.wood3, 0.5));
    for (let x = 1; x < 10; x += 2) p.px(x, 0, PAL.grey2);
    for (let x = 2; x < 10; x += 2) p.px(x, 1, PAL.grey2);
  });
  const mugs = ACCENTS.map(([c0, d0]) => [mixHex(c0, '#9c99ae', 0.4), mixHex(d0, '#77748c', 0.4)] as const).map(([c, d]) =>
    bake(5, 6, (p) => {
      p.r(0, 0, 4, 6, O).r(1, 1, 2, 4, c).px(2, 1, d).px(2, 2, d).px(2, 3, d).px(2, 4, d);
      p.hl(1, 1, 2, PAL.wood1);
      p.px(4, 2, O).px(4, 3, O);
    })
  );
  const papers = bake(9, 6, (p) => {
    p.r(1, 1, 8, 5, O).r(2, 2, 6, 3, PAL.white).hl(3, 3, 4, PAL.grey2);
    p.r(0, 0, 8, 5, O).r(1, 1, 6, 3, PAL.cream2).hl(2, 2, 4, PAL.grey2).hl(2, 3, 3, PAL.grey2);
  });
  const cactus = bake(6, 9, (p) => {
    p.r(1, 0, 4, 6, O).r(2, 1, 2, 5, PAL.green2).px(3, 1, PAL.green1).px(3, 3, PAL.green1);
    p.r(0, 2, 2, 3, O).px(1, 3, PAL.green2);
    p.r(0, 5, 6, 4, O).r(1, 6, 4, 2, PAL.orange0).hl(1, 6, 4, PAL.orange);
  });
  const books = bake(10, 6, (p) => {
    p.r(0, 3, 10, 3, O).r(1, 4, 8, 1, PAL.blue);
    p.r(1, 0, 8, 4, O).r(2, 1, 6, 2, PAL.red).hl(2, 2, 6, PAL.pink);
  });
  const notes = bake(5, 4, (p) => {
    p.r(0, 0, 3, 3, PAL.yellow).r(2, 1, 3, 3, PAL.pink).px(3, 2, PAL.white);
  });
  const chairDown = bake(14, 17, (p) => {
    // backrest (front view) + seat + base — a quiet neutral: people are the subject (§3.1)
    p.rbox(1, 0, 12, 10, CHAIR.c, O);
    p.hl(2, 1, 10, CHAIR.l).vl(11, 2, 7, CHAIR.d);
    p.box(0, 9, 14, 4, CHAIR.d, O);
    p.hl(1, 10, 12, CHAIR.c);
    p.r(6, 13, 2, 2, O);
    p.r(2, 15, 10, 1, O).px(2, 16, O).px(11, 16, O).px(6, 16, O);
  });
  const chairUp = bake(14, 14, (p) => {
    // backrest seen from behind (in front of the sitter)
    p.rbox(1, 0, 12, 9, CHAIR.d, O);
    p.hl(2, 1, 10, CHAIR.c).r(3, 3, 8, 4, CHAIR.dd);
    p.r(6, 9, 2, 2, O).px(6, 9, PAL.grey1);
    p.r(2, 11, 10, 1, O).r(3, 11, 8, 1, PAL.grey1).px(2, 12, O).px(11, 12, O).px(6, 12, O).px(4, 13, O).px(9, 13, O);
  });
  const stool = bake(10, 8, (p) => {
    p.rbox(0, 0, 10, 4, CHAIR.c, O).hl(1, 1, 8, CHAIR.l);
    p.vl(2, 4, 4, O).vl(7, 4, 4, O).hl(2, 6, 6, O);
  });
  const laptopBack = bake(12, 8, (p) => {
    p.box(0, 0, 12, 7, PAL.grey3, O).hl(1, 5, 10, PAL.grey2).px(5, 2, PAL.white).px(6, 2, PAL.white);
    p.hl(0, 7, 12, O);
  });
  const laptopFront = bake(12, 9, (p) => {
    p.box(0, 0, 12, 7, PAL.grey0, O);
    p.box(0, 6, 12, 3, PAL.grey3, O).hl(1, 7, 10, PAL.grey2);
  });
  const shadow = bake(12, 4, (p) => {
    p.r(2, 0, 8, 4, 'rgba(43,29,43,0.28)').r(0, 1, 12, 2, 'rgba(43,29,43,0.28)');
  });
  S = {
    monFront,
    monBack,
    keyboard,
    mugs,
    papers,
    cactus,
    books,
    notes,
    chairDown,
    chairUp,
    stool,
    laptopBack,
    laptopFront,
    shadow
  };
  return S;
}

export function smallSprites(): Sprites {
  return sprites();
}

// ------------------------------------------------------------------ desk helpers

function screenFor(f: FrameInfo, spot: string): ScreenMode {
  const a = f.occ.get(spot);
  if (a) return a.beh.screen;
  return f.homes.has(spot) ? 'idle' : 'off';
}

/** desk lamp: on while its person is at the desk doing something (never a blinking yellow) */
function lampOn(f: FrameInfo, spot: string): boolean {
  const a = f.occ.get(spot);
  return !!a && a.beh.lamp !== 'off' && f.light.lamps > 0.25;
}

interface DeskGeom {
  spot: SpotDef;
  /** desk area left x, surface top y */
  x: number;
  y: number;
  top: boolean;
  outerLeft: boolean;
  seed: number;
  slots: DeskSlots;
}

/** a desk's look: who it belongs to, whether they are in, what lies on it */
function drawDeskTop(g: CanvasRenderingContext2D, d: DeskGeom, f: FrameInfo): void {
  const s = sprites();
  const { x, y, top } = d;
  const v = f.desks.get(d.spot.id);
  const occupied = f.occ.has(d.spot.id) || f.homes.has(d.spot.id);
  const owned = occupied || !!v?.staffId;
  if (top) {
    // keyboard near the sitter, monitor back towards the viewer
    g.drawImage(s.keyboard, x + 11, y + 1);
    g.drawImage(s.monBack, x + 9, y + 6);
  } else {
    g.drawImage(s.monFront, x + 9, y - 6);
    drawScreen(g, screenFor(f, d.spot.id), x + 11, y - 5, 10, 7, f.t, d.seed);
    g.drawImage(s.keyboard, x + 11, y + 11);
  }
  if (!owned && !v) return; // a bare, unassigned desk
  const sl = d.slots;
  // the desk light is a bar on the monitor: the side columns are the owner's things
  if (owned) drawAt(g, screenBarSprite(lampOn(f, d.spot.id), top), sl.lamp);
  if (v) {
    // a top-row desk's things go down with the desk block, under its sitter's halo (podDrawables)
    if (!top) drawDeskThings(g, d, f);
    if (v.delivery) {
      // front-centre and big; while a bottom-row owner sits in front of it (holding their work),
      // only its tray of light shows around them
      if (!top && f.occ.has(d.spot.id)) drawTray(g, sl.delivery);
      else drawDelivery(g, v.delivery.kind, v.delivery.count, sl.delivery, { big: true });
    }
    if (v.withMe) {
      // (v0.3.0) "和你在做": a pale note stuck to the monitor's corner while its person works with the user
      const [nx, ny] = withMeNoteAt(x, y, top);
      g.globalAlpha = v.withMe;
      g.drawImage(withMeNote(), nx, ny);
      g.globalAlpha = 1;
    }
  }
}

let noteSprite: HTMLCanvasElement | null = null;

/** (v0.3.0) the "和你在做" note: a small pale teal paper (never amber: nobody waits) */
function withMeNote(): HTMLCanvasElement {
  noteSprite ??= bake(5, 5, (p) => {
    p.r(0, 0, 5, 5, '#3f7f7b').r(1, 1, 3, 3, '#d4f0ec');
    p.hl(1, 2, 3, '#8fc9c3');
    p.px(4, 0, '#d4f0ec');
  });
  return noteSprite;
}

/** top-left of the "和你在做" note on a desk at (x, y): the monitor's top corner, towards the aisle */
function withMeNoteAt(x: number, y: number, top: boolean): [number, number] {
  return top ? [x + 19, y + 4] : [x + 19, y - 8];
}

/** (v0.3.0) world rect [x, y, w, h] of the "和你在做" note on a pod desk (its label is drawn above it) */
export function withMeNoteRect(world: WorldDef, spotId: string): [number, number, number, number] | null {
  for (const pod of world.pods) {
    const i = pod.desks.indexOf(spotId);
    if (i < 0) continue;
    const d = podDeskGeom(pod, i);
    const [nx, ny] = withMeNoteAt(d.x, d.y, d.top);
    return [nx, ny, 5, 5];
  }
  return null;
}

/** the owner's things on a desk (and the old accent mug of a desk without a person) */
function drawDeskThings(g: CanvasRenderingContext2D, d: DeskGeom, f: FrameInfo): void {
  const v = f.desks.get(d.spot.id);
  if (!v) return;
  const occupied = f.occ.has(d.spot.id) || f.homes.has(d.spot.id);
  const absent = !v.present && !occupied;
  const sl = d.slots;
  // the owner's things step back on an absent desk, and further where work waits to be seen
  g.globalAlpha = (absent ? 0.72 : 1) * (v.delivery ? 0.55 : 1);
  const mugs = sprites().mugs;
  if (v.accent !== null && v.items.length === 0) g.drawImage(mugs[v.accent % mugs.length]!, sl.signature[0] - 2, sl.signature[1] - 6);
  for (const it of v.items) {
    const sp = itemSprite(it);
    if (sp) drawAt(g, sp, slotOf(it, sl));
  }
  g.globalAlpha = 1;
}

function deskLights(l: LightPool, d: DeskGeom, f: FrameInfo): void {
  const mode = screenFor(f, d.spot.id);
  const glow = SCREEN_GLOW[mode];
  if (glow && mode !== 'off') {
    const working = mode !== 'idle' && mode !== 'dim';
    const mx = d.x + 16;
    if (d.top) {
      // the screen faces the sitter: its glow falls on their face and the desk in front of them
      l.add(mx, d.y - 4, working ? 22 : 14, glow, working ? 0.85 : 0.4);
    } else {
      l.add(mx, d.y + 4, working ? 24 : 14, glow, working ? 0.85 : 0.4);
    }
  }
  if (lampOn(f, d.spot.id)) {
    const [lx, ly] = d.slots.lampLight;
    l.add(lx, ly, 24, LIGHT_COLORS.lamp, 0.95);
  }
  // an unviewed deliverable lies in a small, still pool of blue light (well below the waiting amber)
  if (f.desks.get(d.spot.id)?.delivery) {
    const [ax, ay] = d.slots.delivery;
    l.add(ax, ay - 4, 13, '#9cc2ff', 0.55);
  }
}

// ------------------------------------------------------------------ pods

function podBlockSprite(): HTMLCanvasElement {
  return bake(64, 40, (p) => {
    p.r(0, 0, 64, 40, O);
    p.r(1, 1, 62, 31, DESK.top);
    p.hl(1, 1, 62, DESK.hi);
    for (const yy of [6, 11, 21, 27]) p.hl(2, yy, 60, DESK.grain);
    p.hl(1, 16, 62, DESK.seam).hl(1, 17, 62, DESK.hi);
    p.vl(32, 1, 31, DESK.grain);
    p.r(1, 32, 62, 7, DESK.face);
    p.hl(1, 32, 62, DESK.faceHi);
    p.hl(1, 38, 62, DESK.faceLo);
    p.vl(31, 33, 5, DESK.faceLo).vl(32, 33, 5, DESK.faceHi);
    p.r(3, 34, 8, 3, DESK.faceLo).r(53, 34, 8, 3, DESK.faceLo);
  });
}

/** desks: a calm light oak, a touch less orange than the floor planks */
const DESK = { top: '#e6c79c', hi: '#f2dcb8', grain: '#dcbb8e', seam: '#c4a074', face: '#a57b55', faceHi: '#bb9068', faceLo: '#7d5a40' } as const;

/** a long table (`PodDef.bench`): one top of `n` 32 px places side by side, the sitters behind it */
const benchCache = new Map<number, HTMLCanvasElement>();
function benchSprite(n: number): HTMLCanvasElement {
  let c = benchCache.get(n);
  if (c) return c;
  const W = n * 32;
  c = bake(W, 24, (p) => {
    p.r(0, 0, W, 24, O);
    p.r(1, 1, W - 2, 15, DESK.top);
    p.hl(1, 1, W - 2, DESK.hi);
    for (const yy of [6, 11]) p.hl(2, yy, W - 4, DESK.grain);
    for (let xx = 32; xx < W; xx += 32) p.vl(xx, 1, 15, DESK.grain);
    p.r(1, 16, W - 2, 7, DESK.face);
    p.hl(1, 16, W - 2, DESK.faceHi);
    p.hl(1, 22, W - 2, DESK.faceLo);
    p.r(3, 18, 8, 3, DESK.faceLo).r(W - 11, 18, 8, 3, DESK.faceLo);
  });
  benchCache.set(n, c);
  return c;
}

/** where desk `i` of a pod is: left x, surface top y, whether its sitter is behind it */
function podDeskGeom(pod: PodDef, i: number): { x: number; y: number; top: boolean; outerLeft: boolean } {
  const X0 = pod.tx * TILE;
  const Y0 = pod.ty * TILE;
  if (pod.bench) return { x: X0 + i * 32, y: Y0 - 8, top: true, outerLeft: i % 2 === 0 };
  const top = i < 2;
  return { x: X0 + (i % 2) * 32, y: top ? Y0 - 8 : Y0 + 8, top, outerLeft: i % 2 === 0 };
}

function podDrawables(world: WorldDef, pod: PodDef, out: Drawable[]): void {
  const X0 = pod.tx * TILE;
  const Y0 = pod.ty * TILE;
  const block = pod.bench ? benchSprite(pod.desks.length) : podBlockSprite();
  const desks: DeskGeom[] = pod.desks.map((id, i) => {
    const spot = world.spots.find((s) => s.id === id)!;
    const { x, y, top, outerLeft } = podDeskGeom(pod, i);
    return { spot, x, y, top, outerLeft, seed: Math.floor(hash01(pod.index, i) * 1000), slots: deskSlots(x, y, top, outerLeft) };
  });
  out.push({
    y: Y0 - 3,
    draw(g, f) {
      g.drawImage(block, X0, Y0 - 8);
      // the top-row desks' things stand at their far edge, right beside their sitters: drawn
      // before them, so a sitter's halo (the waiting amber) glows over them, not under them
      for (const d of desks) if (d.top) drawDeskThings(g, d, f);
    }
  });
  out.push({
    y: Y0 - 1,
    draw(g, f) {
      for (const d of desks) if (d.top) drawDeskTop(g, d, f);
      for (const d of desks) if (!d.top) drawDeskTop(g, d, f);
    },
    lights(l, f) {
      for (const d of desks) deskLights(l, d, f);
    }
  });
  // name plate (its text is drawn in screen space by the engine overlay)
  const area = world.areas.find((a) => a.pod === pod.index);
  if (!area) return;
  out.push({
    y: pod.bench ? Y0 - 12 : Y0 - 40,
    draw(g, f) {
      const v = f.areas[area.index];
      if (!v) return;
      g.drawImage(plateSprite(v.temp ? 'temp' : v.theme), area.plateX - PLATE.w / 2, area.plateY);
    }
  });
}

/** name plate geometry (world px, relative to `AreaDef.plateX/plateY`) */
export const PLATE = { w: 64, h: 11, textX: 12, textW: 49 } as const;

const plateCache = new Map<string, HTMLCanvasElement>();

/** hanging name plate: cream board, theme colour tab with the theme icon, two cords */
function plateSprite(theme: DepartmentTheme | 'temp'): HTMLCanvasElement {
  let c = plateCache.get(theme);
  if (c) return c;
  const [col, dark] = THEME_COLORS[theme];
  c = bake(PLATE.w, PLATE.h, (p) => {
    p.rbox(0, 0, PLATE.w, PLATE.h, PAL.cream2, O);
    p.r(1, 1, 10, PLATE.h - 2, col).vl(10, 1, PLATE.h - 2, dark);
    p.hl(11, PLATE.h - 2, PLATE.w - 12, PAL.cream0);
    stampThemeIcon(p, theme, 2, 2);
  });
  plateCache.set(theme, c);
  return c;
}

/** theme colours (plate tab, muted): never amber — amber only means "waiting" */
export const THEME_COLORS: Readonly<Record<DepartmentTheme | 'temp', readonly [string, string]>> = {
  finance: ['#6f9e78', '#4f7a5a'],
  data: ['#6f8fc0', '#4f6a98'],
  docs: ['#b49a74', '#8c7454'],
  engineering: ['#8a86a8', '#666283'],
  design: ['#c08a96', '#9a6672'],
  general: ['#9aa58a', '#77826a'],
  temp: ['#9c99ae', '#77748c']
};

/** 7 × 7 theme icon in the plate tab (white on the theme colour) */
function stampThemeIcon(p: Painter, theme: DepartmentTheme | 'temp', x: number, y: number): void {
  const W = PAL.white;
  const rows: Record<DepartmentTheme | 'temp', readonly string[]> = {
    // coin with a ¥/$ bar
    finance: ['.###.', '#.#.#', '##.##', '#.#.#', '.###.', '.....', '.....'],
    // bar chart
    data: ['....#', '..#.#', '..#.#', '#.#.#', '#.#.#', '#####', '.....'],
    // page with lines
    docs: ['####.', '#..##', '#####', '#...#', '#####', '#...#', '#####'],
    // </> brackets
    engineering: ['.....', '.#.#.', '#...#', '.#.#.', '.....', '.....', '.....'],
    // brush
    design: ['...##', '..##.', '.##..', '##...', '#....', '.....', '.....'],
    // leaf
    general: ['..##.', '.####', '#####', '.###.', '#....', '.....', '.....'],
    // clipboard
    temp: ['.###.', '#####', '#...#', '#.#.#', '#...#', '#####', '.....']
  };
  const r = rows[theme];
  for (let j = 0; j < r.length; j++) for (let i = 0; i < r[j]!.length; i++) if (r[j]![i] === '#') p.px(x + 1 + i, y + j, W);
}

// ------------------------------------------------------------------ furniture by kind

/** a chair is pushed in under its desk while nobody uses the desk (§3.1: empty desks rest) */
function chairDrawable(fd: FurnitureDef, world: WorldDef): Drawable {
  const [sx, sy] = (fd.data ?? '0,0').split(',').map(Number) as [number, number];
  const s = sprites();
  const id = world.spots.find((sp) => sp.x === sx && sp.y === sy && (sp.kind === 'desk' || sp.kind === 'meeting'))?.id;
  const inUse = (f: FrameInfo): boolean => !id || f.occ.has(id) || f.homes.has(id);
  if (fd.facing === 'up') return { y: sy + 1, draw: (g, f) => g.drawImage(s.chairUp, sx - 7, sy - 10 - (inUse(f) ? 0 : 4)) };
  return { y: sy - 4, draw: (g, f) => g.drawImage(s.chairDown, sx - 7, sy - 17 + (inUse(f) ? 0 : 3)) };
}

function plantSprites(kind: string): [HTMLCanvasElement, HTMLCanvasElement] {
  const frame = (sway: number): HTMLCanvasElement => {
    if (kind === 'plantTall') {
      return bake(18, 30, (p) => {
        // leaves
        const L = (x: number, y: number, w: number, h: number): void => {
          p.rbox(x, y, w, h, PAL.green1, O);
          p.r(x + 1, y + 1, w - 3, Math.max(1, h - 3), PAL.green2);
          p.px(x + 1, y + 1, PAL.green3);
        };
        L(1 + sway, 3, 8, 7);
        L(9 + sway, 1, 8, 8);
        L(3, 9, 7, 7);
        L(9, 8, 8, 7);
        L(5 + sway, 0, 7, 6);
        p.vl(8, 14, 6, O).vl(9, 12, 7, PAL.green0);
        p.px(4 + sway, 6, PAL.green0).px(13 + sway, 4, PAL.green0).px(6, 12, PAL.green0).px(13, 11, PAL.green0);
        // pot
        p.r(4, 20, 10, 9, O).r(5, 21, 8, 7, '#a88472').hl(5, 21, 8, '#c4a08e').r(5, 26, 8, 2, '#86685a').hl(3, 20, 12, O).hl(4, 21, 10, '#c4a08e');
      });
    }
    if (kind === 'plantBush') {
      return bake(14, 24, (p) => {
        const leaf = (x: number, top: number, c: string): void => {
          p.r(x - 1, top - 1, 3, 17 - top, O);
          p.vl(x, top, 16 - top, c);
          p.px(x, top, PAL.green3);
        };
        leaf(3 + sway, 6, PAL.green1);
        leaf(6, 1, PAL.green2);
        leaf(9 + sway, 3, PAL.green1);
        leaf(5, 8, PAL.green2);
        leaf(11, 9, PAL.green2);
        leaf(8, 5, mixHex(PAL.green2, PAL.yellow, 0.25));
        p.r(2, 15, 11, 9, O).r(3, 16, 9, 7, PAL.cream1).hl(3, 16, 9, PAL.white).r(3, 21, 9, 2, PAL.cream0).hl(3, 18, 9, PAL.teal2);
      });
    }
    if (kind === 'planterLow') {
      // a low trough: a soft divider, never a wall
      return bake(16, 15, (p) => {
        p.rbox(1 + sway, 0, 6, 5, PAL.green2, O);
        p.rbox(7, 1, 8, 5, PAL.green1, O);
        p.px(3 + sway, 1, PAL.green3).px(10, 2, PAL.green3).px(12, 4, PAL.green0);
        p.box(0, 5, 16, 10, '#a49a8e', O);
        p.hl(1, 6, 14, '#bdb4a8').hl(1, 13, 14, '#857c72');
      });
    }
    if (kind === 'planter') {
      return bake(16, 22, (p) => {
        p.rbox(0, 2, 16, 10, PAL.green1, O);
        p.rbox(3 + sway, 0, 7, 6, PAL.green2, O);
        p.rbox(8, 1, 7, 7, PAL.green2, O);
        p.px(4 + sway, 1, PAL.green3).px(10, 2, PAL.green3).px(2, 5, PAL.green3).px(12, 8, PAL.green0).px(6, 7, PAL.green0);
        p.box(0, 10, 16, 12, PAL.wood2, O);
        p.hl(1, 11, 14, PAL.wood3).hl(1, 15, 14, PAL.wood1).hl(1, 20, 14, PAL.wood1);
      });
    }
    // plantSmall
    return bake(12, 16, (p) => {
      p.rbox(1 + sway, 0, 10, 9, PAL.green2, O);
      p.r(2 + sway, 1, 7, 2, PAL.green3).px(7 + sway, 5, PAL.green1).px(3 + sway, 6, PAL.green1);
      p.r(2, 8, 8, 8, O).r(3, 9, 6, 6, PAL.teal2).hl(3, 9, 6, PAL.teal3).r(3, 13, 6, 2, PAL.teal1);
    });
  };
  return [frame(0), frame(1)];
}

function plantDrawable(fd: FurnitureDef): Drawable {
  const [a, b] = plantSprites(fd.kind === 'planter' && fd.data === 'low' ? 'planterLow' : fd.kind);
  const x = fd.tx * TILE + Math.floor((TILE - a.width) / 2);
  const y = fd.ty * TILE + TILE - a.height + (fd.kind === 'planter' ? 0 : -1);
  const phase = hash01(fd.tx, fd.ty) * 4000;
  return {
    y: fd.ty * TILE + 12,
    draw(g, f) {
      const sway = f.reduced ? 0 : Math.floor((f.t + phase) / 1700) % 2;
      g.drawImage(sway ? b : a, x, y);
    }
  };
}

function staticDrawable(img: HTMLCanvasElement, x: number, y: number, sortY: number): Drawable {
  return { y: sortY, draw: (g) => g.drawImage(img, x, y) };
}

/** book spines: soft, varied, never amber */
const SPINES: readonly (readonly [string, string])[] = [
  ['#8faed8', '#6f8fc0'],
  ['#c9b9d6', '#a89abb'],
  ['#9bbfa4', '#7c9f86'],
  ['#d6c6a6', '#b8a684'],
  ['#c99aa6', '#a8788a'],
  ['#a7a3b8', '#86829a']
];

function bookshelf(fd: FurnitureDef): Drawable {
  const img = bake(32, 44, (p) => {
    p.box(0, 0, 32, 44, PAL.wood1, O);
    p.r(2, 2, 28, 40, PAL.wood0);
    const shelves = [2, 15, 28];
    for (const sy of shelves) {
      let x = 3;
      let i = 0;
      while (x < 28) {
        const w = 2 + Math.floor(hash01(sy, i) * 2);
        const h = 8 + Math.floor(hash01(i, sy) * 3);
        const [c, d] = SPINES[Math.floor(hash01(sy * 3, i * 5) * SPINES.length)]!;
        if (x + w > 29) break;
        if (hash01(i * 7, sy) < 0.12) {
          // leaning book
          p.r(x, sy + 11 - 3, 5, 3, O).r(x + 1, sy + 9, 3, 1, c);
          x += 6;
        } else {
          p.r(x, sy + 11 - h, w, h, c).vl(x + w - 1, sy + 11 - h, h, d).hl(x, sy + 11 - h, w, mixHex(c, '#ffffff', 0.3));
          x += w + (hash01(x, sy) < 0.2 ? 1 : 0);
        }
        i++;
      }
      p.r(1, sy + 11, 30, 2, PAL.wood2).hl(1, sy + 11, 30, PAL.wood3);
    }
    p.r(1, 41, 30, 2, PAL.wood2);
    // little plant on top
    p.r(22, 0, 6, 3, O);
  });
  const top = bake(10, 8, (p) => {
    p.rbox(1, 0, 8, 5, PAL.green2, O).px(3, 1, PAL.green3);
    p.r(2, 4, 6, 4, O).r(3, 5, 4, 2, '#a88472');
  });
  const x = fd.tx * TILE;
  const y = fd.ty * TILE + TILE - 44;
  return {
    y: fd.ty * TILE + 14,
    draw(g) {
      g.drawImage(img, x, y);
      g.drawImage(top, x + 21, y - 6);
    }
  };
}

function sofa(fd: FurnitureDef): Drawable {
  const img = bake(60, 28, (p) => {
    const body = SOFA.c;
    const dark = SOFA.d;
    // back
    p.rbox(3, 0, 54, 14, body, O);
    p.hl(4, 1, 52, SOFA.l);
    p.vl(21, 2, 11, dark).vl(39, 2, 11, dark);
    // arms
    p.rbox(0, 6, 7, 20, body, O).hl(1, 7, 5, SOFA.l).vl(5, 8, 16, dark);
    p.rbox(53, 6, 7, 20, body, O).hl(54, 7, 5, SOFA.l).vl(58, 8, 16, dark);
    // seat cushions
    for (let i = 0; i < 3; i++) {
      p.rbox(6 + i * 16, 13, 16, 9, body, O);
      p.hl(7 + i * 16, 14, 14, SOFA.l);
      p.hl(7 + i * 16, 20, 14, dark);
    }
    // base
    p.r(2, 22, 56, 5, O).r(3, 22, 54, 4, SOFA.d).hl(3, 25, 54, SOFA.dd);
    p.r(4, 27, 3, 1, O).r(53, 27, 3, 1, O);
    // pillows (dusty rose / dusty blue: no orange next to the waiting amber)
    p.rbox(8, 6, 9, 8, '#c99aa6', O).hl(9, 7, 6, '#e2c0c8').vl(15, 8, 4, '#a8788a');
    p.rbox(43, 6, 9, 8, '#a9b8d8', O).hl(44, 7, 6, '#ccd6ea').vl(50, 8, 4, '#8394b8');
  });
  const x = fd.tx * TILE + 2;
  const y = fd.ty * TILE + 16 - 28 + 2;
  return { y: fd.ty * TILE + 10, draw: (g) => g.drawImage(img, x, y) };
}

/**
 * A three-seat sofa along a side of the sofa corner, seen from above: its back against the
 * outside, the seats facing the middle. `data` 'e': the back is on the west and it faces east;
 * 'w': mirrored. 2 × 3 tiles.
 */
function sofaSide(fd: FurnitureDef): Drawable {
  const flip = fd.data === 'w';
  const W = 28;
  const img = bake(W, 58, (q) => {
    // every rectangle is given for the east-facing sofa
    const X = (x: number, w: number): number => (flip ? W - x - w : x);
    const body = SOFA.c;
    // far arm
    q.rbox(X(2, 24), 0, 24, 9, body, O).hl(X(3, 22), 1, 22, SOFA.l);
    // back (a tall strip on the outside)
    q.rbox(X(0, 10), 3, 10, 48, body, O).vl(X(1, 1), 4, 46, SOFA.l).vl(X(8, 1), 5, 44, SOFA.d);
    // three seat cushions
    for (let i = 0; i < 3; i++) {
      const y = 8 + i * 14;
      q.rbox(X(9, 17), y, 17, 15, body, O);
      q.hl(X(10, 15), y + 1, 15, SOFA.l);
      q.vl(X(24, 1), y + 2, 11, SOFA.d);
    }
    // near arm with its front face, then the base
    q.rbox(X(2, 24), 48, 24, 7, body, O).hl(X(3, 22), 49, 22, SOFA.l);
    q.r(X(2, 24), 54, 24, 3, O).r(X(3, 22), 54, 22, 2, SOFA.d);
    q.r(X(3, 3), 57, 3, 1, O).r(X(22, 3), 57, 3, 1, O);
    // a pillow at the far end (dusty rose / dusty blue)
    q.rbox(X(11, 9), 10, 9, 8, flip ? '#a9b8d8' : '#c99aa6', O).hl(X(12, 6), 11, 6, flip ? '#ccd6ea' : '#e2c0c8');
  });
  const x = fd.tx * TILE + 2;
  const y = fd.ty * TILE - 6;
  return { y: fd.ty * TILE + 4, draw: (g) => g.drawImage(img, x, y) };
}

/**
 * A three-seat sofa seen from behind (it faces away from the viewer, into the sofa corner): the
 * seats show above its back, and the back covers whoever sits there up to the shoulders. 4 × 1 tiles.
 */
function sofaBack(fd: FurnitureDef): Drawable {
  const img = bake(60, 27, (q) => {
    const body = SOFA.c;
    // seat cushions, seen over the back
    for (let i = 0; i < 3; i++) {
      q.rbox(6 + i * 16, 0, 16, 9, body, O);
      q.hl(7 + i * 16, 1, 14, SOFA.l);
    }
    // arms
    q.rbox(0, 1, 7, 22, body, O).hl(1, 2, 5, SOFA.l).vl(5, 3, 18, SOFA.d);
    q.rbox(53, 1, 7, 22, body, O).hl(54, 2, 5, SOFA.l).vl(58, 3, 18, SOFA.d);
    // the back: its top edge, then its outer face
    q.rbox(3, 6, 54, 17, SOFA.d, O);
    q.r(4, 7, 52, 3, body).hl(4, 7, 52, SOFA.l);
    q.vl(21, 11, 10, SOFA.dd).vl(39, 11, 10, SOFA.dd);
    q.hl(4, 21, 52, SOFA.dd);
    // base
    q.r(2, 23, 56, 3, O).r(3, 23, 54, 2, SOFA.dd);
    q.r(4, 26, 3, 1, O).r(53, 26, 3, 1, O);
  });
  const x = fd.tx * TILE + 2;
  const y = fd.ty * TILE - 12;
  // drawn after the people sitting on it: its back is in front of them
  return { y: fd.ty * TILE + 15, draw: (g) => g.drawImage(img, x, y) };
}

function coffeeTable(fd: FurnitureDef): Drawable {
  const img = bake(30, 14, (p) => {
    p.rbox(0, 0, 30, 9, PAL.wood3, O);
    p.hl(1, 1, 28, PAL.wood4);
    p.r(1, 7, 28, 1, PAL.wood2);
    p.r(2, 9, 2, 5, O).r(26, 9, 2, 5, O).px(2, 13, PAL.wood1);
    // magazine + mug
    p.r(4, 2, 9, 5, O).r(5, 3, 7, 3, PAL.sky).hl(6, 4, 4, PAL.white);
    p.r(20, 1, 4, 5, O).r(21, 2, 2, 3, PAL.cream2).hl(21, 2, 2, PAL.wood1).px(24, 3, O);
  });
  const x = fd.tx * TILE + 1;
  const y = fd.ty * TILE + 16 - 14 - 1;
  return { y: fd.ty * TILE + 13, draw: (g) => g.drawImage(img, x, y) };
}

function counter(fd: FurnitureDef, world: WorldDef): Drawable {
  const W = fd.w * TILE;
  const img = bake(W, 28, (p) => {
    p.r(0, 0, W, 28, O);
    p.r(1, 1, W - 2, 7, '#f3e6cc');
    p.hl(1, 1, W - 2, PAL.white);
    p.hl(1, 7, W - 2, PAL.cream0);
    p.r(1, 8, W - 2, 18, SOFA.d);
    p.hl(1, 8, W - 2, SOFA.c);
    for (let x = 1; x < W - 2; x += 24) {
      p.vl(x + 23, 9, 17, SOFA.dd);
      p.r(x + 10, 12, 4, 1, PAL.grey3);
    }
    p.r(1, 26, W - 2, 1, SOFA.dd);
    // sink basin + tap
    p.r(14, 2, 12, 4, PAL.grey2).r(15, 3, 10, 2, PAL.grey1);
    p.r(19, 0, 2, 2, PAL.grey1);
    // fruit bowl (the tea counter has the microwave there)
    if (fd.data !== 'kitchen') p.r(36, 2, 10, 4, O).r(37, 3, 8, 2, PAL.cream2).px(38, 1, '#c46a64').px(40, 1, PAL.green2).px(42, 1, '#c46a64').px(39, 0, PAL.green3).px(41, 0, '#c46a64');
  });
  const machine = bake(16, 22, (p) => {
    p.rbox(1, 0, 14, 18, PAL.grey0, O);
    p.hl(2, 1, 12, PAL.grey1);
    p.r(3, 3, 10, 4, '#8a6f7a').hl(3, 3, 10, '#a8909a');
    p.px(10, 4, '#9fd6b0').px(4, 5, PAL.white);
    p.r(5, 9, 6, 2, PAL.grey1).r(7, 11, 2, 1, PAL.grey2);
    p.r(4, 12, 8, 1, PAL.grey1);
    p.r(5, 13, 5, 4, O).r(6, 14, 3, 2, PAL.cream2).hl(6, 14, 3, PAL.wood1);
    p.r(0, 18, 16, 3, O).r(1, 18, 14, 2, PAL.grey1);
  });
  const x = fd.tx * TILE;
  const y = fd.ty * TILE + 16 - 28;
  const mx = x + (world.name === 'office' ? 4 * TILE : 0);
  const micro = fd.data === 'kitchen' ? microwaveSprite() : null;
  return {
    y: fd.ty * TILE + 15,
    draw(g, f) {
      g.drawImage(img, x, y);
      if (micro) g.drawImage(micro, x + 36, y - 9);
      g.drawImage(machine, mx, y - 14);
      if (!f.reduced) {
        // steam
        g.fillStyle = 'rgba(255,250,240,0.75)';
        for (let i = 0; i < 3; i++) {
          const age = (f.t + i * 700) % 2100;
          const sy = y - 2 - Math.floor(age / 180);
          const sx = mx + 7 + Math.round(Math.sin(age / 260 + i) * 1.5);
          if (age < 1700) g.fillRect(sx, sy, 1, 2);
        }
      }
    },
    lights(l) {
      l.add(mx + 8, y - 8, 14, LIGHT_COLORS.red, 0.6);
    }
  };
}

function waterCooler(fd: FurnitureDef): Drawable {
  const img = bake(12, 30, (p) => {
    p.rbox(2, 0, 8, 11, PAL.sky, O);
    p.r(3, 1, 2, 8, PAL.sky1).hl(3, 1, 6, PAL.sky1);
    p.r(4, 10, 4, 2, O);
    p.box(0, 11, 12, 18, PAL.grey3, O);
    p.vl(10, 12, 16, PAL.grey2);
    p.r(3, 14, 2, 2, PAL.blue).r(7, 14, 2, 2, PAL.red);
    p.r(3, 18, 6, 4, PAL.grey1).hl(3, 18, 6, PAL.grey0);
    p.r(1, 28, 10, 2, O);
  });
  const x = fd.tx * TILE + 2;
  const y = fd.ty * TILE + 16 - 30;
  return staticDrawable(img, x, y, fd.ty * TILE + 14);
}

function serverRack(fd: FurnitureDef): Drawable {
  const img = bake(16, 34, (p) => {
    p.box(0, 0, 16, 34, PAL.grey0, O);
    p.hl(1, 1, 14, PAL.grey1);
    for (let i = 0; i < 6; i++) {
      const yy = 3 + i * 5;
      p.r(2, yy, 12, 4, '#2a2836').hl(2, yy, 12, '#4a4858');
      p.r(9, yy + 1, 4, 2, '#1d1b26');
    }
    p.r(2, 32, 3, 2, O).r(11, 32, 3, 2, O);
  });
  const x = fd.tx * TILE;
  const y = fd.ty * TILE + 16 - 34;
  const v = fd.variant ?? 0;
  return {
    y: fd.ty * TILE + 15,
    draw(g, f) {
      g.drawImage(img, x, y);
      const rate = 1.2 + f.running * 2.2;
      const tick = Math.floor((f.t / 1000) * rate);
      for (let i = 0; i < 6; i++) {
        for (let k = 0; k < 3; k++) {
          const on = hash01(tick + k * 13, v * 31 + i * 7) > (f.running > 0 ? 0.35 : 0.55);
          const kind = hash01(v * 5 + k, i);
          g.fillStyle = !on ? '#2a3230' : kind < 0.6 ? '#7fc79a' : kind < 0.85 ? '#8fb8c8' : '#9aa8d0';
          g.fillRect(x + 3 + k * 2, y + 4 + i * 5, 1, 1);
        }
      }
    },
    lights(l, f) {
      l.add(x + 8, y + 16, 14 + Math.min(6, f.running), LIGHT_COLORS.green, 0.35);
    }
  };
}

function simpleBake(kind: string): HTMLCanvasElement | null {
  switch (kind) {
    case 'crate':
      return bake(14, 13, (p) => {
        p.box(0, 0, 14, 13, '#d3a46a', O);
        p.r(1, 1, 12, 3, '#e8bf86').hl(1, 4, 12, '#b98a52').vl(6, 1, 11, '#c49660').r(5, 1, 3, 3, PAL.cream1);
        p.r(2, 7, 3, 3, '#b98a52');
      });
    case 'printer':
      return bake(30, 22, (p) => {
        p.r(2, 14, 26, 8, O).r(3, 15, 24, 6, PAL.grey1).hl(3, 15, 24, PAL.grey2);
        p.rbox(0, 4, 30, 12, PAL.grey3, O);
        p.hl(1, 5, 28, PAL.white).r(4, 8, 22, 2, PAL.grey1).r(21, 11, 6, 3, PAL.grey0);
        p.px(22, 12, PAL.green3).px(24, 12, PAL.teal3);
        p.r(6, 0, 18, 5, O).r(7, 1, 16, 4, PAL.white).hl(8, 2, 10, PAL.grey3);
      });
    case 'cabinet':
      return bake(14, 24, (p) => {
        p.box(0, 0, 14, 24, PAL.grey2, O);
        p.hl(1, 1, 12, PAL.grey3);
        for (let i = 0; i < 3; i++) {
          p.r(1, 3 + i * 7, 12, 1, PAL.grey1);
          p.r(5, 5 + i * 7, 4, 1, PAL.grey0);
          p.px(6, 4 + i * 7, PAL.white);
        }
      });
    case 'trash':
      return bake(8, 10, (p) => {
        p.r(0, 0, 8, 2, O).r(1, 2, 6, 8, O).r(2, 2, 4, 7, PAL.grey1).vl(3, 3, 5, PAL.grey2).px(2, 0, PAL.white).px(4, 0, PAL.cream1);
      });
    case 'coatRack':
      return bake(12, 32, (p) => {
        p.vl(5, 2, 28, O).vl(6, 2, 28, PAL.wood1);
        p.r(2, 30, 8, 2, O);
        p.r(1, 1, 10, 2, O);
        p.rbox(0, 3, 6, 13, '#8f9cb8', O).vl(4, 4, 10, '#6f7c98');
        p.rbox(7, 3, 5, 10, '#a98a8a', O);
        p.rbox(3, 3, 6, 5, '#c9b9d6', O);
      });
    case 'bench':
      return bake(32, 14, (p) => {
        p.rbox(0, 0, 32, 6, PAL.wood3, O);
        p.hl(1, 1, 30, PAL.wood4).hl(1, 4, 30, PAL.wood2);
        p.r(2, 6, 3, 8, O).r(27, 6, 3, 8, O).r(3, 6, 1, 7, PAL.wood1).r(28, 6, 1, 7, PAL.wood1);
      });
    case 'fan':
      return null;
    case 'umbrellaStand':
      return umbrellaStandSprite();
    case 'extinguisher':
      return extinguisherSprite();
    case 'fridge':
      return fridgeSprite();
    case 'recycleBins':
      return recycleBinsSprite();
    case 'sideTable':
      return sideTableSprite(0);
    case 'beanbag':
      return null;
    case 'barStool':
      return bake(10, 12, (p) => {
        p.rbox(0, 0, 10, 4, CHAIR.c, O).hl(1, 1, 8, CHAIR.l);
        p.vl(4, 4, 7, O).vl(5, 4, 7, PAL.grey1).r(2, 10, 6, 2, O);
      });
    default:
      return null;
  }
}

function beanbag(fd: FurnitureDef): Drawable {
  const colors: [string, string][] = [
    ['#8faab8', '#6f8a98'],
    ['#c4a0ae', '#a07c8a']
  ];
  const [c, d] = colors[(fd.variant ?? 0) % 2]!;
  const img = bake(18, 13, (p) => {
    p.ellipse(9, 7, 8, 5, O);
    p.ellipse(9, 7, 7, 4, c);
    p.ellipse(10, 9, 6, 2, d);
    p.r(5, 3, 4, 1, mixHex(c, '#ffffff', 0.35));
  });
  const x = fd.tx * TILE - 1;
  const y = fd.ty * TILE + 3;
  return staticDrawable(img, x, y, fd.ty * TILE + 11);
}

function fan(fd: FurnitureDef): Drawable {
  const base = bake(12, 20, (p) => {
    p.vl(5, 10, 8, O).vl(6, 10, 8, PAL.grey2);
    p.r(2, 18, 8, 2, O).r(3, 18, 6, 1, PAL.grey1);
    p.ellipse(6, 6, 5, 5, O);
    p.ellipse(6, 6, 4, 4, PAL.grey3);
  });
  const blades = [0, 1].map((k) =>
    bake(12, 12, (p) => {
      if (k === 0) p.r(5, 2, 2, 8, PAL.sky).r(2, 5, 8, 2, PAL.sky);
      else p.line(3, 3, 8, 8, PAL.sky).line(8, 3, 3, 8, PAL.sky).line(4, 3, 9, 8, PAL.sky).line(9, 3, 4, 8, PAL.sky);
      p.r(5, 5, 2, 2, PAL.grey0);
    })
  );
  const x = fd.tx * TILE + 2;
  const y = fd.ty * TILE + 16 - 20;
  return {
    y: fd.ty * TILE + 14,
    draw(g, f) {
      g.drawImage(base, x, y);
      g.drawImage(blades[f.reduced ? 0 : Math.floor(f.t / 90) % 2]!, x, y);
    }
  };
}

function floorLamp(fd: FurnitureDef): Drawable {
  const img = bake(12, 32, (p) => {
    p.r(1, 0, 10, 8, O).r(2, 1, 8, 6, PAL.cream1).hl(2, 1, 8, PAL.white).hl(2, 6, 8, PAL.cream0);
    p.vl(5, 8, 22, O).vl(6, 8, 22, PAL.grey2);
    p.r(2, 29, 8, 3, O).r(3, 30, 6, 1, PAL.grey1);
  });
  const lit = bake(12, 8, (p) => {
    p.r(1, 0, 10, 8, O).r(2, 1, 8, 6, '#fbf0d9').hl(2, 6, 8, '#f1dfb8');
  });
  const x = fd.tx * TILE + 2;
  const y = fd.ty * TILE + 16 - 32;
  return {
    y: fd.ty * TILE + 14,
    draw(g, f) {
      g.drawImage(img, x, y);
      if (f.light.ceiling > 0.1) g.drawImage(lit, x, y);
    },
    lights(l, f) {
      if (f.light.ceiling > 0.1) l.add(x + 6, y + 10, 56, LIGHT_COLORS.warm, 0.9 * f.light.ceiling);
    }
  };
}

function meetingTable(fd: FurnitureDef, world: WorldDef): Drawable[] {
  const W = fd.w * TILE;
  const X0 = fd.tx * TILE;
  const Y0 = fd.ty * TILE;
  const img = bake(W, 40, (p) => {
    p.r(0, 0, W, 40, O);
    // the light oak of the desks (the dark wood was the warmest block of the room)
    p.r(1, 1, W - 2, 31, DESK.top);
    p.hl(1, 1, W - 2, DESK.hi);
    for (const yy of [8, 15, 23]) p.hl(2, yy, W - 4, DESK.grain);
    p.r(1, 32, W - 2, 7, DESK.face).hl(1, 32, W - 2, DESK.faceHi).hl(1, 38, W - 2, DESK.faceLo);
    p.r(3, 33, 3, 6, DESK.faceLo).r(W - 6, 33, 3, 6, DESK.faceLo);
    // centre runner + a small leafy plant in a clay pot
    p.r(W / 2 - 14, 12, 28, 8, PAL.cream1).hl(W / 2 - 14, 19, 28, PAL.cream0);
    p.rbox(W / 2 - 6, 9, 6, 5, PAL.green1, O).rbox(W / 2, 8, 6, 6, PAL.green2, O).rbox(W / 2 - 3, 6, 6, 5, PAL.green2, O);
    p.px(W / 2 - 1, 7, PAL.green3).px(W / 2 + 2, 9, PAL.green3).px(W / 2 - 4, 10, PAL.green3);
    p.r(W / 2 - 3, 14, 6, 5, O).r(W / 2 - 2, 15, 4, 3, '#a88472').hl(W / 2 - 2, 15, 4, '#c4a08e');
  });
  const laptops = world.spots.filter((s) => (s.kind === 'meeting' || s.kind === 'laptop') && s.tx >= fd.tx && s.tx < fd.tx + fd.w && (s.ty === fd.ty - 1 || s.ty === fd.ty + fd.h));
  const s = sprites();
  return [
    { y: Y0 - 3, draw: (g) => g.drawImage(img, X0, Y0 - 8) },
    {
      y: Y0 - 1,
      draw(g, f) {
        for (const sp of laptops) {
          const a = f.occ.get(sp.id);
          if (!a) continue;
          if (sp.facing === 'down') g.drawImage(s.laptopBack, sp.x - 6, Y0 - 5);
          else {
            g.drawImage(s.laptopFront, sp.x - 6, Y0 + 14);
            drawScreen(g, a.beh.screen, sp.x - 5, Y0 + 15, 10, 5, f.t, sp.tx);
          }
        }
        // (WP11b) an intern's report stays on the table where they sat, like a deliverable on a desk
        // reports are kept per intern, so one chair can have several: each further sheet lies a
        // little to the side of the one before, so the table shows as many sheets as the board counts
        const stacked = f.meetingReports.length > 1 ? new Map<string, number>() : null;
        let pile = 0;
        for (const id of f.meetingReports) {
          if (id === REPORT_STACK) {
            // interns that worked without a chair: their sheets pile up at the lead's (left) end
            g.drawImage(reportSprite(), X0 + 3 + pile * 2, Y0 + 3 - pile * 2);
            pile++;
            continue;
          }
          const sp = laptops.find((x) => x.id === id);
          if (!sp) continue;
          const n = stacked?.get(id) ?? 0;
          stacked?.set(id, n + 1);
          // beside the laptop place, so it shows whether or not the seat is taken again
          g.drawImage(reportSprite(), sp.x + 1 + n * 3, (sp.facing === 'down' ? Y0 - 3 : Y0 + 16) - n);
        }
      },
      lights(l, f) {
        for (const sp of laptops) {
          const a = f.occ.get(sp.id);
          const glow = a ? SCREEN_GLOW[a.beh.screen] : null;
          if (glow) l.add(sp.x, sp.facing === 'down' ? Y0 - 4 : Y0 + 18, 20, glow, 0.8);
        }
      }
    }
  ];
}

let reportImg: HTMLCanvasElement | null = null;
/** (WP11b) a handed-in report on the meeting table: a white sheet (9 × 7) with lines and a blue clip */
function reportSprite(): HTMLCanvasElement {
  if (!reportImg) {
    reportImg = bake(9, 7, (p) => {
      p.r(0, 0, 9, 7, O).r(1, 1, 7, 5, PAL.white);
      p.hl(2, 2, 5, '#b9c2d4').hl(2, 4, 4, '#b9c2d4');
      p.r(3, 0, 3, 2, '#5f8fd6');
    });
  }
  return reportImg;
}

/** (WP11) the standing desk of an overflow place (`extra:` homes): where its deliverable lies */
export function standDeskAnchor(x: number, y: number): [number, number] {
  return [x + 9, y - 5];
}

/**
 * (WP11) A standing desk for someone with no desk, stool or standing place left (Seating's
 * synthetic `extra:` homes): a narrow high table in front of them with a laptop, and their
 * deliverable at its right end — small while they stand there, the full size once they are away.
 * Drawn just after its person (y + 1): the table is in front of them.
 */
export function standDeskDrawable(spotId: string, x: number, y: number): Drawable {
  const X = Math.round(x);
  const Y = Math.round(y);
  return {
    y: Y + 1,
    draw(g, f) {
      const s = sprites();
      g.drawImage(standDeskSprite(), X - 13, Y - 12);
      const here = f.occ.get(spotId);
      if (here) {
        g.drawImage(s.laptopBack, X - 6, Y - 19);
      }
      const dv = f.desks.get(spotId)?.delivery;
      if (dv) drawDelivery(g, dv.kind, dv.count, standDeskAnchor(X, Y), { big: !here, badgeLeft: !!here });
    },
    lights(l, f) {
      const a = f.occ.get(spotId);
      const glow = a ? SCREEN_GLOW[a.beh.screen] : null;
      if (glow) l.add(X, Y - 14, 16, glow, 0.7);
      if (f.desks.get(spotId)?.delivery) {
        const [ax, ay] = standDeskAnchor(X, Y);
        l.add(ax, ay - 4, 13, '#9cc2ff', 0.55);
      }
    }
  };
}

let standDeskImg: HTMLCanvasElement | null = null;
function standDeskSprite(): HTMLCanvasElement {
  // 26 × 14: a light-oak top (3 rows) and its front edge, two slim legs
  if (!standDeskImg) {
    standDeskImg = bake(26, 14, (p) => {
      p.r(0, 0, 26, 5, O).r(1, 1, 24, 2, DESK.top).hl(1, 1, 24, DESK.hi).hl(1, 3, 24, DESK.face);
      p.r(3, 5, 2, 9, O).r(21, 5, 2, 9, O).vl(3, 5, 8, PAL.grey2).vl(21, 5, 8, PAL.grey2);
      p.r(5, 12, 16, 1, 'rgba(43,29,43,0.18)');
    });
  }
  return standDeskImg;
}

/** (WP11) the temporary group's hot desk: a long bar table, a laptop per occupied stool */
function hotDesk(fd: FurnitureDef, world: WorldDef): Drawable[] {
  const W = fd.w * TILE;
  const X0 = fd.tx * TILE;
  const Y0 = fd.ty * TILE;
  const img = bake(W, 22, (p) => {
    p.r(0, 0, W, 22, O);
    p.r(1, 1, W - 2, 13, DESK.top).hl(1, 1, W - 2, DESK.hi).hl(2, 7, W - 4, DESK.grain);
    p.r(1, 14, W - 2, 7, DESK.face).hl(1, 14, W - 2, DESK.faceHi).hl(1, 20, W - 2, DESK.faceLo);
    for (let x = 16; x < W - 2; x += 16) p.vl(x, 15, 5, DESK.faceLo);
  });
  const spots = world.spots.filter((s) => s.kind === 'laptop' && s.ty === fd.ty + 1 && s.tx >= fd.tx && s.tx < fd.tx + fd.w);
  const s = sprites();
  return [
    { y: Y0 + 14, draw: (g) => g.drawImage(img, X0, Y0) },
    {
      y: Y0 + 15,
      draw(g, f) {
        for (const sp of spots) {
          const a = f.occ.get(sp.id);
          if (!a) continue;
          g.drawImage(s.laptopFront, sp.x - 6, Y0 + 2);
          drawScreen(g, a.beh.screen, sp.x - 5, Y0 + 3, 10, 5, f.t, sp.tx);
        }
        for (const sp of spots) {
          const dv = f.desks.get(sp.id)?.delivery;
          if (dv) drawDelivery(g, dv.kind, dv.count, [sp.x + 3, Y0 + 13], { big: !f.occ.has(sp.id) });
        }
      },
      lights(l, f) {
        for (const sp of spots) {
          const a = f.occ.get(sp.id);
          const glow = a ? SCREEN_GLOW[a.beh.screen] : null;
          if (glow) l.add(sp.x, Y0 + 8, 18, glow, 0.8);
        }
      }
    }
  ];
}

function glassWallH(world: WorldDef): Drawable[] {
  const out: Drawable[] = [];
  for (let y = 0; y < world.rows; y++) {
    const row = world.tiles[y] ?? '';
    let x = 0;
    while (x < world.cols) {
      if (row[x] !== 'G' || (row[x - 1] !== 'G' && row[x + 1] !== 'G')) {
        x++;
        continue;
      }
      const start = x;
      while (row[x] === 'G') x++;
      const len = x - start;
      const px0 = start * TILE;
      const W = len * TILE;
      const base = y * TILE + 10;
      const img = bake(W, 28, (p) => {
        p.r(0, 0, W, 2, O).hl(0, 1, W, PAL.grey3);
        p.r(0, 2, W, 22, 'rgba(160, 215, 235, 0.28)');
        for (let i = 0; i < W; i += 32) {
          p.vl(i, 2, 22, O).vl(i + 1, 2, 22, PAL.grey2);
          p.line(i + 6, 20, i + 14, 6, 'rgba(255,255,255,0.45)');
          p.line(i + 9, 21, i + 16, 9, 'rgba(255,255,255,0.3)');
        }
        p.vl(W - 1, 2, 22, O);
        p.r(0, 24, W, 3, O).hl(0, 24, W, PAL.grey2).hl(0, 25, W, PAL.grey1);
      });
      out.push(staticDrawable(img, px0, base - 26, base));
    }
  }
  return out;
}

function halfWall(world: WorldDef): Drawable[] {
  const out: Drawable[] = [];
  for (let y = 0; y < world.rows; y++) {
    const row = world.tiles[y] ?? '';
    const start = row.indexOf('h');
    if (start < 0) continue;
    let end = start;
    while (row[end] === 'h') end++;
    const W = (end - start) * TILE;
    const img = bake(W, 18, (p) => {
      p.r(0, 0, W, 18, O);
      p.r(0, 1, W - 1, 3, PAL.wood3).hl(0, 1, W - 1, PAL.wood4);
      p.r(0, 4, W - 1, 13, PAL.plum2).hl(0, 4, W - 1, PAL.plum1);
      for (let x = 8; x < W; x += 16) p.vl(x, 6, 10, PAL.plum1);
      p.hl(0, 16, W - 1, PAL.plum0);
    });
    out.push(staticDrawable(img, start * TILE, y * TILE - 2, y * TILE + 15));
  }
  return out;
}

// ------------------------------------------------------------------ wall items (drawn after the static layer)

export interface WallItem {
  draw(g: CanvasRenderingContext2D, f: FrameInfo): void;
  lights?(l: LightPool, f: FrameInfo): void;
}

const skyCache = new Map<string, string[]>();
function skyRows(top: string, bottom: string, n: number): string[] {
  const key = `${top}${bottom}${n}`;
  let rows = skyCache.get(key);
  if (!rows) {
    rows = [];
    for (let i = 0; i < n; i++) rows.push(mixHex(top, bottom, i / Math.max(1, n - 1)));
    if (skyCache.size > 32) skyCache.clear();
    skyCache.set(key, rows);
  }
  return rows;
}

function windowItem(fd: FurnitureDef): WallItem {
  const x = fd.tx * TILE + 1;
  const y = 10;
  const W = 30;
  const H = 26;
  const frame = bake(W, H + 4, (p) => {
    p.r(0, 0, W, H, O);
    p.r(1, 1, W - 2, H - 2, PAL.cream2);
    p.r(3, 3, W - 6, H - 6, 'rgba(0,0,0,0)');
    p.g.clearRect(3, 3, W - 6, H - 6);
    p.vl(14, 3, H - 6, PAL.cream2).vl(15, 3, H - 6, PAL.cream0);
    p.hl(3, 12, W - 6, PAL.cream2).hl(3, 13, W - 6, PAL.cream0);
    // sill
    p.r(-1, H - 1, W + 2, 4, O).r(0, H - 1, W, 2, PAL.wood3).hl(0, H - 1, W, PAL.wood4).hl(0, H + 1, W, PAL.wood1);
  });
  const v = fd.variant ?? 0;
  return {
    draw(g, f) {
      const L = f.light;
      const rows = skyRows(mixHex(L.skyTop, '#8f8aa6', 0.35), mixHex(L.skyBottom, '#8f8aa6', 0.35), H - 6);
      for (let i = 0; i < rows.length; i++) {
        g.fillStyle = rows[i]!;
        g.fillRect(x + 3, y + 3 + i, W - 6, 1);
      }
      // distant skyline
      g.fillStyle = L.darkness > 0.5 ? '#1d2140' : mixHex(L.skyBottom, '#5a6488', 0.55);
      for (let i = 0; i < W - 6; i++) {
        const h = 2 + Math.floor(hash01(i >> 2, v + 3) * 6);
        g.fillRect(x + 3 + i, y + H - 3 - h, 1, h);
      }
      if (L.city > 0.05) {
        // the city's lit windows: pale, never amber
        for (let i = 0; i < 8; i++) {
          const wx = Math.floor(hash01(i, v + 11) * (W - 8));
          const wy = H - 4 - Math.floor(hash01(v + 2, i) * 5);
          if (hash01(i, Math.floor(f.now / 60000)) < L.city * 0.8) {
            g.fillStyle = i % 3 === 0 ? '#bcd4f0' : '#e9dfc6';
            g.fillRect(x + 4 + wx, y + wy, 1, 1);
          }
        }
      }
      if (L.stars > 0) {
        g.globalAlpha = L.stars;
        g.fillStyle = '#fffaf0';
        for (let i = 0; i < 7; i++) {
          const sx = Math.floor(hash01(i, v) * (W - 7));
          const sy = Math.floor(hash01(v, i + 5) * 9);
          if (f.reduced || hash01(i + v, Math.floor(f.t / 700)) > 0.18) g.fillRect(x + 3 + sx, y + 3 + sy, 1, 1);
        }
        g.globalAlpha = 1;
      }
      // sun / moon in the 2nd window
      if (v === 1 || v === 2) {
        const oy = y + 3 + Math.floor(L.orbY * (H - 12));
        const ox = x + (v === 1 ? 18 : 6);
        g.fillStyle = L.orb;
        g.fillRect(ox, oy, 4, 4);
        g.fillRect(ox - 1, oy + 1, 6, 2);
        g.fillRect(ox + 1, oy - 1, 2, 6);
        if (L.moon) {
          g.fillStyle = L.skyTop;
          g.fillRect(ox + 2, oy, 2, 3);
        }
      }
      // clouds (day)
      if (L.darkness < 0.6) {
        g.globalAlpha = 1 - L.darkness;
        g.fillStyle = '#ffffff';
        const drift = f.reduced ? 0 : f.t / 1800;
        for (let c = 0; c < 2; c++) {
          const span = W - 6 + 12;
          const cx = Math.floor((hash01(c, v) * span + drift * (c + 1)) % span) - 6;
          const cy = 4 + Math.floor(hash01(v, c) * 8);
          for (const [dx, dy, w] of CLOUD) {
            const x0 = Math.max(0, cx + dx);
            const x1 = Math.min(W - 6, cx + dx + w);
            if (x1 > x0) g.fillRect(x + 3 + x0, y + 3 + cy + dy, x1 - x0, 1);
          }
        }
        g.globalAlpha = 1;
      }
      g.drawImage(frame, x, y);
    },
    lights(l, f) {
      if (f.light.darkness > 0.3) l.add(x + 15, y + 30, 26, LIGHT_COLORS.moon, 0.55);
      l.add(x + 15, y + 13, 18, f.light.skyBottom, 0.6);
    }
  };
}

const CLOUD: readonly (readonly [number, number, number])[] = [
  [2, 0, 4],
  [0, 1, 9],
  [1, 2, 6]
];

function clockItem(fd: FurnitureDef): WallItem {
  const x = fd.tx * TILE + 1;
  const y = 12;
  const face = bake(15, 15, (p) => {
    p.ellipse(7, 7, 7, 7, O);
    p.ellipse(7, 7, 6, 6, PAL.plum2);
    p.ellipse(7, 7, 5, 5, PAL.cream2);
    p.px(7, 2, PAL.plum1).px(7, 12, PAL.plum1).px(2, 7, PAL.plum1).px(12, 7, PAL.plum1);
  });
  return {
    draw(g, f) {
      g.drawImage(face, x, y);
      const mins = (f.hour * 60) % 60;
      const hours = f.hour % 12;
      const p = new Painter(g);
      const cx = x + 7;
      const cy = y + 7;
      const ma = (mins / 60) * Math.PI * 2;
      const ha = (hours / 12) * Math.PI * 2;
      p.line(cx, cy, cx + Math.sin(ma) * 4.6, cy - Math.cos(ma) * 4.6, PAL.grey0);
      p.line(cx, cy, cx + Math.sin(ha) * 3, cy - Math.cos(ha) * 3, PAL.ink);
      p.px(cx, cy, PAL.red);
    }
  };
}

function tvItem(fd: FurnitureDef): WallItem {
  const x = fd.tx * TILE + 1;
  const y = 9;
  const frame = bake(46, 30, (p) => {
    p.r(0, 0, 46, 28, O);
    p.r(1, 1, 44, 26, PAL.grey0);
    p.hl(1, 1, 44, PAL.grey1);
    p.r(20, 28, 6, 2, O);
  });
  return {
    draw(g, f) {
      g.drawImage(frame, x, y);
      const sx = x + 3;
      const sy = y + 3;
      // no counters on the meeting room's screen: a neutral slide while a meeting runs, otherwise
      // a dark standby screen
      if (f.meetingLights) {
        g.fillStyle = '#e9edf3';
        g.fillRect(sx, sy, 40, 22);
        g.fillStyle = '#6f8fc0';
        g.fillRect(sx, sy, 40, 4);
        g.fillStyle = '#9aa4b8';
        g.fillRect(sx + 3, sy + 7, 16, 1);
        g.fillRect(sx + 3, sy + 10, 13, 1);
        g.fillRect(sx + 3, sy + 13, 15, 1);
        g.fillRect(sx + 3, sy + 16, 10, 1);
        // a picture placeholder: a hill under a pale sky
        g.fillStyle = '#c9dbe9';
        g.fillRect(sx + 23, sy + 7, 14, 11);
        g.fillStyle = '#86b086';
        g.fillRect(sx + 23, sy + 14, 14, 4);
        g.fillRect(sx + 26, sy + 12, 6, 2);
        g.fillStyle = PAL.white;
        g.fillRect(sx + 33, sy + 9, 2, 2);
      } else {
        g.fillStyle = '#20263a';
        g.fillRect(sx, sy, 40, 22);
        g.fillStyle = '#2a3148';
        g.fillRect(sx + 2, sy + 2, 14, 1);
        g.fillStyle = '#5f7fae';
        g.fillRect(sx + 38, sy + 20, 1, 1);
      }
    },
    lights(l, f) {
      if (f.meetingLights) l.add(x + 23, y + 18, 40, LIGHT_COLORS.tv, 0.9);
    }
  };
}

function whiteboardItem(fd: FurnitureDef): WallItem {
  const x = fd.tx * TILE + 2;
  const y = 9;
  const W = fd.w * TILE - 4;
  const H = 30;
  const frame = bake(W, H + 3, (p) => {
    p.r(0, 0, W, H, O);
    p.r(1, 1, W - 2, H - 2, PAL.grey3);
    p.r(2, 2, W - 4, H - 4, '#fbfbf4');
    p.r(4, H, W - 8, 3, O).r(5, H, W - 10, 2, PAL.grey2);
    p.r(10, H - 1, 6, 1, PAL.red).r(18, H - 1, 6, 1, PAL.blue).r(26, H - 1, 6, 1, PAL.green1);
  });
  return {
    draw(g, f) {
      g.drawImage(frame, x, y);
      const b = f.board;
      if (!b || b.todos.length === 0) {
        // a doodle: a little mind map and a few written lines (no chart)
        const p = new Painter(g);
        p.r(x + 14, y + 11, 8, 5, PAL.blue).r(x + 15, y + 12, 6, 3, '#fbfbf4');
        p.line(x + 13, y + 13, x + 7, y + 8, PAL.blue).line(x + 13, y + 14, x + 6, y + 20, PAL.blue).line(x + 22, y + 12, x + 28, y + 7, PAL.blue).line(x + 22, y + 15, x + 29, y + 20, PAL.blue);
        p.r(x + 4, y + 6, 4, 3, PAL.green1).r(x + 4, y + 20, 4, 3, '#c08a96').r(x + 28, y + 5, 4, 3, PAL.green1).r(x + 29, y + 20, 4, 3, PAL.blue);
        p.hl(x + 38, y + 7, 16, PAL.navy).hl(x + 38, y + 11, 12, PAL.grey1).hl(x + 38, y + 15, 14, PAL.grey1).hl(x + 38, y + 19, 9, PAL.grey1);
        return;
      }
      g.fillStyle = PAL.teal1;
      g.fillRect(x + 4, y + 4, W - 8, 1);
      const n = Math.min(4, b.todos.length);
      for (let i = 0; i < n; i++) {
        const td = b.todos[i]!;
        const ry = y + 7 + i * 5;
        g.fillStyle = td.status === 'completed' ? PAL.green1 : td.status === 'in_progress' ? PAL.blue : PAL.grey1;
        g.fillRect(x + 5, ry, 3, 3);
        g.fillStyle = '#fbfbf4';
        if (td.status !== 'completed') g.fillRect(x + 6, ry + 1, 1, 1);
        const len = Math.min(W - 16, 8 + td.content.length * 2);
        g.fillStyle = td.status === 'completed' ? PAL.grey2 : td.status === 'in_progress' ? PAL.navy : PAL.grey1;
        g.fillRect(x + 10, ry + 1, len, 1);
      }
    }
  };
}

function elevatorItem(fd: FurnitureDef): WallItem {
  const x = fd.tx * TILE + 1;
  const y = 6;
  const frame = bake(46, 42, (p) => {
    p.r(0, 0, 46, 42, O);
    p.r(1, 1, 44, 41, PAL.grey2);
    p.hl(1, 1, 44, PAL.grey3);
    p.r(5, 9, 36, 33, O);
    // floor indicator
    p.r(15, 2, 16, 6, O).r(16, 3, 14, 4, '#1d1b26');
    // call buttons
    p.r(41, 20, 3, 7, O).px(42, 22, '#e8e2f4').px(42, 24, PAL.grey3);
  });
  const inside = bake(34, 32, (p) => {
    p.r(0, 0, 34, 32, '#7b5f4a');
    p.r(0, 0, 34, 3, '#ffe3a3');
    p.r(0, 24, 34, 8, '#5e4636');
    p.vl(0, 0, 32, '#5e4636').vl(33, 0, 32, '#5e4636');
  });
  return {
    draw(g, f) {
      g.drawImage(frame, x, y);
      g.drawImage(inside, x + 6, y + 10);
      const open = Math.round(f.doorOpen * 16);
      const dw = 17 - open;
      g.fillStyle = PAL.grey3;
      if (dw > 0) {
        g.fillRect(x + 6, y + 10, dw, 32);
        g.fillRect(x + 40 - dw, y + 10, dw, 32);
        g.fillStyle = PAL.grey2;
        g.fillRect(x + 6 + dw - 1, y + 10, 1, 32);
        g.fillRect(x + 40 - dw, y + 10, 1, 32);
        g.fillStyle = '#ffffff';
        g.fillRect(x + 7, y + 11, 1, 30);
      }
      // indicator arrow
      g.fillStyle = f.doorOpen > 0.05 ? '#9fd6b0' : '#6f6d84';
      g.fillRect(x + 22, y + 4, 2, 2);
      g.fillRect(x + 21, y + 5, 4, 1);
      drawPixelText(g, '1', x + 26, y + 3, f.doorOpen > 0.05 ? '#9fd6b0' : PAL.grey1);
    },
    lights(l, f) {
      if (f.doorOpen > 0.05) l.add(x + 23, y + 36, 30 * f.doorOpen, LIGHT_COLORS.warm, 1);
      l.add(x + 23, y + 5, 10, LIGHT_COLORS.green, 0.6);
    }
  };
}

function pictureItem(fd: FurnitureDef): WallItem {
  const x = fd.tx * TILE + 4;
  const y = 14;
  const img = bake(24, 18, (p) => {
    p.box(0, 0, 24, 18, PAL.wood2, O);
    p.r(2, 2, 20, 14, '#bfe2f5');
    p.r(2, 10, 20, 6, PAL.green2);
    p.r(5, 6, 8, 5, PAL.green1).r(7, 4, 4, 2, PAL.green1);
    p.r(14, 7, 6, 4, PAL.teal2).r(16, 5, 2, 2, PAL.teal2);
    p.r(17, 3, 3, 3, '#f4ead0');
  });
  return { draw: (g) => g.drawImage(img, x, y) };
}

function miniDoorItem(): WallItem {
  return {
    draw() {
      /* the widget door is drawn by the widget static layer + door drawable */
    }
  };
}

// ------------------------------------------------------------------ (WP11) department themes

type Role = 'tall' | 'table' | 'small';

/** muted materials for theme props (people stay the most saturated thing in the room) */
const M = {
  steel: '#9a9cab',
  steelD: '#77798a',
  steelL: '#c3c4cf',
  paper: '#f1ece2',
  paperD: '#d9d1c1',
  green: '#6f9e78',
  greenD: '#4f7a5a',
  blue: '#6f8fc0',
  blueD: '#4f6a98',
  screen: '#26304d',
  wood: '#a98663',
  woodD: '#83654a',
  woodL: '#c4a582',
  rose: '#c08a96',
  roseD: '#9a6672',
  duck: '#ddd3a6',
  card: '#c9ad86'
} as const;

/** a low side table (28 × 12) with legs; objects stand on its top (y 0..4) */
function sideTable(p: Painter, x: number, y: number): void {
  p.rbox(x, y + 4, 28, 6, M.woodL, O).hl(x + 1, y + 5, 26, '#d6bc9c').hl(x + 1, y + 8, 26, M.wood);
  p.r(x + 2, y + 10, 2, 6, O).r(x + 24, y + 10, 2, 6, O);
}

function propSprite(theme: DepartmentTheme, role: Role): HTMLCanvasElement | null {
  switch (`${theme}:${role}`) {
    // ---- finance: file cabinet + binders · calculator + receipt binder · green banker's lamp
    case 'finance:tall':
      return bake(32, 30, (p) => {
        p.box(1, 4, 15, 26, M.steel, O).hl(2, 5, 13, M.steelL);
        for (let i = 0; i < 3; i++) p.hl(2, 12 + i * 6, 13, M.steelD).r(6, 8 + i * 6, 5, 2, M.steelD).px(8, 8 + i * 6, M.steelL);
        p.box(17, 12, 14, 18, M.wood, O).hl(18, 13, 12, M.woodL).hl(18, 20, 12, M.woodD);
        for (let i = 0; i < 3; i++) p.r(19 + i * 4, 14 - 0, 3, 6, i === 1 ? M.green : i === 2 ? M.blue : '#b9a27e').px(20 + i * 4, 15, PAL.white);
        p.r(19, 22, 10, 6, M.paperD).hl(19, 22, 10, M.paper);
      });
    case 'finance:table':
      return bake(32, 22, (p) => {
        sideTable(p, 2, 6);
        // calculator
        p.r(5, 2, 8, 8, O).r(6, 3, 6, 6, M.steelL).r(7, 4, 4, 1, M.greenD);
        for (let i = 0; i < 2; i++) for (let j = 0; j < 3; j++) p.px(7 + j * 2 - (j > 1 ? 1 : 0), 6 + i * 2 - (i ? 1 : 0), M.steelD);
        // receipt binder with a tag
        p.r(16, 0, 11, 10, O).r(17, 1, 9, 8, M.green).vl(18, 1, 8, M.greenD).r(20, 3, 5, 3, M.paper).px(25, 2, M.paper);
      });
    case 'finance:small':
      return bake(16, 24, (p) => {
        // banker's lamp on a little stand
        p.r(3, 0, 10, 5, O).r(4, 1, 8, 3, M.green).hl(4, 1, 8, '#8fbf96');
        p.vl(7, 5, 3, O).r(4, 8, 8, 2, O).r(5, 8, 6, 1, M.woodL);
        p.box(2, 10, 12, 14, M.wood, O).hl(3, 11, 10, M.woodL).r(5, 15, 6, 1, M.woodD);
      });
    // ---- data: standing chart screen (bars + line) · whiteboard with a curve · report stand
    case 'data:tall':
      return bake(32, 34, (p) => {
        p.box(3, 0, 26, 18, M.screen, O);
        const bars = [4, 7, 5, 9, 11];
        bars.forEach((h, i) => p.r(6 + i * 4, 15 - h, 3, h, i % 2 ? M.blue : '#8faed8'));
        p.line(6, 11, 12, 8, '#9bd0a8').line(12, 8, 18, 9, '#9bd0a8').line(18, 9, 25, 3, '#9bd0a8');
        p.vl(15, 18, 12, O).vl(16, 18, 12, M.steelD);
        p.r(8, 30, 16, 2, O).px(8, 32, O).px(23, 32, O).r(9, 30, 14, 1, M.steel);
      });
    case 'data:table':
      return bake(32, 30, (p) => {
        // a small whiteboard on an A-frame, a rising curve on it
        p.box(2, 0, 28, 18, PAL.white, O).r(3, 1, 26, 1, M.steelL);
        p.hl(5, 15, 22, M.steelD).vl(5, 3, 12, M.steelD);
        p.line(6, 14, 11, 12, M.blueD).line(11, 12, 16, 12, M.blueD).line(16, 12, 21, 8, M.blueD).line(21, 8, 26, 4, M.blueD);
        p.px(26, 4, M.greenD).px(25, 4, M.greenD).px(26, 5, M.greenD);
        p.line(6, 18, 3, 29, O).line(25, 18, 28, 29, O).line(16, 18, 16, 29, M.steelD);
      });
    case 'data:small':
      return bake(16, 22, (p) => {
        // a stand with a printed report (pie chart)
        p.box(2, 0, 12, 14, M.paper, O);
        p.r(5, 3, 5, 5, M.blue).r(7, 3, 3, 2, '#8faed8').px(5, 3, M.paper).px(9, 7, M.paper);
        p.hl(4, 10, 8, M.paperD).hl(4, 12, 6, M.paperD);
        p.vl(7, 14, 6, O).r(4, 20, 8, 2, O);
      });
    // ---- docs: bookshelf · printer · paper stack
    case 'docs:tall':
      return bake(32, 38, (p) => {
        p.box(1, 0, 30, 38, M.wood, O);
        p.r(3, 2, 26, 34, M.woodD);
        const spines = ['#8faed8', '#b9a27e', '#c9b9d6', '#9bbfa4', '#d6c6a6', '#a7a3b8'];
        for (const sy of [2, 14, 26]) {
          let x = 4;
          let i = 0;
          while (x < 27) {
            const w = 2 + Math.floor(hash01(sy, i) * 2);
            const h = 7 + Math.floor(hash01(i, sy) * 3);
            if (x + w > 28) break;
            p.r(x, sy + 10 - h, w, h, spines[(i + sy) % spines.length]!).vl(x + w - 1, sy + 10 - h, h, M.woodD);
            x += w;
            i++;
          }
          p.r(2, sy + 10, 28, 2, M.wood).hl(2, sy + 10, 28, M.woodL);
        }
      });
    case 'docs:table':
      return bake(32, 22, (p) => {
        p.r(3, 14, 26, 8, O).r(4, 15, 24, 6, M.steelD).hl(4, 15, 24, M.steel);
        p.rbox(1, 4, 30, 12, M.steelL, O);
        p.hl(2, 5, 28, PAL.white).r(5, 8, 22, 2, M.steelD).r(22, 11, 6, 3, '#6f7183');
        p.px(23, 12, '#9bd0a8');
        p.r(7, 0, 18, 5, O).r(8, 1, 16, 4, PAL.white).hl(9, 2, 10, M.paperD);
      });
    case 'docs:small':
      return bake(16, 16, (p) => {
        // a tall stack of paper on the floor
        p.r(2, 2, 12, 14, O);
        for (let y = 3; y < 15; y++) p.hl(3, y, 10, y % 3 === 0 ? M.paperD : M.paper);
        p.r(4, 0, 9, 3, O).hl(5, 1, 7, M.paper);
      });
    // ---- engineering: mini server rack · second monitor + rubber duck · cable box with a duck
    case 'engineering:tall':
      return bake(32, 30, (p) => {
        p.box(8, 0, 16, 30, '#45434f', O).hl(9, 1, 14, '#5c5a68');
        for (let i = 0; i < 5; i++) {
          p.r(10, 3 + i * 5, 12, 4, '#2f2d38').hl(10, 3 + i * 5, 12, '#55536a');
          p.px(11, 4 + i * 5, i % 2 ? '#7fc79a' : '#8fb8c8').px(13, 4 + i * 5, '#7fc79a');
        }
      });
    case 'engineering:table':
      return bake(32, 24, (p) => {
        sideTable(p, 2, 8);
        // a second monitor with code
        p.box(4, 0, 16, 11, '#3b3946', O).r(5, 1, 14, 9, M.screen);
        for (let i = 0; i < 4; i++) p.hl(6 + (i % 2) * 2, 2 + i * 2, 6 + ((i * 3) % 5), i % 2 ? '#9bd0c4' : '#c4bcd9');
        p.r(11, 11, 2, 1, O);
        // rubber duck (desaturated)
        p.r(22, 6, 5, 5, O).r(23, 7, 3, 3, M.duck).px(24, 5, O).r(24, 4, 3, 3, O).px(25, 5, M.duck).px(27, 5, '#c79a7a');
      });
    case 'engineering:small':
      return bake(16, 18, (p) => {
        // a toolbox with a cable coil
        p.box(1, 8, 14, 10, '#7d7a90', O).hl(2, 9, 12, '#9a98aa').r(6, 6, 4, 2, O);
        p.ellipse(8, 4, 4, 3, '#55536a');
        p.ellipse(8, 4, 2, 1, '#7d7a90');
      });
    // ---- design: easel · tablet + colour swatches · swatch stand
    case 'design:tall':
      return bake(32, 36, (p) => {
        p.line(10, 4, 5, 35, O).line(22, 4, 27, 35, O).line(16, 2, 16, 35, M.woodD);
        p.box(6, 2, 20, 18, PAL.white, O);
        p.r(7, 10, 18, 9, '#b8cfa8').r(7, 3, 18, 7, '#c9d9ea').r(17, 4, 4, 4, '#e8cfc0').r(9, 12, 6, 4, '#9bbf8e');
        p.r(5, 20, 22, 2, O).hl(6, 20, 20, M.woodL);
      });
    case 'design:table':
      return bake(32, 22, (p) => {
        sideTable(p, 2, 6);
        // drawing tablet + pen
        p.r(4, 3, 13, 8, O).r(5, 4, 11, 6, '#55536a').r(7, 5, 7, 4, '#6f6d84').line(12, 2, 16, 6, M.steelL);
        // colour swatch fan
        p.r(19, 1, 3, 9, O).px(20, 2, '#c08a96').px(20, 4, '#6f8fc0').px(20, 6, '#9bbf8e').px(20, 8, M.card);
        p.r(22, 3, 3, 7, O).px(23, 4, '#c9b9d6').px(23, 6, '#d6c6a6').px(23, 8, '#8fb8c8');
      });
    case 'design:small':
      return bake(16, 20, (p) => {
        // a mood board on a little stand
        p.box(1, 0, 14, 12, '#ece4d6', O);
        p.r(3, 2, 4, 4, '#c08a96').r(8, 2, 5, 3, '#8fb8c8').r(3, 7, 6, 3, '#9bbf8e').r(10, 6, 3, 4, '#c9b9d6');
        p.line(4, 12, 2, 19, O).line(11, 12, 13, 19, O);
      });
    // ---- general: plants, file boxes
    case 'general:table':
      return bake(32, 18, (p) => {
        for (const [x, y] of [
          [2, 5],
          [16, 5],
          [9, 0]
        ] as const) {
          p.box(x, y, 14, 12, M.card, O).hl(x + 1, y + 1, 12, '#dcc4a0').r(x + 5, y + 4, 4, 2, '#a88e6a');
        }
      });
    default:
      return null;
  }
}

/** (WP11) a theme prop in an area's prop slot — drawn only while a department works there */
function areaProp(fd: FurnitureDef): Drawable {
  const role = (fd.data ?? 'small') as Role;
  const area = fd.variant ?? 0;
  const cache = new Map<DepartmentTheme, HTMLCanvasElement | [HTMLCanvasElement, HTMLCanvasElement] | null>();
  const W = fd.w * TILE;
  const base = fd.ty * TILE + TILE - 1;
  const phase = hash01(fd.tx, fd.ty) * 4000;
  return {
    y: fd.ty * TILE + 13,
    draw(g, f) {
      const v = f.areas[area];
      if (!v || v.temp) return;
      let img = cache.get(v.theme);
      if (img === undefined) {
        if (v.theme === 'general') img = role === 'table' ? propSprite('general', 'table') : plantSprites(role === 'tall' ? 'plantTall' : 'plantSmall');
        else img = propSprite(v.theme, role);
        cache.set(v.theme, img);
      }
      if (!img) return;
      if (Array.isArray(img)) {
        const sway = f.reduced ? 0 : Math.floor((f.t + phase) / 1700) % 2;
        const c = img[sway]!;
        g.drawImage(c, fd.tx * TILE + Math.floor((W - c.width) / 2), base - c.height);
        return;
      }
      g.drawImage(img, fd.tx * TILE + Math.floor((W - img.width) / 2), base - img.height + 1);
    },
    lights(l, f) {
      const v = f.areas[area];
      if (v && !v.temp && v.theme === 'finance' && role === 'small' && f.light.lamps > 0.25) l.add(fd.tx * TILE + 8, base - 18, 16, '#b8f0c0', 0.6);
    }
  };
}

/** (WP11) the temporary group's rolling whiteboard: a line per department working there */
function rollingBoard(fd: FurnitureDef): Drawable {
  const x = fd.tx * TILE + 1;
  const base = fd.ty * TILE + 15;
  const img = bake(30, 32, (p) => {
    p.box(0, 0, 30, 20, '#fbfbf4', O).r(1, 1, 28, 1, M.steelL);
    p.r(3, 20, 24, 1, M.steelD);
    p.vl(4, 20, 9, O).vl(25, 20, 9, O);
    p.r(1, 28, 6, 2, O).r(23, 28, 6, 2, O).px(2, 30, O).px(5, 30, O).px(24, 30, O).px(27, 30, O);
    p.r(5, 17, 5, 1, '#c08a96').r(12, 17, 5, 1, M.blue);
  });
  return {
    y: base - 2,
    draw(g, f) {
      g.drawImage(img, x, base - 31);
      const v = f.areas[TEMP_AREA_INDEX];
      if (!v) return;
      // a dot per department (the names are written by the overlay)
      const n = Math.min(3, v.members.length);
      for (let i = 0; i < n; i++) {
        g.fillStyle = M.blueD;
        g.fillRect(x + 4, base - 28 + i * 5, 2, 2);
      }
    }
  };
}

/** area index of the temporary project group (matches `TEMP_AREA` in shared/staff.ts) */
const TEMP_AREA_INDEX = 4;

/** rolling whiteboard writing area (world px), for the overlay text */
export function rollingBoardText(world: WorldDef): { x: number; y: number; w: number; h: number } | null {
  const fd = world.furniture.find((f) => f.kind === 'rollingBoard');
  if (!fd) return null;
  const x = fd.tx * TILE + 1;
  const base = fd.ty * TILE + 15;
  return { x: x + 3, y: base - 30, w: 25, h: 15 };
}

function highTable(fd: FurnitureDef): Drawable {
  const img = bake(16, 24, (p) => {
    p.ellipse(8, 9, 7, 3, O);
    p.ellipse(8, 9, 6, 2, M.woodL);
    p.vl(7, 12, 10, O).vl(8, 12, 10, M.steelD);
    p.r(4, 22, 8, 2, O);
    // a cup and a small plant pot on it
    p.r(3, 4, 4, 5, O).r(4, 5, 2, 3, PAL.cream2);
    p.rbox(9, 2, 5, 4, PAL.green2, O).r(10, 6, 3, 3, O).px(11, 7, '#a7836c');
  });
  const x = fd.tx * TILE;
  return staticDrawable(img, x, fd.ty * TILE + 15 - 24, fd.ty * TILE + 14);
}

/** (WP11) the green exit sign by the elevator (lit at night) */
function exitSignItem(fd: FurnitureDef): WallItem {
  const x = fd.tx * TILE + 2;
  const y = 12;
  const img = bake(12, 8, (p) => {
    p.r(0, 0, 12, 8, O).r(1, 1, 10, 6, '#3f9a62');
    // running figure + door
    p.px(3, 2, PAL.white).r(3, 3, 2, 2, PAL.white).px(2, 4, PAL.white).px(5, 3, PAL.white).px(3, 5, PAL.white).px(5, 5, PAL.white);
    p.r(7, 2, 3, 4, PAL.white).r(8, 3, 1, 3, '#3f9a62');
  });
  return {
    draw: (g) => g.drawImage(img, x, y),
    lights(l, f) {
      if (f.light.darkness > 0.3) l.add(x + 6, y + 4, 12, '#8fe0a8', 0.8);
    }
  };
}

/** (WP11) the wall info screen; its text is drawn in screen space (readable at 1×) */
export function infoScreenRect(world: WorldDef): { x: number; y: number; w: number; h: number } | null {
  const fd = world.furniture.find((f) => f.kind === 'infoScreen');
  if (!fd) return null;
  return { x: fd.tx * TILE + 3, y: 9, w: fd.w * TILE - 6, h: 26 };
}

function infoScreenItem(fd: FurnitureDef): WallItem {
  const X = fd.tx * TILE + 1;
  const W = fd.w * TILE - 2;
  const img = bake(W, 34, (p) => {
    p.r(0, 0, W, 30, O);
    // a mid slate screen, not a black hole: the counts read, and the wall stays quieter than people
    p.r(1, 1, W - 2, 28, '#4a4860').hl(1, 1, W - 2, '#625f78');
    p.r(2, 2, W - 4, 26, '#323a5a');
    for (let y = 4; y < 27; y += 3) p.hl(2, y, W - 4, '#353e5f');
    p.r(W / 2 - 4, 30, 8, 2, O);
  });
  return {
    draw: (g) => g.drawImage(img, X, 7),
    lights(l) {
      l.add(X + W / 2, 22, 40, '#9ec8ff', 0.7);
    }
  };
}

/** (WP11) the lounge's window corner: a tall window in the east wall */
function sideWindowItem(fd: FurnitureDef, west = false): WallItem {
  const x = fd.tx * TILE + 2;
  const y = fd.ty * TILE + 2;
  const H = fd.h * TILE - 4;
  const frame = bake(12, H, (p) => {
    p.r(0, 0, 12, H, O);
    // a quiet frame in the wall's tone: an edge window must not out-shout the people
    p.r(1, 1, 10, H - 2, '#a49cb2');
    p.g.clearRect(3, 3, 6, H - 6);
    p.hl(3, Math.floor(H / 2), 6, '#bdb5c9');
  });
  return {
    draw(g, f) {
      const L = f.light;
      const rows = skyRows(mixHex(L.skyTop, '#8f8aa6', 0.35), mixHex(L.skyBottom, '#8f8aa6', 0.35), H - 6);
      for (let i = 0; i < rows.length; i++) {
        g.fillStyle = rows[i]!;
        g.fillRect(x + 3, y + 3 + i, 6, 1);
      }
      g.fillStyle = L.darkness > 0.5 ? '#1d2140' : mixHex(L.skyBottom, '#5a6488', 0.55);
      g.fillRect(x + 3, y + H - 12, 6, 9);
      g.fillRect(x + 5, y + H - 17, 3, 5);
      if (L.city > 0.05) {
        g.fillStyle = '#e9dfc6';
        for (let i = 0; i < 5; i++) if (hash01(i, 77) < L.city) g.fillRect(x + 3 + Math.floor(hash01(i, 5) * 6), y + H - 11 + Math.floor(hash01(9, i) * 8), 1, 1);
      }
      g.drawImage(frame, x, y);
    },
    lights(l, f) {
      if (f.light.darkness > 0.3) l.add(west ? x + 18 : x - 6, y + H / 2, 30, LIGHT_COLORS.moon, 0.5);
    }
  };
}

// ------------------------------------------------------------------ public: build everything

/** a ceiling light pool (night): the layout table's lights (world/types.ts) */
export type CeilingLight = CeilingLightDef;

export interface BuiltFurniture {
  drawables: Drawable[];
  wall: WallItem[];
  /** ceiling light pools (night) */
  ceiling: CeilingLight[];
}

export function buildFurniture(world: WorldDef): BuiltFurniture {
  const drawables: Drawable[] = [];
  const wall: WallItem[] = [];
  for (const pod of world.pods) podDrawables(world, pod, drawables);
  for (const fd of world.furniture) {
    switch (fd.kind) {
      case 'chair':
        drawables.push(chairDrawable(fd, world));
        break;
      case 'plantTall':
      case 'plantBush':
      case 'plantSmall':
      case 'planter':
        drawables.push(plantDrawable(fd));
        break;
      case 'bookshelf':
        drawables.push(bookshelf(fd));
        break;
      case 'sofa':
        drawables.push(sofa(fd));
        break;
      case 'sofaSide':
        drawables.push(sofaSide(fd));
        break;
      case 'sofaBack':
        drawables.push(sofaBack(fd));
        break;
      case 'coffeeTable':
        drawables.push(coffeeTable(fd));
        break;
      case 'counter':
        drawables.push(counter(fd, world));
        break;
      case 'waterCooler':
        drawables.push(waterCooler(fd));
        break;
      case 'serverRack':
        drawables.push(serverRack(fd));
        break;
      case 'meetingTable':
        drawables.push(...meetingTable(fd, world));
        break;
      case 'beanbag':
        drawables.push(beanbag(fd));
        break;
      case 'fan':
        drawables.push(fan(fd));
        break;
      case 'floorLamp':
        drawables.push(floorLamp(fd));
        break;
      case 'miniDesk':
        drawables.push(...miniDesk(fd, world));
        break;
      case 'miniDoor':
        drawables.push(miniDoor(fd));
        break;
      case 'loveseat':
        drawables.push(loveseat());
        break;
      case 'todayBoard':
        drawables.push(todayBoard(fd));
        break;
      case 'window':
        wall.push(windowItem(fd));
        break;
      case 'clock':
        wall.push(clockItem(fd));
        break;
      case 'tv':
        wall.push(tvItem(fd));
        break;
      case 'infoScreen':
        wall.push(infoScreenItem(fd));
        break;
      case 'exitSign':
        wall.push(exitSignItem(fd));
        break;
      case 'roomSign':
        drawables.push(roomSign(fd));
        break;
      case 'sideWindow':
        wall.push(sideWindowItem(fd));
        break;
      case 'areaProp':
        drawables.push(areaProp(fd));
        break;
      case 'rollingBoard':
        drawables.push(rollingBoard(fd));
        break;
      case 'hotDesk':
        drawables.push(...hotDesk(fd, world));
        break;
      case 'highTable':
        drawables.push(highTable(fd));
        break;
      case 'whiteboard':
        wall.push(whiteboardItem(fd));
        break;
      case 'elevator':
        wall.push(elevatorItem(fd));
        break;
      case 'picture':
        wall.push(pictureItem(fd));
        break;
      case 'exitDoor':
        wall.push(exitDoorItem(fd));
        break;
      case 'evacPlan':
        wall.push(evacPlanItem(fd));
        break;
      case 'acUnit':
        wall.push(acUnitItem(fd));
        break;
      case 'sideWindowW':
        wall.push(sideWindowItem(fd, true));
        break;
      case 'corkBoardWall':
        wall.push(corkBoardWallItem(fd));
        break;
      case 'readingChair':
        drawables.push(...readingChair(fd));
        break;
      case 'frostedWall':
        drawables.push(frostedWall(fd));
        break;
      case 'rug':
      case 'studyRug':
      case 'cables':
        break; // static layer
      default: {
        const img = simpleBake(fd.kind);
        if (img) {
          // data 'wallE' / 'wallN': the piece stands flush against that wall
          const x = fd.data === 'wallE' ? fd.tx * TILE + TILE - img.width : fd.tx * TILE + Math.floor((fd.w * TILE - img.width) / 2);
          const y = fd.data === 'wallN' ? fd.ty * TILE - img.height + 4 : fd.ty * TILE + TILE - img.height - (fd.kind === 'barStool' ? 0 : 1);
          const sortY = fd.kind === 'barStool' ? fd.ty * TILE + 5 : fd.ty * TILE + 13;
          drawables.push(staticDrawable(img, x, y, sortY));
        }
      }
    }
  }
  if (world.name === 'office') {
    drawables.push(...glassWallH(world), ...halfWall(world));
  }
  void miniDoorItem;
  // (WP11) the ceiling lights come from the layout table (office: over each department area,
  // full while someone works there and a dim glow over an empty one; the lobby, the lounge, the
  // hot desk; the meeting room only during meetings). Without a table: one per pod (widget).
  const ceiling: CeilingLight[] = world.ceiling
    ? world.ceiling.map((c) => ({ ...c }))
    : world.pods.map((pod) => ({ x: pod.tx * TILE + 32, y: pod.ty * TILE + 8, r: 66, a: 0.55, spots: [...pod.desks, ...pod.stools], idle: 0.3 }));
  drawables.sort((a, b) => a.y - b.y);
  return { drawables, wall, ceiling };
}

// ------------------------------------------------------------------ v0.3.0 floor: new pieces
// None of them uses yellow or orange: amber only ever means "someone is waiting for you".

/** (v0.3.0) the meeting room's sign on its west glass: a cream plate across the glass ("会议室" in screen space) */
const ROOM_SIGN = { w: 32, h: 10 } as const;

function roomSignAt(fd: FurnitureDef): { x: number; y: number } {
  return { x: fd.tx * TILE + TILE / 2 - ROOM_SIGN.w / 2, y: fd.ty * TILE + 2 };
}

function roomSign(fd: FurnitureDef): Drawable {
  const { x, y } = roomSignAt(fd);
  const img = bake(ROOM_SIGN.w, ROOM_SIGN.h + 1, (p) => {
    p.r(1, 1, ROOM_SIGN.w - 1, ROOM_SIGN.h, 'rgba(43, 29, 43, 0.35)');
    p.rbox(0, 0, ROOM_SIGN.w - 1, ROOM_SIGN.h, PAL.cream2, O);
    p.hl(1, ROOM_SIGN.h - 2, ROOM_SIGN.w - 3, PAL.cream0);
  });
  return staticDrawable(img, x, y, y + ROOM_SIGN.h);
}

/** world rect of the meeting room sign's text (engine draws "会议室" there), or null */
export function roomSignRect(world: WorldDef): { x: number; y: number; w: number; h: number } | null {
  const fd = world.furniture.find((f) => f.kind === 'roomSign');
  if (!fd) return null;
  const { x, y } = roomSignAt(fd);
  return { x: x + 1, y, w: ROOM_SIGN.w - 3, h: ROOM_SIGN.h - 1 };
}

/** the emergency exit: a steel door in the back wall, the green running-man sign above it */
function exitDoorItem(fd: FurnitureDef): WallItem {
  const x = fd.tx * TILE + 2;
  const door = bake(28, 36, (p) => {
    p.r(0, 0, 28, 36, O);
    p.r(1, 1, 26, 35, '#b9bccb');
    p.hl(1, 1, 26, '#d4d6e0');
    p.r(3, 3, 22, 33, '#8f93a6').vl(3, 3, 33, '#a3a7b8').vl(24, 3, 33, '#7b7f92');
    // a narrow wired-glass slot and the push bar
    p.r(8, 7, 12, 8, O).r(9, 8, 10, 6, '#b8cbd8').hl(9, 8, 10, '#d8e6ee').px(11, 10, '#9fb4c4').px(15, 12, '#9fb4c4');
    p.r(5, 21, 18, 3, O).hl(6, 22, 16, '#d4d6e0');
    p.r(4, 33, 20, 2, '#6f7386');
  });
  const sign = bake(16, 7, (p) => {
    p.r(0, 0, 16, 7, O).r(1, 1, 14, 5, '#3f9a62');
    p.px(3, 1, PAL.white).r(3, 2, 2, 2, PAL.white).px(2, 3, PAL.white).px(5, 2, PAL.white).px(3, 4, PAL.white).px(5, 4, PAL.white);
    p.r(8, 2, 1, 1, PAL.white).r(9, 3, 4, 1, PAL.white).px(12, 2, PAL.white).px(12, 4, PAL.white);
  });
  return {
    draw(g) {
      g.drawImage(door, x, 12);
      g.drawImage(sign, x + 6, 4);
    },
    lights(l, f) {
      if (f.light.darkness > 0.3) l.add(x + 14, 7, 12, '#8fe0a8', 0.8);
    }
  };
}

/** the evacuation plan by the elevator: a small framed floor plan with a green way out */
function evacPlanItem(fd: FurnitureDef): WallItem {
  const x = fd.tx * TILE + 1;
  const img = bake(14, 17, (p) => {
    p.r(0, 0, 14, 17, O).r(1, 1, 12, 15, '#e9ecef');
    p.hl(2, 2, 10, '#3f9a62');
    p.r(2, 4, 10, 9, '#b7bcc6').r(3, 5, 8, 7, '#f7f8fa');
    p.vl(6, 5, 4, '#b7bcc6').hl(3, 9, 4, '#b7bcc6').hl(8, 8, 3, '#b7bcc6');
    p.hl(4, 11, 5, '#3f9a62').px(4, 10, '#3f9a62').px(3, 11, '#3f9a62');
    p.px(9, 6, '#c46a64');
    p.hl(2, 14, 7, '#c3c7cf');
  });
  return { draw: (g) => g.drawImage(img, x, 13) };
}

/** a split air conditioner high on the wall */
function acUnitItem(fd: FurnitureDef): WallItem {
  const x = fd.tx * TILE + 1;
  const img = bake(30, 11, (p) => {
    p.rbox(0, 0, 30, 10, '#f3f2f6', O);
    p.hl(1, 1, 28, '#ffffff');
    p.r(3, 6, 24, 2, '#d3d2dc').hl(3, 6, 24, '#bcbbc8');
    p.px(25, 3, '#7fc79a');
    p.hl(2, 10, 26, 'rgba(43,29,43,0.18)');
  });
  return { draw: (g) => g.drawImage(img, x, 9) };
}

/** the cork pin-board on the back wall by the entrance (notes and photos, no numbers) */
function corkBoardWallItem(fd: FurnitureDef): WallItem {
  const x = fd.tx * TILE + Math.floor((fd.w * TILE - 22) / 2);
  const img = bake(22, 18, (p) => {
    p.r(0, 0, 22, 18, O).r(1, 1, 20, 16, M.woodD).r(2, 2, 18, 14, '#a58d77').hl(2, 2, 18, '#b8a08a');
    p.dither(3, 3, 16, 12, '#9a826d', 0);
    p.r(3, 3, 6, 5, PAL.white).r(4, 4, 4, 2, '#a9d0e8').r(4, 6, 4, 1, '#7fae84');
    p.r(11, 3, 6, 4, '#a9c6ea').hl(12, 4, 4, '#7f9ec8');
    p.r(11, 9, 7, 5, '#e8b7c3').hl(12, 10, 5, '#c98a9a').hl(12, 12, 3, '#c98a9a');
    p.r(4, 10, 5, 5, '#b9dcb8').hl(5, 11, 3, '#86b086');
    p.px(6, 3, '#c46a64').px(14, 3, '#3e64a8').px(14, 9, '#3b7a40').px(6, 10, '#c46a64');
  });
  return { draw: (g) => g.drawImage(img, x, 13) };
}

function umbrellaStandSprite(): HTMLCanvasElement {
  return bake(9, 15, (p) => {
    // two furled umbrellas (blue, grey) in a grey bucket
    p.vl(2, 0, 7, O).vl(3, 1, 6, '#6f8fc0').px(1, 0, O).px(2, 0, '#6f8fc0');
    p.vl(6, 2, 5, O).vl(5, 3, 4, '#8e8ba0').px(7, 2, O);
    p.r(0, 6, 9, 9, O).r(1, 7, 7, 7, '#9c99ae').vl(2, 7, 7, '#b3b0c0').hl(1, 7, 7, '#c3c1cf');
  });
}

function extinguisherSprite(): HTMLCanvasElement {
  return bake(7, 14, (p) => {
    p.r(2, 0, 3, 2, O).px(5, 1, O).px(6, 2, O);
    p.rbox(0, 2, 7, 12, '#b5544f', O);
    p.vl(1, 4, 8, '#cf726c').hl(1, 7, 5, '#e9e2df').vl(5, 3, 8, '#93403d');
  });
}

function fridgeSprite(): HTMLCanvasElement {
  return bake(15, 31, (p) => {
    p.rbox(0, 0, 15, 30, '#e6e8ee', O);
    p.hl(1, 1, 13, '#f7f8fb').vl(13, 2, 26, '#c9ccd6');
    p.hl(1, 10, 13, '#b7bac6');
    p.vl(2, 4, 4, '#9c9fae').vl(2, 13, 7, '#9c9fae');
    // a couple of magnets (blue, rose, green)
    p.px(8, 4, '#6f8fc0').px(10, 6, '#c08a96').px(7, 15, '#6f9e78');
    p.r(1, 30, 13, 1, 'rgba(43,29,43,0.25)');
  });
}

function recycleBinsSprite(): HTMLCanvasElement {
  return bake(16, 12, (p) => {
    // general waste (grey) + recycling (blue lid, white arrows)
    p.r(0, 0, 7, 2, O).hl(1, 0, 5, '#8e8ba0').r(1, 2, 5, 10, O).r(2, 2, 3, 9, '#9c99ae').vl(3, 3, 7, '#b3b0c0');
    p.r(8, 0, 8, 2, O).hl(9, 0, 6, '#6f8fc0').r(9, 2, 6, 10, O).r(10, 2, 4, 9, '#8faed8').vl(11, 3, 7, '#a9c6ea');
    p.px(11, 5, PAL.white).px(12, 6, PAL.white).px(11, 7, PAL.white);
  });
}

function sideTableSprite(v: number): HTMLCanvasElement {
  return bake(12, 13, (p) => {
    p.ellipse(6, 4, 5, 3, O);
    p.ellipse(6, 4, 4, 2, M.woodL);
    p.vl(5, 7, 5, O).vl(6, 7, 5, M.woodD);
    p.r(3, 11, 6, 2, O);
    if (v % 2) p.r(3, 1, 5, 3, O).r(4, 2, 3, 1, '#8faed8');
    else p.r(4, 0, 4, 4, O).r(5, 1, 2, 2, PAL.white);
  });
}

/** a small microwave on the tea counter */
function microwaveSprite(): HTMLCanvasElement {
  return bake(16, 10, (p) => {
    p.rbox(0, 0, 16, 10, '#d4d2de', O);
    p.r(2, 2, 9, 6, '#4a4f60').hl(2, 2, 9, '#6a7080');
    p.r(12, 2, 3, 6, '#b3b0c0').px(13, 3, '#7fc79a').px(13, 5, PAL.grey1).px(13, 6, PAL.grey1);
  });
}

/** a high-back reading armchair (2 colourways, no yellow) */
const ARMCHAIR: readonly { c: string; l: string; d: string }[] = [
  { c: '#8fa39a', l: '#a9bbb2', d: '#72867d' },
  { c: '#8e9ab3', l: '#a8b2c7', d: '#727e98' }
];

function readingChair(fd: FurnitureDef): Drawable[] {
  const k = ARMCHAIR[(fd.variant ?? 0) % ARMCHAIR.length]!;
  const x = fd.tx * TILE - 1;
  const y = fd.ty * TILE - 6;
  if (fd.facing === 'left' || fd.facing === 'right') {
    // seen from the side, turned towards its side table and the chair across it
    const side = bake(18, 21, (p) => {
      // high back (on the far side), seat cushion, the near arm, two legs
      p.rbox(12, 0, 5, 17, k.c, O).vl(13, 1, 14, k.l).vl(15, 2, 13, k.d);
      p.box(1, 10, 14, 6, k.d, O).hl(2, 11, 12, k.c);
      p.rbox(3, 7, 11, 5, k.c, O).hl(4, 8, 9, k.l);
      p.r(2, 16, 2, 4, O).r(13, 16, 2, 4, O);
    });
    const img = fd.facing === 'right' ? flipX(side) : side;
    return [{ y: fd.ty * TILE + 12, draw: (g) => g.drawImage(img, x, y) }];
  }
  const back = bake(18, 21, (p) => {
    p.rbox(2, 0, 14, 14, k.c, O).hl(3, 1, 12, k.l).vl(14, 2, 10, k.d);
    p.box(1, 11, 16, 6, k.d, O).hl(2, 12, 14, k.c);
    p.r(2, 17, 2, 3, O).r(14, 17, 2, 3, O);
  });
  const arms = bake(18, 12, (p) => {
    p.rbox(0, 2, 4, 10, k.c, O).hl(1, 3, 2, k.l);
    p.rbox(14, 2, 4, 10, k.c, O).hl(15, 3, 2, k.l).vl(16, 4, 6, k.d);
  });
  return [
    { y: fd.ty * TILE + 4, draw: (g) => g.drawImage(back, x, y) },
    { y: fd.ty * TILE + 13, draw: (g) => g.drawImage(arms, x, y + 6) }
  ];
}

function flipX(c: HTMLCanvasElement): HTMLCanvasElement {
  const o = document.createElement('canvas');
  o.width = c.width;
  o.height = c.height;
  const g = o.getContext('2d')!;
  g.translate(c.width, 0);
  g.scale(-1, 1);
  g.drawImage(c, 0, 0);
  return o;
}

/**
 * The pantry's back: the east part of the meeting room's south wall is frosted glass (the room
 * keeps its privacy from the tea counter), with a mug rail and the first-aid box on it.
 */
function frostedWall(fd: FurnitureDef): Drawable {
  const W = fd.w * TILE;
  const X = fd.tx * TILE;
  const base = fd.ty * TILE + 10;
  const img = bake(W, 28, (p) => {
    p.r(0, 0, W, 2, O).hl(0, 1, W, PAL.grey3);
    p.r(0, 2, W, 22, '#e3ebef');
    p.dither(0, 2, W, 22, '#d6e0e6', 0);
    for (let i = 0; i < W; i += 32) p.vl(i, 2, 22, O).vl(i + 1, 2, 22, PAL.grey2);
    p.vl(W - 1, 2, 22, O);
    // mug rail
    p.r(4, 10, 44, 2, O).hl(5, 10, 42, M.woodL);
    for (let i = 0; i < 5; i++) {
      const mx = 7 + i * 8;
      const c = ['#ffffff', '#a9c6ea', '#ffffff', '#c9dcc4', '#e8c4cc'][i]!;
      p.r(mx, 5, 5, 5, O).r(mx + 1, 6, 3, 3, c).px(mx + 5, 7, O);
    }
    // first-aid box (white, green cross)
    p.rbox(W - 26, 5, 12, 10, '#f7f7f4', O).r(W - 21, 7, 2, 6, '#4f9a6a').r(W - 23, 9, 6, 2, '#4f9a6a');
    p.r(0, 24, W, 3, O).hl(0, 24, W, PAL.grey2).hl(0, 25, W, PAL.grey1);
  });
  return staticDrawable(img, X, base - 26, base + 0.5);
}

// ------------------------------------------------------------------ widget pieces

function miniDesk(fd: FurnitureDef, world: WorldDef): Drawable[] {
  const X0 = fd.tx * TILE;
  const Y0 = fd.ty * TILE;
  const img = bake(32, 24, (p) => {
    p.r(0, 0, 32, 24, O);
    p.r(1, 1, 30, 15, '#e9bf86');
    p.hl(1, 1, 30, '#f6d9a8').hl(2, 8, 28, '#e2b67c');
    p.r(1, 16, 30, 7, '#a86a3f').hl(1, 16, 30, '#c4844f').hl(1, 22, 30, '#7a4a33');
    p.r(3, 18, 7, 3, '#8a5634');
  });
  const spot = world.spots.find((s) => s.kind === 'desk' && s.tx === fd.tx && s.ty === fd.ty - 1)!;
  const s = sprites();
  return [
    { y: Y0 - 3, draw: (g) => g.drawImage(img, X0, Y0 - 8) },
    {
      y: Y0 - 1,
      draw(g, f) {
        const a = f.occ.get(spot.id) ?? f.homes.get(spot.id);
        g.drawImage(s.keyboard, X0 + 11, Y0 - 7);
        g.drawImage(s.monBack, X0 + 9, Y0 - 3);
        drawAt(g, lampSprite(lampOn(f, spot.id)), [X0 + 5, Y0 - 1]);
        // (WP10/WP11) the deliverable lies on the island desk too (clickable: openDelivery)
        const dv = f.desks.get(spot.id)?.delivery;
        if (dv) drawDelivery(g, dv.kind, dv.count, MINI_DELIVERY(X0, Y0));
        else g.drawImage(s.mugs[(a?.accent ?? 0) % s.mugs.length]!, X0 + 25, Y0 - 6);
      },
      lights(l, f) {
        // widget night: just a small warm halo around a lit desk lamp — no screen / lamp pools,
        // whose overlapping bands read as rings on the island rug (FOLLOWUPS 21)
        if (lampOn(f, spot.id)) l.add(X0 + 5, Y0 - 4, 8, LIGHT_COLORS.lamp, 1);
      }
    }
  ];
}

/** widget island desk: where the deliverable lies (bottom-centre anchor, world px) */
export function MINI_DELIVERY(X0: number, Y0: number): [number, number] {
  return [X0 + 27, Y0 + 6];
}

function miniDoor(fd: FurnitureDef): Drawable {
  const x = fd.tx * TILE;
  const frame = bake(18, 22, (p) => {
    p.r(0, 0, 18, 22, O);
    p.r(1, 1, 16, 21, PAL.plum2);
    p.hl(1, 1, 16, PAL.plum3);
    p.r(3, 4, 12, 18, O);
    p.px(8, 2, '#e8e2f4').px(9, 2, '#e8e2f4');
  });
  return {
    y: 0,
    draw(g, f) {
      const y = -21;
      g.drawImage(frame, x - 1, y);
      g.fillStyle = '#ffe3a3';
      g.fillRect(x + 3, y + 5, 10, 17);
      const w = Math.round(10 * (1 - f.doorOpen));
      if (w > 0) {
        g.fillStyle = PAL.teal2;
        g.fillRect(x + 3, y + 5, w, 17);
        g.fillStyle = PAL.teal1;
        g.fillRect(x + 3 + w - 1, y + 5, 1, 17);
        g.fillStyle = PAL.cream1;
        if (w > 3) g.fillRect(x + 3 + w - 3, y + 13, 1, 2);
      }
    },
    lights(l, f) {
      if (f.doorOpen > 0.05) l.add(x + 8, 2, 18, LIGHT_COLORS.warm, f.doorOpen);
    }
  };
}

/** (WP8) widget lounge: a two-seat sofa facing the viewer (seats at WIDGET_SOFA.x + 9 / + 25) */
function loveseat(): Drawable {
  const img = bake(32, 22, (p) => {
    const body = PAL.teal2;
    const dark = PAL.teal1;
    // back + its two cushions
    p.rbox(2, 0, 28, 13, body, O);
    p.hl(3, 1, 26, PAL.teal3);
    p.vl(16, 2, 10, dark);
    // arms
    p.rbox(0, 6, 6, 14, body, O).hl(1, 7, 4, PAL.teal3).vl(4, 8, 10, dark);
    p.rbox(26, 6, 6, 14, body, O).hl(27, 7, 4, PAL.teal3).vl(30, 8, 10, dark);
    // seat cushions
    p.rbox(5, 11, 12, 7, body, O).hl(6, 12, 10, PAL.teal3).hl(6, 16, 10, dark);
    p.rbox(15, 11, 12, 7, body, O).hl(16, 12, 10, PAL.teal3).hl(16, 16, 10, dark);
    // base + feet
    p.r(1, 17, 30, 4, O).r(2, 17, 28, 3, dark).hl(2, 19, 28, PAL.teal0);
    p.r(3, 21, 2, 1, O).r(27, 21, 2, 1, O);
    // a pillow
    p.rbox(23, 5, 6, 6, '#c99aa6', O).hl(24, 6, 4, '#e2c0c8');
  });
  return { y: WIDGET_SOFA.y + 18, draw: (g) => g.drawImage(img, WIDGET_SOFA.x, WIDGET_SOFA.y) };
}

/**
 * (WP8) widget: a little chalkboard showing today's deliveries (`stats.today.deliveries`, a
 * document + the count). Not drawn when the stat is missing.
 */
function todayBoard(fd: FurnitureDef): Drawable {
  const W = 25;
  const board = bake(W, 17, (p) => {
    p.rbox(0, 0, W, 13, PAL.wood2, O);
    p.r(2, 2, W - 4, 9, '#2f5145');
    p.hl(2, 2, W - 4, '#3d6656');
    // legs
    p.r(3, 13, 1, 4, O).r(W - 4, 13, 1, 4, O);
    // the document
    p.r(4, 3, 5, 7, PAL.white).r(5, 5, 3, 1, PAL.grey2).r(5, 7, 3, 1, PAL.grey2).px(8, 3, '#2f5145');
    // chalk tray
    p.r(2, 11, W - 4, 1, PAL.wood3).px(6, 10, PAL.white).px(7, 10, PAL.white);
  });
  const x = fd.tx * TILE + 2;
  const y = fd.ty * TILE - 1;
  let n = -1;
  let label = '';
  return {
    y: y + 14,
    draw(g, f) {
      const d = f.stats?.today.deliveries;
      if (d === undefined || d === null) return;
      if (d !== n) {
        n = d;
        label = d > 999 ? '999' : String(Math.max(0, Math.round(d)));
      }
      g.drawImage(board, x, y);
      const tx = x + 11 + Math.floor((W - 13 - textWidth(label)) / 2);
      drawPixelText(g, label, tx, y + 4, PAL.cream2);
    }
  };
}

// ------------------------------------------------------------------ (WP11) desk geometry for hit testing

/** world rect of a desk / hot-desk place (x, y, w, h), or null */
export function deskRect(world: WorldDef, spotId: string): [number, number, number, number] | null {
  for (const pod of world.pods) {
    const i = pod.desks.indexOf(spotId);
    if (i < 0) continue;
    const d = podDeskGeom(pod, i);
    return [d.x, d.y - 6, 32, 22];
  }
  const sp = world.spots.find((s) => s.id === spotId);
  if (sp && sp.kind === 'laptop') return [sp.x - 8, (sp.ty - 1) * TILE, 16, 16];
  return null;
}

/** bottom-centre anchor of the deliverable on a desk / hot-desk place / widget island desk
 * (`seated`: its owner sits at it; on a bottom-row desk their back covers it: null; `stand`: an
 * overflow standing desk's place) */
export function deliveryAnchor(world: WorldDef, spotId: string, seated = false, stand?: { x: number; y: number }): [number, number] | null {
  if (stand) return standDeskAnchor(stand.x, stand.y);
  for (const pod of world.pods) {
    const i = pod.desks.indexOf(spotId);
    if (i < 0) continue;
    const d = podDeskGeom(pod, i);
    const sl = deskSlots(d.x, d.y, d.top, d.outerLeft);
    // a bottom-row owner sitting in front of it covers it: they are the click target then
    return !d.top && seated ? null : sl.delivery;
  }
  const sp = world.spots.find((s) => s.id === spotId);
  if (!sp) return null;
  if (sp.kind === 'laptop') return [sp.x + 3, (sp.ty - 1) * TILE + 13];
  const mini = world.furniture.find((fd) => fd.kind === 'miniDesk' && fd.tx === sp.tx && fd.ty === sp.ty + 1);
  if (mini) return MINI_DELIVERY(mini.tx * TILE, mini.ty * TILE);
  return null;
}

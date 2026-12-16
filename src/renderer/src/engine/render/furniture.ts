/**
 * Furniture & props: crisp pixel art baked once (rect painting / string maps), wrapped into
 * z-sorted drawables with optional per-frame animation and night light sources.
 */
import { ACCENTS, PAL, mixHex } from '../core/palette';
import { hash01 } from '../core/rng';
import { SCREEN_GLOW, type ScreenMode } from '../sim/director';
import { TILE, type FurnitureDef, type PodDef, type SpotDef, type WorldDef } from '../world/types';
import { WIDGET_SOFA } from '../world/widgetMap';
import { compactNumber, drawPixelText, textWidth } from './font';
import { LIGHT_COLORS, type Drawable, type FrameInfo, type LightPool } from './frame';
import { bake, Painter } from './paint';
import { drawScreen } from './screens';

const O = PAL.ink;

// ------------------------------------------------------------------ shared small sprites

interface Sprites {
  monFront: HTMLCanvasElement;
  monBack: HTMLCanvasElement;
  keyboard: HTMLCanvasElement;
  lampOff: HTMLCanvasElement;
  lampOn: HTMLCanvasElement;
  lampBlink: HTMLCanvasElement;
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

function lampSprite(state: 'off' | 'on' | 'blink'): HTMLCanvasElement {
  return bake(7, 9, (p) => {
    const shade = state === 'blink' ? PAL.yellow1 : PAL.cream2;
    const shadeD = state === 'blink' ? PAL.yellow : PAL.cream0;
    p.r(2, 0, 3, 1, O).r(1, 1, 5, 1, O).r(0, 2, 7, 2, O);
    p.r(2, 1, 3, 1, shade).r(1, 2, 5, 1, shade).hl(1, 3, 5, shadeD);
    if (state !== 'off') p.hl(1, 4, 5, state === 'blink' ? PAL.yellow : PAL.yellow1);
    p.vl(3, state !== 'off' ? 5 : 4, state !== 'off' ? 3 : 4, O);
    p.r(1, 8, 5, 1, O).r(2, 7, 3, 1, PAL.grey1);
  });
}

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
  const mugs = ACCENTS.map(([c, d]) =>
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
    // backrest (front view) + seat + base
    p.rbox(1, 0, 12, 10, PAL.teal2, O);
    p.hl(2, 1, 10, PAL.teal3).vl(11, 2, 7, PAL.teal1);
    p.box(0, 9, 14, 4, PAL.teal1, O);
    p.hl(1, 10, 12, PAL.teal2);
    p.r(6, 13, 2, 2, O);
    p.r(2, 15, 10, 1, O).px(2, 16, O).px(11, 16, O).px(6, 16, O);
  });
  const chairUp = bake(14, 14, (p) => {
    // backrest seen from behind (in front of the sitter)
    p.rbox(1, 0, 12, 9, PAL.teal1, O);
    p.hl(2, 1, 10, PAL.teal2).r(3, 3, 8, 4, mixHex(PAL.teal1, PAL.teal0, 0.5));
    p.r(6, 9, 2, 2, O).px(6, 9, PAL.grey1);
    p.r(2, 11, 10, 1, O).r(3, 11, 8, 1, PAL.grey1).px(2, 12, O).px(11, 12, O).px(6, 12, O).px(4, 13, O).px(9, 13, O);
  });
  const stool = bake(10, 8, (p) => {
    p.rbox(0, 0, 10, 4, PAL.orange, O).hl(1, 1, 8, PAL.yellow);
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
    lampOff: lampSprite('off'),
    lampOn: lampSprite('on'),
    lampBlink: lampSprite('blink'),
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

function lampState(f: FrameInfo, spot: string): 'off' | 'on' | 'blink' {
  const a = f.occ.get(spot);
  if (!a) return 'off';
  if (a.beh.lamp === 'blink') return Math.floor(f.t / 380) % 2 === 0 ? 'blink' : 'on';
  if (f.light.lamps > 0.25 && a.beh.lamp === 'on') return 'on';
  return 'off';
}

interface DeskGeom {
  spot: SpotDef;
  /** desk area left x, surface top y */
  x: number;
  y: number;
  top: boolean;
  outerLeft: boolean;
  seed: number;
}

function drawDeskItems(g: CanvasRenderingContext2D, d: DeskGeom, f: FrameInfo, phase: 'back' | 'front', accent: number): void {
  const s = sprites();
  const { x, y, top, outerLeft, seed } = d;
  if (top && phase === 'back') {
    // keyboard near the sitter, monitor back towards the seam
    g.drawImage(s.keyboard, x + 11, y + 1);
    g.drawImage(s.monBack, x + 9, y + 6);
    const lamp = lampState(f, d.spot.id);
    const lampImg = lamp === 'on' ? s.lampOn : lamp === 'blink' ? s.lampBlink : s.lampOff;
    g.drawImage(lampImg, outerLeft ? x + 2 : x + 23, y + 1);
    g.drawImage(s.mugs[accent % s.mugs.length]!, outerLeft ? x + 25 : x + 3, y + 2);
    const deco = seed % 4;
    if (deco === 1) g.drawImage(s.papers, outerLeft ? x + 22 : x + 2, y + 9);
    else if (deco === 2) g.drawImage(s.cactus, outerLeft ? x + 25 : x + 3, y + 7);
  } else if (!top && phase === 'front') {
    g.drawImage(s.monFront, x + 9, y - 6);
    drawScreen(g, screenFor(f, d.spot.id), x + 11, y - 5, 10, 7, f.t, seed);
    g.drawImage(s.keyboard, x + 11, y + 11);
    const lamp = lampState(f, d.spot.id);
    const lampImg = lamp === 'on' ? s.lampOn : lamp === 'blink' ? s.lampBlink : s.lampOff;
    g.drawImage(lampImg, outerLeft ? x + 2 : x + 23, y + 5);
    g.drawImage(s.mugs[accent % s.mugs.length]!, outerLeft ? x + 25 : x + 3, y + 9);
    const deco = seed % 4;
    if (deco === 0) g.drawImage(s.books, outerLeft ? x + 21 : x + 2, y + 2);
    else if (deco === 3) g.drawImage(s.notes, x + 22, y - 3);
  }
}

function deskLights(l: LightPool, d: DeskGeom, f: FrameInfo): void {
  const mode = screenFor(f, d.spot.id);
  const glow = SCREEN_GLOW[mode];
  if (glow && mode !== 'off') {
    const mx = d.x + 16;
    const my = d.top ? d.y + 11 : d.y - 1;
    l.add(mx, my + (d.top ? -6 : 6), mode === 'idle' ? 16 : 26, glow, mode === 'idle' ? 0.45 : 0.9);
  }
  const lamp = lampState(f, d.spot.id);
  if (lamp !== 'off') {
    const lx = d.outerLeft ? d.x + 5 : d.x + 26;
    l.add(lx, d.top ? d.y + 6 : d.y + 10, lamp === 'blink' ? 34 : 24, lamp === 'blink' ? LIGHT_COLORS.yellow : LIGHT_COLORS.lamp, 1);
  }
}

// ------------------------------------------------------------------ pods

function podBlockSprite(): HTMLCanvasElement {
  return bake(64, 40, (p) => {
    p.r(0, 0, 64, 40, O);
    p.r(1, 1, 62, 31, '#e9bf86');
    p.hl(1, 1, 62, '#f6d9a8');
    for (const yy of [6, 11, 21, 27]) p.hl(2, yy, 60, '#e2b67c');
    p.hl(1, 16, 62, '#c99a62').hl(1, 17, 62, '#f2cf98');
    p.vl(32, 1, 31, '#d8a96f');
    p.r(1, 32, 62, 7, '#a86a3f');
    p.hl(1, 32, 62, '#c4844f');
    p.hl(1, 38, 62, '#7a4a33');
    p.vl(31, 33, 5, '#8a5634').vl(32, 33, 5, '#c4844f');
    p.r(3, 34, 8, 3, '#8a5634').r(53, 34, 8, 3, '#8a5634');
    p.px(6, 35, PAL.wood4).px(57, 35, PAL.wood4);
  });
}

function plateSprite(accent: number): HTMLCanvasElement {
  const [c, d] = ACCENTS[accent % ACCENTS.length]!;
  return bake(60, 12, (p) => {
    p.vl(8, 0, 3, O).vl(51, 0, 3, O);
    p.rbox(0, 2, 60, 10, PAL.cream2, O);
    p.r(1, 3, 4, 8, c).vl(4, 3, 8, d);
    p.hl(5, 10, 54, PAL.cream0);
  });
}

function podDrawables(world: WorldDef, pod: PodDef, out: Drawable[]): void {
  const X0 = pod.tx * TILE;
  const Y0 = pod.ty * TILE;
  const block = podBlockSprite();
  const desks: DeskGeom[] = pod.desks.map((id, i) => {
    const spot = world.spots.find((s) => s.id === id)!;
    const top = i < 2;
    return { spot, x: X0 + (i % 2) * 32, y: top ? Y0 - 8 : Y0 + 8, top, outerLeft: i % 2 === 0, seed: Math.floor(hash01(pod.index, i) * 1000) };
  });
  const accentOf = (f: FrameInfo, d: DeskGeom): number => {
    const a = f.occ.get(d.spot.id) ?? f.homes.get(d.spot.id);
    return a ? a.accent : f.podAccents[pod.index] ?? 0;
  };
  out.push({ y: Y0 - 3, draw: (g) => g.drawImage(block, X0, Y0 - 8) });
  out.push({
    y: Y0 - 1,
    draw(g, f) {
      for (const d of desks) drawDeskItems(g, d, f, 'back', accentOf(f, d));
      for (const d of desks) drawDeskItems(g, d, f, 'front', accentOf(f, d));
    },
    lights(l, f) {
      for (const d of desks) deskLights(l, d, f);
    }
  });
  // name plate
  const plates = ACCENTS.map((_, i) => plateSprite(i));
  out.push({
    y: Y0,
    draw(g, f) {
      if (!f.podNames[pod.index]) return;
      const img = plates[(f.podAccents[pod.index] ?? 0) % plates.length]!;
      g.drawImage(img, pod.plateX - 30, pod.plateY - 2);
    }
  });
}

// ------------------------------------------------------------------ furniture by kind

function chairDrawable(fd: FurnitureDef): Drawable {
  const [sx, sy] = (fd.data ?? '0,0').split(',').map(Number) as [number, number];
  const s = sprites();
  if (fd.facing === 'up') return { y: sy + 1, draw: (g) => g.drawImage(s.chairUp, sx - 7, sy - 10) };
  return { y: sy - 4, draw: (g) => g.drawImage(s.chairDown, sx - 7, sy - 17) };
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
        p.r(4, 20, 10, 9, O).r(5, 21, 8, 7, '#c8603a').hl(5, 21, 8, '#e07c4f').r(5, 26, 8, 2, '#9a4630').hl(3, 20, 12, O).hl(4, 21, 10, '#e07c4f');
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
  const [a, b] = plantSprites(fd.kind);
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
        const [c, d] = ACCENTS[Math.floor(hash01(sy * 3, i * 5) * ACCENTS.length)]!;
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
    p.r(2, 4, 6, 4, O).r(3, 5, 4, 2, PAL.orange0);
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
    const body = PAL.teal2;
    const dark = PAL.teal1;
    // back
    p.rbox(3, 0, 54, 14, body, O);
    p.hl(4, 1, 52, PAL.teal3);
    p.vl(21, 2, 11, dark).vl(39, 2, 11, dark);
    // arms
    p.rbox(0, 6, 7, 20, body, O).hl(1, 7, 5, PAL.teal3).vl(5, 8, 16, dark);
    p.rbox(53, 6, 7, 20, body, O).hl(54, 7, 5, PAL.teal3).vl(58, 8, 16, dark);
    // seat cushions
    for (let i = 0; i < 3; i++) {
      p.rbox(6 + i * 16, 13, 16, 9, body, O);
      p.hl(7 + i * 16, 14, 14, PAL.teal3);
      p.hl(7 + i * 16, 20, 14, dark);
    }
    // base
    p.r(2, 22, 56, 5, O).r(3, 22, 54, 4, PAL.teal1).hl(3, 25, 54, PAL.teal0);
    p.r(4, 27, 3, 1, O).r(53, 27, 3, 1, O);
    // pillows
    p.rbox(8, 6, 9, 8, PAL.orange, O).hl(9, 7, 6, PAL.yellow).vl(15, 8, 4, PAL.orange0);
    p.rbox(43, 6, 9, 8, PAL.pink, O).hl(44, 7, 6, '#f6b4c0').vl(50, 8, 4, PAL.rose);
  });
  const x = fd.tx * TILE + 2;
  const y = fd.ty * TILE + 16 - 28 + 2;
  return { y: fd.ty * TILE + 10, draw: (g) => g.drawImage(img, x, y) };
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
    p.r(1, 8, W - 2, 18, PAL.teal1);
    p.hl(1, 8, W - 2, PAL.teal2);
    for (let x = 1; x < W - 2; x += 24) {
      p.vl(x + 23, 9, 17, PAL.teal0);
      p.r(x + 10, 12, 4, 1, PAL.grey3);
    }
    p.r(1, 26, W - 2, 1, PAL.teal0);
    // sink basin + tap
    p.r(14, 2, 12, 4, PAL.grey2).r(15, 3, 10, 2, PAL.grey1);
    p.r(19, 0, 2, 2, PAL.grey1);
    // fruit bowl
    p.r(36, 2, 10, 4, O).r(37, 3, 8, 2, PAL.cream2).px(38, 1, PAL.red).px(40, 1, PAL.yellow).px(42, 1, PAL.green2).px(39, 0, PAL.orange).px(41, 0, PAL.red);
  });
  const machine = bake(16, 22, (p) => {
    p.rbox(1, 0, 14, 18, PAL.grey0, O);
    p.hl(2, 1, 12, PAL.grey1);
    p.r(3, 3, 10, 4, PAL.red).hl(3, 3, 10, '#e86a5f');
    p.px(10, 4, PAL.yellow).px(4, 5, PAL.white);
    p.r(5, 9, 6, 2, PAL.grey1).r(7, 11, 2, 1, PAL.grey2);
    p.r(4, 12, 8, 1, PAL.grey1);
    p.r(5, 13, 5, 4, O).r(6, 14, 3, 2, PAL.cream2).hl(6, 14, 3, PAL.wood1);
    p.r(0, 18, 16, 3, O).r(1, 18, 14, 2, PAL.grey1);
  });
  const x = fd.tx * TILE;
  const y = fd.ty * TILE + 16 - 28;
  const mx = x + (world.name === 'office' ? 4 * TILE : 0);
  return {
    y: fd.ty * TILE + 15,
    draw(g, f) {
      g.drawImage(img, x, y);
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
          g.fillStyle = !on ? '#20302a' : kind < 0.6 ? '#6fe08a' : kind < 0.85 ? '#f7c95c' : '#76abe0';
          g.fillRect(x + 3 + k * 2, y + 4 + i * 5, 1, 1);
        }
      }
    },
    lights(l, f) {
      l.add(x + 8, y + 16, 18 + f.running * 2, LIGHT_COLORS.green, 0.5);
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
        p.rbox(0, 3, 6, 13, PAL.orange, O).vl(4, 4, 10, PAL.orange0);
        p.rbox(7, 3, 5, 10, PAL.blue, O);
        p.rbox(3, 3, 6, 5, PAL.yellow, O);
      });
    case 'bench':
      return bake(32, 14, (p) => {
        p.rbox(0, 0, 32, 6, PAL.wood3, O);
        p.hl(1, 1, 30, PAL.wood4).hl(1, 4, 30, PAL.wood2);
        p.r(2, 6, 3, 8, O).r(27, 6, 3, 8, O).r(3, 6, 1, 7, PAL.wood1).r(28, 6, 1, 7, PAL.wood1);
      });
    case 'fan':
      return null;
    case 'beanbag':
      return null;
    case 'barStool':
      return bake(10, 12, (p) => {
        p.rbox(0, 0, 10, 4, PAL.orange, O).hl(1, 1, 8, PAL.yellow);
        p.vl(4, 4, 7, O).vl(5, 4, 7, PAL.grey1).r(2, 10, 6, 2, O);
      });
    default:
      return null;
  }
}

function beanbag(fd: FurnitureDef): Drawable {
  const colors: [string, string][] = [
    [PAL.orange, PAL.orange0],
    [PAL.pink, PAL.rose]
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
    p.r(1, 0, 10, 8, O).r(2, 1, 8, 6, PAL.yellow1).hl(2, 6, 8, PAL.yellow);
  });
  const x = fd.tx * TILE + 2;
  const y = fd.ty * TILE + 16 - 32;
  return {
    y: fd.ty * TILE + 14,
    draw(g, f) {
      g.drawImage(img, x, y);
      if (f.light.lamps > 0.2) g.drawImage(lit, x, y);
    },
    lights(l) {
      l.add(x + 6, y + 10, 56, LIGHT_COLORS.warm, 0.9);
    }
  };
}

function meetingTable(fd: FurnitureDef, world: WorldDef): Drawable[] {
  const W = fd.w * TILE;
  const X0 = fd.tx * TILE;
  const Y0 = fd.ty * TILE;
  const img = bake(W, 40, (p) => {
    p.r(0, 0, W, 40, O);
    p.r(1, 1, W - 2, 31, PAL.wood2);
    p.hl(1, 1, W - 2, PAL.wood3);
    for (const yy of [8, 15, 23]) p.hl(2, yy, W - 4, '#9c6238');
    p.r(1, 32, W - 2, 7, PAL.wood1).hl(1, 32, W - 2, '#8a5634').hl(1, 38, W - 2, PAL.wood0);
    p.r(3, 33, 3, 6, PAL.wood0).r(W - 6, 33, 3, 6, PAL.wood0);
    // centre runner + plant
    p.r(W / 2 - 14, 12, 28, 8, PAL.cream1).hl(W / 2 - 14, 19, 28, PAL.cream0);
    p.rbox(W / 2 - 4, 9, 8, 7, PAL.green2, O);
    p.px(W / 2 - 2, 10, PAL.green3);
    p.r(W / 2 - 3, 15, 6, 4, O).r(W / 2 - 2, 16, 4, 2, PAL.teal2);
  });
  const laptops = world.spots.filter((s) => s.kind === 'laptop' && s.tx >= fd.tx && s.tx < fd.tx + fd.w && (s.ty === fd.ty - 1 || s.ty === fd.ty + fd.h));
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

function counterLaptops(world: WorldDef): Drawable {
  const spots = world.spots.filter((s) => s.kind === 'laptop' && s.seat === 'deskFront' && s.ty === 14);
  const s = sprites();
  return {
    y: 13 * TILE + 15.5,
    draw(g, f) {
      for (const sp of spots) {
        const a = f.occ.get(sp.id);
        if (!a) continue;
        g.drawImage(s.laptopFront, sp.x - 6, 13 * TILE - 9);
        drawScreen(g, a.beh.screen, sp.x - 5, 13 * TILE - 8, 10, 5, f.t, sp.tx);
      }
    }
  };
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

let skyCache: { top: string; bottom: string; rows: string[] } | null = null;
function skyRows(top: string, bottom: string, n: number): string[] {
  if (skyCache && skyCache.top === top && skyCache.bottom === bottom && skyCache.rows.length === n) return skyCache.rows;
  const rows: string[] = [];
  for (let i = 0; i < n; i++) rows.push(mixHex(top, bottom, i / Math.max(1, n - 1)));
  skyCache = { top, bottom, rows };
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
      const rows = skyRows(L.skyTop, L.skyBottom, H - 6);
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
      if (L.darkness > 0.5) {
        g.fillStyle = '#f7d77c';
        for (let i = 0; i < 6; i++) {
          const wx = Math.floor(hash01(i, v + 11) * (W - 8));
          const wy = H - 4 - Math.floor(hash01(v + 2, i) * 4);
          if (hash01(i, Math.floor(f.now / 60000)) > 0.35) g.fillRect(x + 4 + wx, y + wy, 1, 1);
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
      g.fillStyle = '#1b2547';
      g.fillRect(sx, sy, 40, 22);
      const st = f.stats;
      const u = st?.today.usage;
      const tokens = u ? u.input + u.output + u.cacheRead + u.cacheWrite : 0;
      // coin icon + tokens
      g.fillStyle = PAL.yellow;
      g.fillRect(sx + 2, sy + 3, 3, 5);
      g.fillRect(sx + 1, sy + 4, 5, 3);
      g.fillStyle = PAL.orange0;
      g.fillRect(sx + 3, sy + 4, 1, 3);
      drawPixelText(g, st ? compactNumber(tokens) : '--', sx + 8, sy + 3, PAL.yellow1);
      drawPixelText(g, 'TOK', sx + 40 - textWidth('TOK') - 1, sy + 3, '#76abe0');
      g.fillStyle = '#2e3a66';
      g.fillRect(sx + 1, sy + 10, 38, 1);
      drawPixelText(g, st ? String(st.today.sessions) : '-', sx + 2, sy + 13, PAL.teal3);
      drawPixelText(g, st ? compactNumber(st.today.toolCalls) : '-', sx + 22, sy + 13, PAL.pink);
      // tiny labels: session person / tool gear
      g.fillStyle = PAL.teal2;
      g.fillRect(sx + 2, sy + 19, 3, 1);
      g.fillRect(sx + 3, sy + 18, 1, 1);
      g.fillStyle = PAL.pink;
      g.fillRect(sx + 22, sy + 19, 3, 1);
      g.fillRect(sx + 23, sy + 18, 1, 1);
      if (Math.floor(f.t / 800) % 2 === 0) {
        g.fillStyle = PAL.red;
        g.fillRect(sx + 37, sy + 19, 2, 2);
      }
    },
    lights(l) {
      l.add(x + 23, y + 18, 40, LIGHT_COLORS.tv, 0.9);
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
        // doodles: a tiny bar chart and a sun
        g.fillStyle = PAL.blue;
        for (let i = 0; i < 5; i++) g.fillRect(x + 8 + i * 4, y + 20 - (3 + ((i * 5) % 9)), 2, 3 + ((i * 5) % 9));
        g.fillRect(x + 6, y + 21, 22, 1);
        drawPixelText(g, 'IDEAS', x + 40, y + 6, PAL.red);
        g.fillStyle = PAL.green1;
        g.fillRect(x + 40, y + 14, 30, 1);
        g.fillRect(x + 40, y + 18, 22, 1);
        return;
      }
      g.fillStyle = PAL.teal1;
      g.fillRect(x + 4, y + 4, W - 8, 1);
      const n = Math.min(4, b.todos.length);
      for (let i = 0; i < n; i++) {
        const td = b.todos[i]!;
        const ry = y + 7 + i * 5;
        g.fillStyle = td.status === 'completed' ? PAL.green1 : td.status === 'in_progress' ? PAL.orange0 : PAL.grey1;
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
    p.r(41, 20, 3, 7, O).px(42, 22, PAL.yellow).px(42, 24, PAL.grey3);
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
      g.fillStyle = f.doorOpen > 0.05 ? PAL.yellow : PAL.orange0;
      g.fillRect(x + 22, y + 4, 2, 2);
      g.fillRect(x + 21, y + 5, 4, 1);
      drawPixelText(g, '1', x + 26, y + 3, f.doorOpen > 0.05 ? PAL.yellow : PAL.grey1);
    },
    lights(l, f) {
      if (f.doorOpen > 0.05) l.add(x + 23, y + 36, 30 * f.doorOpen, LIGHT_COLORS.warm, 1);
      l.add(x + 23, y + 5, 10, LIGHT_COLORS.yellow, 0.6);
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
    p.r(17, 3, 3, 3, PAL.yellow);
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

// ------------------------------------------------------------------ public: build everything

export interface CeilingLight {
  x: number;
  y: number;
  r: number;
  a: number;
  /** lit only while one of these spots is occupied (null = always) */
  spots: readonly string[] | null;
}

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
        drawables.push(chairDrawable(fd));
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
      case 'whiteboard':
        wall.push(whiteboardItem(fd));
        break;
      case 'elevator':
        wall.push(elevatorItem(fd));
        break;
      case 'picture':
        wall.push(pictureItem(fd));
        break;
      case 'rug':
      case 'cables':
        break; // static layer
      default: {
        const img = simpleBake(fd.kind);
        if (img) {
          const x = fd.tx * TILE + Math.floor((fd.w * TILE - img.width) / 2);
          const y = fd.ty * TILE + TILE - img.height - (fd.kind === 'barStool' ? 0 : 1);
          const sortY = fd.kind === 'barStool' ? fd.ty * TILE + 5 : fd.ty * TILE + 13;
          drawables.push(staticDrawable(img, x, y, sortY));
        }
      }
    }
  }
  if (world.name === 'office') {
    drawables.push(counterLaptops(world));
    drawables.push(...glassWallH(world), ...halfWall(world));
  }
  void miniDoorItem;
  const ceiling: CeilingLight[] = [];
  for (const pod of world.pods) ceiling.push({ x: pod.tx * TILE + 32, y: pod.ty * TILE + 8, r: 64, a: 0.5, spots: [...pod.desks, ...pod.stools] });
  if (world.name === 'office') {
    const laptops = world.spots.filter((sp) => sp.kind === 'laptop' && sp.ty < 12).map((sp) => sp.id);
    ceiling.push(
      { x: 3.5 * TILE, y: 6 * TILE, r: 44, a: 0.45, spots: null },
      { x: 35.5 * TILE, y: 7 * TILE, r: 70, a: 0.6, spots: laptops },
      { x: 35 * TILE, y: 18.5 * TILE, r: 64, a: 0.5, spots: null },
      { x: 39.5 * TILE, y: 15 * TILE, r: 44, a: 0.5, spots: null }
    );
  }
  drawables.sort((a, b) => a.y - b.y);
  return { drawables, wall, ceiling };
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
        const lamp = lampState(f, spot.id);
        g.drawImage(lamp === 'on' ? s.lampOn : lamp === 'blink' ? s.lampBlink : s.lampOff, X0 + 2, Y0 - 7);
        g.drawImage(s.mugs[(a?.accent ?? 0) % s.mugs.length]!, X0 + 25, Y0 - 6);
      },
      lights(l, f) {
        // widget night: just a small warm halo around a lit desk lamp — no screen / lamp pools,
        // whose overlapping bands read as rings on the island rug (FOLLOWUPS 21)
        const lamp = lampState(f, spot.id);
        if (lamp !== 'off') l.add(X0 + 5, Y0 - 4, lamp === 'blink' ? 10 : 8, lamp === 'blink' ? LIGHT_COLORS.yellow : LIGHT_COLORS.lamp, 1);
      }
    }
  ];
}

function miniDoor(fd: FurnitureDef): Drawable {
  const x = fd.tx * TILE;
  const frame = bake(18, 22, (p) => {
    p.r(0, 0, 18, 22, O);
    p.r(1, 1, 16, 21, PAL.plum2);
    p.hl(1, 1, 16, PAL.plum3);
    p.r(3, 4, 12, 18, O);
    p.px(8, 2, PAL.yellow).px(9, 2, PAL.yellow);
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
        g.fillStyle = PAL.yellow;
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
    p.rbox(23, 5, 6, 6, PAL.orange, O).hl(24, 6, 4, PAL.yellow);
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
      drawPixelText(g, label, tx, y + 4, PAL.yellow1);
    }
  };
}

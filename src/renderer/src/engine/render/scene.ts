/**
 * Scene renderer: cached static layer (floor / walls / rugs), wall decor, z-sorted furniture +
 * characters, night lighting (multiply light map + additive bloom) and head icons — all at
 * native resolution into an offscreen canvas. The engine blits it with an integer scale.
 */
import { needsMe } from '../../../../shared/attention';
import type { AgentId } from '../../../../shared/types';
import { mixHex, PAL } from '../core/palette';
import { hash01 } from '../core/rng';
import type { Pose } from '../sim/director';
import type { Actor } from '../sim/sim';
import { TILE, tileAt, type Facing, type WorldDef } from '../world/types';
import { animFor, CHAR_AX, CHAR_AY, frameIndex, postureOf, quietTyping, spritesFor, type AnimDef, type Posture } from './characters';
import { LightPool, type Drawable, type FrameInfo } from './frame';
import { buildFurniture, smallSprites, type BuiltFurniture } from './furniture';
import { BUBBLE_H, headIconCanvas, ringCanvas, sweatCanvas, toolBadgeCanvas, zCanvases } from './icons';
import { bake } from './paint';
import { ctxOf, makeCanvas } from './pixbuf';

export interface SceneLayout {
  /** native canvas size */
  W: number;
  H: number;
  /** world origin inside the native canvas */
  ox: number;
  oy: number;
}

export const WIDGET_ISLAND = { w: 192, h: 80 } as const;
/**
 * (WP8) widget caption strip, world px relative to the island origin: 14 native px under the
 * island (native y 110..124); its text is drawn in screen space by the engine overlay.
 */
export const WIDGET_STRIP = { x: 0, y: 89, w: 192, h: 13 } as const;
/** (WP8) waiting longer than this gets a faint pulse ring (WIDGET.md §3) */
export const PULSE_AFTER_MS = 120_000;

export function layoutFor(world: WorldDef): SceneLayout {
  // (WP8) native 210×124: the island (110) + the caption strip (14)
  if (world.name === 'widget') return { W: 210, H: 124, ox: 9, oy: 22 };
  return { W: world.cols * TILE, H: world.rows * TILE, ox: 0, oy: 0 };
}

/** Resolved drawing state of one character for the current frame (reused object). */
export interface ActorVisual {
  anim: AnimDef;
  fi: number;
  flip: boolean;
  posture: Posture;
  pose: Pose;
  facing: Facing;
  seated: boolean;
  /** world y of the top of the head */
  headTop: number;
  /** sprite rows >= clip are empty (seated behind a desk) */
  clip: number;
}

/**
 * `focus`: focus mode — typing slows to a 2-frame loop and every other pose of an agent that does
 * not need the user holds still. `widget`: the widget's light 2-frame typing (WIDGET.md §3).
 */
export function resolveVisual(a: Actor, reduced: boolean, out: ActorVisual, focus = false, widget = false): ActorVisual {
  const seated = a.atSpot && a.seat !== 'stand';
  const posture = postureOf(a.seat, seated);
  let pose: Pose = a.pose;
  const p = a.pose;
  if (a.micro === 'sip' && (p === 'idle' || p === 'drink' || p === 'look' || p === 'chat')) pose = 'drink';
  else if (a.micro === 'stretch' && (p === 'idle' || p === 'drink' || p === 'look')) pose = 'celebrate';
  else if (a.micro === 'look' && seated && (p === 'idle' || p === 'think' || p === 'read')) pose = 'look';
  const facing: Facing = !seated && a.atSpot && a.micro === 'look' ? a.lookFacing : a.facing;
  let anim = animFor(posture, facing, pose);
  const typing = pose === 'type' || pose === 'typeFast';
  if (typing && (widget || focus)) anim = quietTyping(anim, focus);
  const still = reduced ? pose !== 'walk' : focus && !typing && pose !== 'walk' && !needsMe(a.level);
  const fi = still ? 0 : frameIndex(anim, a.t);
  const fr = anim.frames[fi] ?? anim.frames[0]!;
  out.anim = anim;
  out.fi = fi;
  out.flip = facing === 'left';
  out.posture = posture;
  out.pose = pose;
  out.facing = facing;
  out.seated = seated;
  out.headTop = Math.round(a.y) - CHAR_AY + 3 + fr.hy;
  out.clip = Math.min(fr.clip, 26);
  return out;
}

export function newVisual(): ActorVisual {
  return { anim: animFor('stand', 'down', 'idle'), fi: 0, flip: false, posture: 'stand', pose: 'idle', facing: 'down', seated: false, headTop: 0, clip: 26 };
}

/** world-space hit box of a character (sprite bounds, slightly inset) */
export function actorBox(a: Actor, v: ActorVisual, out: Float32Array): Float32Array {
  const x = Math.round(a.x);
  const y = Math.round(a.y) - CHAR_AY;
  out[0] = x - 6;
  out[1] = Math.min(y + 2, v.headTop - 2) - (a.beh.headIcon && a.beh.headIcon !== 'zz' && !a.textBubble ? BUBBLE_H + 2 : 0);
  out[2] = x + 6;
  out[3] = y + Math.min(v.clip, 26);
  return out;
}

// ------------------------------------------------------------------ static layer

const FLOOR = { a: '#dfaa72', b: '#d8a168', c: '#e4b27b', seam: '#c58f59', joint: '#b98149', knot: '#c99258' };

function drawPlanks(g: CanvasRenderingContext2D, X: number, Y: number, W: number, H: number): void {
  const PH = 4;
  const PL = 28;
  for (let row = 0; row * PH < H; row++) {
    const y = Y + row * PH;
    const shift = Math.floor(hash01(row, 3) * PL);
    for (let sx = -shift; sx < W; sx += PL) {
      const seg = Math.floor((sx + shift) / PL);
      const r = hash01(seg + 17, row);
      g.fillStyle = r < 0.34 ? FLOOR.a : r < 0.67 ? FLOOR.b : FLOOR.c;
      const x0 = Math.max(0, sx);
      const x1 = Math.min(W, sx + PL);
      g.fillRect(X + x0, y, x1 - x0, PH - 1);
      if (sx >= 0) {
        g.fillStyle = FLOOR.joint;
        g.fillRect(X + sx, y, 1, PH - 1);
      }
      if (r > 0.86 && x1 - x0 > 12) {
        g.fillStyle = FLOOR.knot;
        g.fillRect(X + x0 + 5 + Math.floor(r * 20) % 8, y + 1, 2, 1);
      }
    }
    g.fillStyle = FLOOR.seam;
    g.fillRect(X, y + PH - 1, W, 1);
  }
}

const RUGS: Record<number, readonly [string, string, string]> = {
  0: ['#c9b5d6', '#a68cb9', '#dccdea'],
  1: ['#b6d2c4', '#8db4a0', '#cfe5da'],
  2: ['#dcc6a4', '#baa07a', '#ecdcc0'],
  3: ['#b8c7e0', '#93a7c9', '#d0dbee'],
  10: ['#c98d6e', '#a9694c', '#e2b293'],
  9: ['#e4a57f', '#c4805c', '#f3c6a5']
};

function drawRug(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, variant: number): void {
  const [base, border, light] = RUGS[variant] ?? RUGS[0]!;
  g.fillStyle = border;
  g.fillRect(x + 1, y, w - 2, h);
  g.fillRect(x, y + 1, w, h - 2);
  g.fillStyle = base;
  g.fillRect(x + 2, y + 2, w - 4, h - 4);
  g.fillStyle = light;
  for (let i = x + 4; i < x + w - 4; i += 2) {
    g.fillRect(i, y + 4, 1, 1);
    g.fillRect(i, y + h - 5, 1, 1);
  }
  for (let j = y + 4; j < y + h - 4; j += 2) {
    g.fillRect(x + 4, j, 1, 1);
    g.fillRect(x + w - 5, j, 1, 1);
  }
  if (variant === 10) {
    // runner: chevrons along the length
    g.fillStyle = light;
    for (let i = x + 10; i < x + w - 10; i += 10) {
      const cy = y + Math.floor(h / 2);
      g.fillRect(i, cy - 2, 1, 1);
      g.fillRect(i + 1, cy - 1, 1, 1);
      g.fillRect(i + 2, cy, 1, 1);
      g.fillRect(i + 1, cy + 1, 1, 1);
      g.fillRect(i, cy + 2, 1, 1);
    }
  }
  if (variant === 9) {
    // lounge rug: diamond motif
    g.fillStyle = light;
    for (let j = y + 10; j < y + h - 8; j += 12) {
      for (let i = x + 12; i < x + w - 10; i += 14) {
        g.fillRect(i, j - 2, 1, 1);
        g.fillRect(i - 1, j - 1, 3, 1);
        g.fillRect(i - 2, j, 5, 1);
        g.fillRect(i - 1, j + 1, 3, 1);
        g.fillRect(i, j + 2, 1, 1);
      }
    }
    g.fillStyle = border;
    for (let j = y + 3; j < y + h - 3; j += 3) {
      g.fillRect(x - 1, j, 1, 1);
      g.fillRect(x + w, j, 1, 1);
    }
  }
}

const WALL = { cap: '#3b2a3f', capHi: '#5b425f', paper: '#f4e4c8', stripe: '#eddabb', dot: '#e2cba6', paperM: '#e3ebdc', stripeM: '#d7e2d2' };

function drawBackWall(g: CanvasRenderingContext2D, world: WorldDef): void {
  const W = world.cols * TILE;
  const x0 = TILE;
  const x1 = W - TILE;
  const split = 28 * TILE + 8;
  g.fillStyle = WALL.cap;
  g.fillRect(0, 0, W, 6);
  g.fillStyle = WALL.capHi;
  g.fillRect(x0, 5, x1 - x0, 1);
  // wallpaper (warm in the workspace, sage in the meeting room)
  g.fillStyle = WALL.paper;
  g.fillRect(x0, 6, split - x0, 28);
  g.fillStyle = WALL.paperM;
  g.fillRect(split, 6, x1 - split, 28);
  for (let x = x0 + 2; x < x1; x += 8) {
    g.fillStyle = x < split ? WALL.stripe : WALL.stripeM;
    g.fillRect(x, 6, 3, 28);
  }
  g.fillStyle = WALL.dot;
  for (let y = 11, k = 0; y < 32; y += 7, k++) for (let x = x0 + 6 + (k % 2) * 4; x < split; x += 8) g.fillRect(x, y, 1, 1);
  g.fillStyle = 'rgba(59,42,63,0.16)';
  g.fillRect(x0, 6, x1 - x0, 2);
  // chair rail + wainscot + baseboard
  g.fillStyle = PAL.cream2;
  g.fillRect(x0, 33, x1 - x0, 1);
  g.fillStyle = PAL.wood2;
  g.fillRect(x0, 34, x1 - x0, 2);
  g.fillStyle = PAL.plum2;
  g.fillRect(x0, 36, x1 - x0, 9);
  for (let x = x0 + 4; x < x1 - 4; x += 32) {
    g.fillStyle = PAL.plum1;
    g.fillRect(x, 37, 28, 1);
    g.fillRect(x, 37, 1, 7);
    g.fillStyle = PAL.plum3;
    g.fillRect(x + 1, 43, 27, 1);
    g.fillRect(x + 27, 38, 1, 6);
  }
  g.fillStyle = PAL.wood1;
  g.fillRect(x0, 45, x1 - x0, 3);
  g.fillStyle = PAL.wood2;
  g.fillRect(x0, 45, x1 - x0, 1);
  g.fillStyle = 'rgba(43,29,43,0.2)';
  g.fillRect(x0, 48, x1 - x0, 2);
}

function drawOuterWalls(g: CanvasRenderingContext2D, world: WorldDef): void {
  const W = world.cols * TILE;
  const H = world.rows * TILE;
  g.fillStyle = WALL.cap;
  g.fillRect(0, 0, TILE, H);
  g.fillRect(W - TILE, 0, TILE, H);
  g.fillRect(0, H - TILE, W, TILE);
  g.fillStyle = WALL.capHi;
  g.fillRect(TILE - 1, 5, 1, H - TILE - 5);
  g.fillRect(W - TILE, 5, 1, H - TILE - 5);
  g.fillRect(TILE - 1, H - TILE, W - 2 * TILE + 2, 1);
  g.fillStyle = 'rgba(43,29,43,0.16)';
  g.fillRect(TILE, 48, 2, H - TILE - 48);
  g.fillRect(W - TILE - 2, 48, 2, H - TILE - 48);
  // tiny rivets on the caps
  g.fillStyle = '#4a3550';
  for (let y = 24; y < H - TILE; y += 32) {
    g.fillRect(6, y, 3, 1);
    g.fillRect(W - 9, y, 3, 1);
  }
  for (let x = 24; x < W - TILE; x += 32) g.fillRect(x, H - 8, 3, 1);
}

function bakeOfficeStatic(world: WorldDef, L: SceneLayout): HTMLCanvasElement {
  const c = makeCanvas(L.W, L.H);
  const g = ctxOf(c);
  drawPlanks(g, 0, 0, L.W, L.H);
  for (let ty = 0; ty < world.rows; ty++) {
    for (let tx = 0; tx < world.cols; tx++) {
      const t = tileAt(world, tx, ty);
      const x = tx * TILE;
      const y = ty * TILE;
      if (t === 'm') {
        g.fillStyle = '#93a8c4';
        g.fillRect(x, y, TILE, TILE);
        g.fillStyle = '#899fbd';
        for (let j = 0; j < TILE; j += 4) for (let i = (j / 4) % 2 ? 2 : 0; i < TILE; i += 4) g.fillRect(x + i, y + j, 2, 2);
      } else if (t === 'l' || (t === 'G' && ty === 12)) {
        for (let j = 0; j < 2; j++) {
          for (let i = 0; i < 2; i++) {
            g.fillStyle = (i + j + tx + ty) % 2 ? '#f3e2c6' : '#ead4b2';
            g.fillRect(x + i * 8, y + j * 8, 8, 8);
          }
        }
      } else if (t === 't') {
        g.fillStyle = '#9794ab';
        g.fillRect(x, y, TILE, TILE);
        g.fillStyle = '#aba8bf';
        g.fillRect(x, y, TILE, 1);
        g.fillRect(x, y, 1, TILE);
        g.fillStyle = '#7c798f';
        g.fillRect(x, y + TILE - 1, TILE, 1);
        g.fillRect(x + TILE - 1, y, 1, TILE);
        g.fillStyle = '#88859c';
        for (let j = 4; j < TILE - 2; j += 4) for (let i = 4; i < TILE - 2; i += 4) g.fillRect(x + i, y + j, 1, 1);
      }
    }
  }
  // door mat
  {
    const mx = TILE + 2;
    const my = 3 * TILE + 3;
    const mw = 3 * TILE - 4;
    const mh = 2 * TILE - 6;
    g.fillStyle = '#5e3328';
    g.fillRect(mx, my, mw, mh);
    g.fillStyle = '#8a4b3a';
    g.fillRect(mx + 2, my + 2, mw - 4, mh - 4);
    g.fillStyle = '#a35d47';
    for (let i = mx + 4; i < mx + mw - 4; i += 3) g.fillRect(i, my + 3, 1, mh - 6);
  }
  for (const fd of world.furniture) {
    if (fd.kind === 'rug') drawRug(g, fd.tx * TILE + 3, fd.ty * TILE + 3, fd.w * TILE - 6, fd.h * TILE - 6, fd.variant ?? 0);
  }
  // server cables
  {
    g.fillStyle = '#2a2836';
    const cable = (pts: readonly number[], hi: string): void => {
      for (let k = 0; k + 3 < pts.length; k += 2) {
        let x = pts[k]!;
        let y = pts[k + 1]!;
        const tx = pts[k + 2]!;
        const ty2 = pts[k + 3]!;
        while (x !== tx || y !== ty2) {
          g.fillStyle = '#2a2836';
          g.fillRect(x, y, 1, 2);
          g.fillStyle = hi;
          g.fillRect(x, y, 1, 1);
          if (x !== tx) x += Math.sign(tx - x);
          if (y !== ty2 && (x === tx || (x + y) % 3 === 0)) y += Math.sign(ty2 - y);
        }
      }
    };
    cable([22, 305, 22, 312, 44, 322, 70, 326, 92, 327], '#4f8bd0');
    cable([38, 305, 40, 316, 62, 332, 94, 334], '#d0544f');
    cable([56, 305, 58, 312, 80, 318, 95, 320], '#5fbf6a');
  }
  // vertical glass partition (meeting room, west side)
  for (let ty = 3; ty <= 11; ty++) {
    if (tileAt(world, 28, ty) !== 'G') continue;
    const x = 28 * TILE + 6;
    const y = ty * TILE;
    g.fillStyle = 'rgba(160,215,235,0.35)';
    g.fillRect(x - 3, y, 10, TILE);
    g.fillStyle = PAL.ink;
    g.fillRect(x, y, 1, TILE);
    g.fillRect(x + 3, y, 1, TILE);
    g.fillStyle = PAL.grey3;
    g.fillRect(x + 1, y, 2, TILE);
    g.fillStyle = '#ffffff';
    if (ty % 2 === 0) g.fillRect(x + 1, y + 4, 1, 5);
  }
  // door posts of the meeting room entrance
  g.fillStyle = PAL.ink;
  g.fillRect(28 * TILE + 5, 9 * TILE - 1, 6, 2);
  g.fillRect(28 * TILE + 5, 11 * TILE - 1, 6, 2);
  drawBackWall(g, world);
  drawOuterWalls(g, world);
  return c;
}

function bakeWidgetStatic(L: SceneLayout): HTMLCanvasElement {
  const c = makeCanvas(L.W, L.H);
  const g = ctxOf(c);
  const X = L.ox;
  const Y = L.oy;
  const w = WIDGET_ISLAND.w;
  const h = WIDGET_ISLAND.h;
  // soft shadow
  g.fillStyle = 'rgba(30,20,35,0.18)';
  g.fillRect(X + 5, Y + h + 6, w - 10, 2);
  g.fillStyle = 'rgba(30,20,35,0.1)';
  g.fillRect(X + 10, Y + h + 8, w - 20, 1);
  // slab thickness (front face)
  g.fillStyle = PAL.ink;
  g.fillRect(X, Y + h - 1, w, 7);
  g.fillRect(X + 1, Y + h + 6, w - 2, 1);
  g.fillStyle = PAL.wood2;
  g.fillRect(X + 1, Y + h, w - 2, 5);
  g.fillStyle = PAL.wood3;
  g.fillRect(X + 1, Y + h, w - 2, 1);
  g.fillStyle = PAL.wood1;
  g.fillRect(X + 1, Y + h + 4, w - 2, 1);
  for (let i = 14; i < w - 2; i += 22) g.fillRect(X + i, Y + h + 1, 1, 3);
  // top surface
  drawPlanks(g, X, Y, w, h);
  g.fillStyle = PAL.ink;
  g.fillRect(X, Y - 1, w, 1);
  g.fillRect(X - 1, Y, 1, h + 5);
  g.fillRect(X + w, Y, 1, h + 5);
  g.fillStyle = '#f0c48c';
  g.fillRect(X, Y, w, 1);
  g.fillStyle = 'rgba(120,70,40,0.25)';
  g.fillRect(X, Y + h - 2, w, 1);
  // rounded corners
  g.clearRect(X - 1, Y - 1, 1, 1);
  g.clearRect(X + w, Y - 1, 1, 1);
  g.clearRect(X - 1, Y + h + 5, 1, 2);
  g.clearRect(X + w, Y + h + 5, 1, 2);
  // small rug under the desks
  drawRug(g, X + 2 * TILE + 6, Y + 6, 8 * TILE - 12, h - 12, 1);
  return c;
}

// ------------------------------------------------------------------ light blobs

const blobCache = new Map<string, Map<number, HTMLCanvasElement>>();

/** banded (posterized) radial light sprite of radius r */
function lightBlob(color: string, r: number): HTMLCanvasElement {
  let byR = blobCache.get(color);
  if (!byR) {
    byR = new Map();
    blobCache.set(color, byR);
  }
  let c = byR.get(r);
  if (c) return c;
  const d = r * 2;
  c = makeCanvas(d, d);
  const g = ctxOf(c);
  const img = g.createImageData(d, d);
  const n = parseInt(color.slice(1), 16);
  const R = (n >> 16) & 255;
  const G = (n >> 8) & 255;
  const B = n & 255;
  for (let y = 0; y < d; y++) {
    for (let x = 0; x < d; x++) {
      const dx = (x + 0.5 - r) / r;
      const dy = (y + 0.5 - r) / r;
      const q = Math.sqrt(dx * dx + dy * dy);
      const dither = (x + y) % 2 === 0 ? 0.025 : -0.025;
      const k = q + dither;
      const a = k < 0.3 ? 1 : k < 0.5 ? 0.8 : k < 0.68 ? 0.58 : k < 0.84 ? 0.36 : k < 1 ? 0.14 : 0;
      const i = (y * d + x) * 4;
      img.data[i] = R;
      img.data[i + 1] = G;
      img.data[i + 2] = B;
      img.data[i + 3] = Math.round(a * 255);
    }
  }
  g.putImageData(img, 0, 0);
  byR.set(r, c);
  return c;
}

// ------------------------------------------------------------------ renderer

export class SceneRenderer {
  readonly canvas: HTMLCanvasElement;
  readonly layout: SceneLayout;
  readonly widget: boolean;
  /** widget: opaque-pixel mask of the static island (pointerOverContent) */
  readonly islandMask: Uint8Array | null;
  private readonly g: CanvasRenderingContext2D;
  private readonly staticLayer: HTMLCanvasElement;
  private readonly light: HTMLCanvasElement;
  private readonly lg: CanvasRenderingContext2D;
  private readonly mask: HTMLCanvasElement | null;
  private readonly built: BuiltFurniture;
  private readonly pool = new LightPool();
  private readonly sorted: Actor[] = [];
  private readonly vis = newVisual();
  private readonly sil: HTMLCanvasElement;
  private readonly silg: CanvasRenderingContext2D;
  private readonly rings: [HTMLCanvasElement, HTMLCanvasElement];
  private readonly shafts: { x: number; img: HTMLCanvasElement }[] = [];
  private ambientSrc = '';
  private ambient = '#ffffff';

  constructor(readonly world: WorldDef) {
    this.widget = world.name === 'widget';
    this.layout = layoutFor(world);
    const { W, H } = this.layout;
    this.canvas = makeCanvas(W, H);
    this.g = ctxOf(this.canvas);
    this.staticLayer = this.widget ? bakeWidgetStatic(this.layout) : bakeOfficeStatic(world, this.layout);
    this.light = makeCanvas(W, H);
    this.lg = ctxOf(this.light);
    this.mask = this.widget ? makeCanvas(W, H) : null;
    this.built = buildFurniture(world);
    this.sil = makeCanvas(16, 26);
    this.silg = ctxOf(this.sil);
    this.rings = [0, 1].map((k) =>
      bake(18, 8, (p) => {
        p.ellipse(9, 4, 8, 3, k ? PAL.yellow : PAL.yellow1);
        p.g.globalCompositeOperation = 'destination-out';
        p.ellipse(9, 4, 6, 2, '#000');
        p.g.globalCompositeOperation = 'source-over';
      })
    ) as [HTMLCanvasElement, HTMLCanvasElement];
    if (this.widget) {
      const data = ctxOf(this.staticLayer).getImageData(0, 0, W, H).data;
      const m = new Uint8Array(W * H);
      for (let i = 0; i < m.length; i++) m[i] = data[i * 4 + 3]! > 0 ? 1 : 0;
      this.islandMask = m;
    } else {
      this.islandMask = null;
      for (const fd of world.furniture) {
        if (fd.kind !== 'window') continue;
        const img = bake(40, 30, (p) => {
          for (let i = 0; i < 30; i++) p.r(Math.floor(i * 0.33) + 2, i, 26, 1, i % 2 ? 'rgba(255,248,220,0.55)' : 'rgba(255,248,220,0.5)');
          p.r(15, 0, 2, 30, 'rgba(0,0,0,0)');
        });
        this.shafts.push({ x: fd.tx * TILE + 1, img });
      }
    }
  }

  /** drawables (furniture) — exposed for tests */
  get drawables(): readonly Drawable[] {
    return this.built.drawables;
  }

  render(list: readonly Actor[], f: FrameInfo, selected: AgentId | null, hovered: AgentId | null): void {
    const g = this.g;
    const { W, H, ox, oy } = this.layout;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
    if (this.widget) g.clearRect(0, 0, W, H);
    g.drawImage(this.staticLayer, 0, 0);
    g.setTransform(1, 0, 0, 1, ox, oy);
    // focus mode: the room holds still (screens, steam, blinking lamps) — agents keep their clocks
    const liveT = f.t;
    if (f.focus) f.t = f.focusT;
    // daylight shafts under the windows
    const day = 1 - f.light.darkness;
    if (day > 0.05 && this.shafts.length) {
      g.globalAlpha = day * 0.28;
      for (const s of this.shafts) g.drawImage(s.img, s.x, 49);
      g.globalAlpha = 1;
    }
    for (const w of this.built.wall) w.draw(g, f);

    // characters sorted by foot y (insertion sort, reused array)
    const arr = this.sorted;
    arr.length = 0;
    for (let i = 0; i < list.length; i++) {
      const a = list[i]!;
      if (a.hidden || a.alpha <= 0.01) continue;
      let j = arr.length;
      arr.push(a);
      while (j > 0 && (arr[j - 1]!.y > a.y || (arr[j - 1]!.y === a.y && arr[j - 1]!.order > a.order))) {
        arr[j] = arr[j - 1]!;
        j--;
      }
      arr[j] = a;
    }
    const D = this.built.drawables;
    let i = 0;
    let j = 0;
    while (i < D.length || j < arr.length) {
      if (j >= arr.length || (i < D.length && D[i]!.y <= arr[j]!.y)) D[i++]!.draw(g, f);
      else {
        const a = arr[j++]!;
        this.drawActor(g, a, f, a.id === selected, a.id === hovered);
      }
    }

    // night lighting
    if (f.light.darkness > 0.02) {
      g.setTransform(1, 0, 0, 1, 0, 0);
      if (this.mask) {
        const mg = ctxOf(this.mask);
        mg.globalCompositeOperation = 'copy';
        mg.drawImage(this.canvas, 0, 0);
        mg.globalCompositeOperation = 'source-over';
      }
      this.lighting(f);
      if (this.mask) {
        g.globalCompositeOperation = 'destination-in';
        g.drawImage(this.mask, 0, 0);
        g.globalCompositeOperation = 'source-over';
      }
    }

    f.t = liveT;
    // head icons stay bright (after lighting)
    g.setTransform(1, 0, 0, 1, ox, oy);
    for (let k = 0; k < arr.length; k++) this.drawIcons(g, arr[k]!, f);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
  }

  private drawActor(g: CanvasRenderingContext2D, a: Actor, f: FrameInfo, selected: boolean, hovered: boolean): void {
    const v = resolveVisual(a, f.reduced, this.vis, f.focus, this.widget);
    const sp = spritesFor(a.app, a.accent);
    const img = sp.frame(v.anim, v.fi, v.flip);
    const x = Math.round(a.x);
    const y = Math.round(a.y);
    const s = smallSprites();
    g.globalAlpha = a.alpha;
    if (!v.seated) g.drawImage(s.shadow, x - 6, y - 2);
    else if (a.seat === 'stool') g.drawImage(s.stool, x - 5, y - 5);
    if (selected && (!v.seated || v.posture === 'lap' || v.posture === 'sofa')) {
      const k = f.reduced ? 0 : Math.floor(f.t / 320) % 2;
      g.drawImage(this.rings[k]!, x - 9, y - 4);
    }
    if (selected || hovered) {
      const sg = this.silg;
      sg.globalCompositeOperation = 'copy';
      sg.drawImage(img, 0, 0);
      sg.globalCompositeOperation = 'source-in';
      sg.fillStyle = selected ? (f.reduced || Math.floor(f.t / 400) % 2 ? PAL.yellow : PAL.yellow1) : '#ffffff';
      sg.fillRect(0, 0, 16, 26);
      sg.globalCompositeOperation = 'source-over';
      const ix = x - CHAR_AX;
      const iy = y - CHAR_AY;
      g.globalAlpha = a.alpha * (selected ? 1 : 0.85);
      g.drawImage(this.sil, ix - 1, iy);
      g.drawImage(this.sil, ix + 1, iy);
      g.drawImage(this.sil, ix, iy - 1);
      g.drawImage(this.sil, ix, iy + 1);
      g.globalAlpha = a.alpha;
    }
    g.drawImage(img, x - CHAR_AX, y - CHAR_AY);
    g.globalAlpha = 1;
  }

  private drawIcons(g: CanvasRenderingContext2D, a: Actor, f: FrameInfo): void {
    if (a.alpha < 0.5) return;
    const v = resolveVisual(a, f.reduced, this.vis, f.focus, this.widget);
    const b = a.beh;
    const cx = Math.round(a.x);
    const top = v.headTop;
    const t = a.t;
    if (needsMe(a.level) && a.atSpot && !a.leaving && f.t - a.levelSince >= PULSE_AFTER_MS) {
      // needed the user for over 2 minutes: a faint ring breathes outwards (2 s), never a flash
      const color = a.level === 'error' ? PAL.red : a.level === 'maybeWaiting' ? PAL.yellow1 : PAL.yellow;
      const ph = f.reduced ? 0.35 : (f.t % 2000) / 2000;
      const rx = 10 + Math.round(ph * 4);
      const ry = 9 + Math.round(ph * 3);
      g.globalAlpha = f.reduced ? 0.4 : 0.55 * (1 - ph);
      g.drawImage(ringCanvas(rx, ry, color), cx - rx, top + 6 - ry);
      g.globalAlpha = 1;
    }
    if (a.textBubble && b.headIcon !== 'zz') {
      // the overlay draws a text bubble (with the same marker) for this agent instead
    } else if (b.headIcon === 'zz') {
      if (a.atSpot) {
        const [big, small] = zCanvases();
        if (f.reduced) g.drawImage(big, cx + 3, top - 8);
        else {
          for (let k = 0; k < 2; k++) {
            const ph = ((t + k * 1000) % 2000) / 2000;
            g.globalAlpha = 1 - ph * 0.85;
            g.drawImage(k ? small : big, cx + 2 + Math.round(ph * 5), top - 4 - Math.round(ph * 10));
          }
          g.globalAlpha = 1;
        }
      }
    } else if (b.headIcon && (a.atSpot || b.headIcon === 'exclaim' || b.headIcon === 'question')) {
      const frame = b.headIcon === 'dots' ? (f.reduced ? 2 : Math.floor(t / 420) % 3) : 0;
      let by = top - BUBBLE_H - 2;
      if ((b.headIcon === 'exclaim' || b.headIcon === 'question') && !f.reduced) by -= Math.floor(t / 300) % 2;
      g.drawImage(headIconCanvas(b.headIcon, frame), cx - 5, by);
    }
    if (b.toolIcon && a.atSpot && v.seated && a.snap.status === 'working') {
      g.drawImage(toolBadgeCanvas(b.toolIcon), cx + 5, top - 2);
    }
    if (b.sweat) {
      const k = f.reduced ? 0 : Math.floor(t / 140) % 6;
      if (k < 5) g.drawImage(sweatCanvas(), cx - 9, top + 3 + k);
    }
    if (v.pose === 'celebrate' && !f.reduced && b.headIcon === 'check') {
      // confetti
      for (let k = 0; k < 5; k++) {
        const ph = ((t + k * 260) % 1300) / 1300;
        const ang = k * 1.3 + 0.4;
        g.fillStyle = CONFETTI[k % CONFETTI.length]!;
        g.fillRect(cx + Math.round(Math.cos(ang) * (4 + ph * 9)), top - 4 + Math.round(-Math.sin(ang) * 5 + ph * ph * 12), 1, 1);
      }
    }
  }

  private lighting(f: FrameInfo): void {
    const L = f.light;
    const pool = this.pool;
    const { W, H, ox, oy } = this.layout;
    pool.clear();
    // the widget gets no ceiling pools: overall ambient + small desk-lamp halos only
    if (L.lamps > 0.01 && !this.widget) {
      for (const c of this.built.ceiling) {
        let on = c.spots === null;
        if (!on && c.spots) {
          for (let k = 0; k < c.spots.length; k++) {
            if (f.occ.has(c.spots[k]!)) {
              on = true;
              break;
            }
          }
        }
        if (on) pool.add(c.x, c.y, c.r, '#ffd9a0', c.a * L.lamps);
      }
    }
    const D = this.built.drawables;
    for (let i = 0; i < D.length; i++) D[i]!.lights?.(pool, f);
    for (const w of this.built.wall) w.lights?.(pool, f);
    const lg = this.lg;
    lg.globalCompositeOperation = 'source-over';
    lg.globalAlpha = 1;
    // the widget floats over the user's desktop: keep it readable (lighter night ambient)
    if (this.widget && this.ambientSrc !== L.ambient) {
      this.ambientSrc = L.ambient;
      this.ambient = mixHex(L.ambient, '#ffffff', 0.58);
    }
    lg.fillStyle = this.widget ? this.ambient : L.ambient;
    lg.fillRect(0, 0, W, H);
    lg.globalCompositeOperation = 'lighter';
    const la = this.widget ? 0.6 : 1;
    for (let i = 0; i < pool.n; i++) {
      const r = Math.max(2, Math.round(pool.r[i]!));
      lg.globalAlpha = Math.min(1, pool.a[i]! * la);
      lg.drawImage(lightBlob(pool.c[i]!, r), Math.round(pool.x[i]! - r + ox), Math.round(pool.y[i]! - r + oy));
    }
    lg.globalAlpha = 1;
    lg.globalCompositeOperation = 'source-over';
    const g = this.g;
    g.globalCompositeOperation = 'multiply';
    g.drawImage(this.light, 0, 0);
    // additive bloom for small, coloured sources (screens, lamps, LEDs)
    g.globalCompositeOperation = 'lighter';
    const k = 0.16 * L.darkness;
    for (let i = 0; i < pool.n; i++) {
      if (pool.r[i]! > 40) continue;
      const r = Math.max(2, Math.round(pool.r[i]! * 0.6));
      g.globalAlpha = Math.min(1, pool.a[i]! * k);
      g.drawImage(lightBlob(pool.c[i]!, r), Math.round(pool.x[i]! - r + ox), Math.round(pool.y[i]! - r + oy));
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
  }
}

const CONFETTI = [PAL.yellow, PAL.pink, PAL.teal3, PAL.orange, PAL.sky] as const;

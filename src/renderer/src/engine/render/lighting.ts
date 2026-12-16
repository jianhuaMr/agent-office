/**
 * (WP11) The light layer (docs/OFFICE.md §3.5): not a flat dark overlay but a light map — the
 * period's ambient colour plus every light pool (ceiling lights of occupied areas, working desks'
 * lamps, monitors, windows, the elevator and the exit sign, dawn / dusk sun beams) — multiplied
 * over the scene, then a soft additive bloom for small coloured sources.
 *
 * People stay readable at any hour: each one carries a faint "presence" light, and a person
 * waiting for the user stands in the brightest, warmest pool of the room (the amber halo).
 *
 * Cost: the static part of the map (ambient + pools + beams) is rebuilt only when its sources
 * change (hash of the light list: the period / minute, which desks work, which areas are lit);
 * per frame it is one copy, a few presence blobs and one multiply.
 */
import { mixHex } from '../core/palette';
import type { Lighting } from '../core/daynight';
import type { LightPool } from './frame';
import { ctxOf, makeCanvas } from './pixbuf';

const blobCache = new Map<string, Map<number, HTMLCanvasElement>>();

/** banded (posterized) radial light sprite of radius r */
export function lightBlob(color: string, r: number): HTMLCanvasElement {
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
  const n = parseInt(color.slice(1, 7), 16);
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

/** a window the sun can shine through: world x range + the floor line under it */
export interface BeamSource {
  x: number;
  w: number;
  /** floor y where the beam starts */
  y: number;
  /** 'down': back-wall window; 'left': east-wall window (beam runs west across the floor) */
  dir: 'down' | 'left';
}

function hashStr(h: number, s: string): number {
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h;
}

function hashNum(h: number, v: number): number {
  return Math.imul(h ^ (v | 0), 16777619);
}

export class LightLayer {
  private readonly map: HTMLCanvasElement;
  private readonly mg: CanvasRenderingContext2D;
  private readonly work: HTMLCanvasElement;
  private readonly wg: CanvasRenderingContext2D;
  private key = 0;
  private ambientSrc = '';
  private ambient = '#ffffff';
  /** rebuilds of the static map (perf / tests) */
  rebuilds = 0;

  constructor(
    private readonly W: number,
    private readonly H: number,
    private readonly widget: boolean,
    private readonly beams: readonly BeamSource[]
  ) {
    this.map = makeCanvas(W, H);
    this.mg = ctxOf(this.map);
    this.work = makeCanvas(W, H);
    this.wg = ctxOf(this.work);
  }

  private ambientOf(L: Lighting): string {
    if (!this.widget) return L.ambient;
    // the widget floats over the user's desktop: keep it readable (lighter night ambient)
    if (this.ambientSrc !== L.ambient) {
      this.ambientSrc = L.ambient;
      this.ambient = mixHex(L.ambient, '#ffffff', 0.58);
    }
    return this.ambient;
  }

  private keyOf(L: Lighting, pool: LightPool): number {
    let h = 2166136261;
    h = hashStr(h, L.ambient);
    h = hashNum(h, Math.round(L.beams * 64));
    h = hashStr(h, L.beamColor);
    for (let i = 0; i < pool.n; i++) {
      h = hashNum(h, pool.x[i]! * 4);
      h = hashNum(h, pool.y[i]! * 4);
      h = hashNum(h, pool.r[i]! * 4);
      h = hashNum(h, pool.a[i]! * 64);
      h = hashStr(h, pool.c[i]!);
    }
    return h >>> 0 || 1;
  }

  private rebuild(L: Lighting, pool: LightPool, ox: number, oy: number): void {
    this.rebuilds++;
    const g = this.mg;
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
    g.fillStyle = this.ambientOf(L);
    g.fillRect(0, 0, this.W, this.H);
    g.globalCompositeOperation = 'lighter';
    const la = this.widget ? 0.6 : 1;
    for (let i = 0; i < pool.n; i++) {
      const r = Math.max(2, Math.round(pool.r[i]!));
      g.globalAlpha = Math.min(1, pool.a[i]! * la);
      g.drawImage(lightBlob(pool.c[i]!, r), Math.round(pool.x[i]! - r + ox), Math.round(pool.y[i]! - r + oy));
    }
    if (L.beams > 0.02) this.drawBeams(g, L, ox, oy, 0.55);
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
  }

  /** slanted sun patches on the floor, posterized in 3 bands that fade with distance */
  private drawBeams(g: CanvasRenderingContext2D, L: Lighting, ox: number, oy: number, k: number): void {
    g.fillStyle = L.beamColor;
    // dawn: the sun rises in the east (beams lean west); dusk: low sun from the west
    const dawn = L.phase === 'dawn' || L.phase === 'late';
    for (const b of this.beams) {
      if (b.dir === 'down') {
        const len = 64;
        const slant = dawn ? -0.55 : 0.6;
        for (let j = 0; j < len; j++) {
          const band = j < len * 0.35 ? 1 : j < len * 0.7 ? 0.66 : 0.33;
          g.globalAlpha = L.beams * k * band;
          const x = Math.round(b.x + slant * j);
          g.fillRect(x + ox, b.y + j + oy, b.w, 1);
        }
      } else if (dawn) {
        // the east window: the beam runs across the floor towards the room
        const len = 72;
        for (let i = 0; i < len; i++) {
          const band = i < len * 0.35 ? 1 : i < len * 0.7 ? 0.66 : 0.33;
          g.globalAlpha = L.beams * k * band;
          g.fillRect(b.x - i + ox, b.y + Math.round(i * 0.35) + oy, 1, b.w);
        }
      }
    }
  }

  /**
   * Multiply the light map over `g` (the scene canvas, identity transform), then add the bloom.
   * `presence`: per-frame lights that move (people), never cached.
   */
  apply(g: CanvasRenderingContext2D, L: Lighting, pool: LightPool, presence: LightPool, ox: number, oy: number): void {
    const dark = L.darkness > 0.02 || L.beams > 0.02 || L.ambient !== '#ffffff';
    if (dark) {
      const key = this.keyOf(L, pool);
      if (key !== this.key) {
        this.key = key;
        this.rebuild(L, pool, ox, oy);
      }
      const wg = this.wg;
      wg.globalCompositeOperation = 'copy';
      wg.globalAlpha = 1;
      wg.drawImage(this.map, 0, 0);
      if (presence.n > 0) {
        wg.globalCompositeOperation = 'lighter';
        for (let i = 0; i < presence.n; i++) {
          const r = Math.max(2, Math.round(presence.r[i]!));
          wg.globalAlpha = Math.min(1, presence.a[i]!);
          wg.drawImage(lightBlob(presence.c[i]!, r), Math.round(presence.x[i]! - r + ox), Math.round(presence.y[i]! - r + oy));
        }
      }
      wg.globalAlpha = 1;
      wg.globalCompositeOperation = 'source-over';
      g.globalCompositeOperation = 'multiply';
      g.drawImage(this.work, 0, 0);
    }
    // additive bloom for small, coloured sources (screens, lamps, LEDs); a whisper by day
    g.globalCompositeOperation = 'lighter';
    const k = this.widget ? 0.16 * L.darkness : 0.05 + 0.15 * L.darkness;
    for (let i = 0; i < pool.n; i++) {
      if (pool.r[i]! > 40) continue;
      const r = Math.max(2, Math.round(pool.r[i]! * 0.6));
      g.globalAlpha = Math.min(1, pool.a[i]! * k);
      g.drawImage(lightBlob(pool.c[i]!, r), Math.round(pool.x[i]! - r + ox), Math.round(pool.y[i]! - r + oy));
    }
    // the people who need the user glow a little by day as well (the only bloom of their colour)
    const kp = 0.12 + 0.18 * L.darkness;
    for (let i = 0; i < presence.n; i++) {
      if (presence.r[i]! < 20) continue;
      const r = Math.max(2, Math.round(presence.r[i]! * 0.8));
      g.globalAlpha = Math.min(1, presence.a[i]! * kp);
      g.drawImage(lightBlob(presence.c[i]!, r), Math.round(presence.x[i]! - r + ox), Math.round(presence.y[i]! - r + oy));
    }
    if (L.beams > 0.02) this.drawBeams(g, L, ox, oy, 0.1);
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
  }
}

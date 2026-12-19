/**
 * Tiny RGBA pixel buffer used to bake string pixel maps (characters, furniture, icons)
 * into canvases once. Composition is pure; only `toCanvas` touches the DOM.
 */
import { hexToRgb } from '../core/palette';

export type ColorKeys = Readonly<Record<string, string | undefined>>;
/** `[firstRow, rows]` string pixel map */
export type Map2 = readonly [number, readonly string[]];

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

export function packColor(hex: string, alpha = 255): number {
  const [r, g, b] = hexToRgb(hex);
  return LITTLE_ENDIAN ? ((alpha << 24) | (b << 16) | (g << 8) | r) >>> 0 : ((r << 24) | (g << 16) | (b << 8) | alpha) >>> 0;
}

export class PixBuf {
  readonly data: Uint32Array;
  constructor(
    readonly w: number,
    readonly h: number
  ) {
    this.data = new Uint32Array(w * h);
  }

  set(x: number, y: number, c: number): void {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    this.data[y * this.w + x] = c;
  }

  get(x: number, y: number): number {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return 0;
    return this.data[y * this.w + x]!;
  }

  fill(x: number, y: number, w: number, h: number, c: number): void {
    for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) this.set(xx, yy, c);
  }

  /**
   * Stamp a string map. `frameW` = logical width used for mirroring (flip around it).
   * `rowFilter` lets callers stamp only some map rows (by absolute map row).
   */
  stamp(
    map: Map2,
    colors: Readonly<Record<string, number | undefined>>,
    dx = 0,
    dy = 0,
    flip = false,
    frameW = 16,
    rowFilter?: (row: number) => boolean
  ): void {
    const [y0, rows] = map;
    for (let r = 0; r < rows.length; r++) {
      const absRow = y0 + r;
      if (rowFilter && !rowFilter(absRow)) continue;
      const line = rows[r]!;
      for (let x = 0; x < line.length; x++) {
        const ch = line[x]!;
        if (ch === '.' || ch === ' ') continue;
        const c = colors[ch];
        if (c === undefined) continue;
        const fx = flip ? frameW - 1 - x : x;
        this.set(fx + dx, absRow + dy, c);
      }
    }
  }

  clearRows(fromY: number, toY = this.h): void {
    for (let y = Math.max(0, fromY); y < Math.min(this.h, toY); y++) this.data.fill(0, y * this.w, (y + 1) * this.w);
  }

  toCanvas(): HTMLCanvasElement {
    const c = makeCanvas(this.w, this.h);
    const g = c.getContext('2d');
    if (g) {
      const img = g.createImageData(this.w, this.h);
      new Uint32Array(img.data.buffer).set(this.data);
      g.putImageData(img, 0, 0);
    }
    return c;
  }

  /**
   * (v0.3.0) The pixels as an ImageBitmap, for a cache of many small images that are only ever
   * drawn (sprite frames). In Chromium a canvas element with a 2D context costs about 23 KB of
   * renderer memory however small it is; a bitmap of the same 18 × 28 frame about 4 KB. Falls
   * back to a canvas where OffscreenCanvas is missing.
   */
  toBitmap(): CanvasImageSource {
    if (typeof OffscreenCanvas === 'undefined') return this.toCanvas();
    const c = new OffscreenCanvas(Math.max(1, this.w), Math.max(1, this.h));
    const g = c.getContext('2d');
    if (!g || typeof c.transferToImageBitmap !== 'function') return this.toCanvas();
    const img = g.createImageData(this.w, this.h);
    new Uint32Array(img.data.buffer).set(this.data);
    g.putImageData(img, 0, 0);
    return c.transferToImageBitmap();
  }
}

export function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(w));
  c.height = Math.max(1, Math.ceil(h));
  return c;
}

export function ctxOf(c: HTMLCanvasElement): CanvasRenderingContext2D {
  const g = c.getContext('2d');
  if (!g) throw new Error('2D canvas context unavailable');
  g.imageSmoothingEnabled = false;
  return g;
}

/** convenience: palette of hex strings → packed colours */
export function packKeys(keys: ColorKeys): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of Object.keys(keys)) {
    const v = keys[k];
    if (v) out[k] = packColor(v);
  }
  return out;
}

/** bake a single map with fixed colours into a canvas of the given size */
export function bakeMap(map: Map2, keys: ColorKeys, w: number, h: number, flip = false): HTMLCanvasElement {
  const b = new PixBuf(w, h);
  b.stamp(map, packKeys(keys), 0, 0, flip, w);
  return b.toCanvas();
}

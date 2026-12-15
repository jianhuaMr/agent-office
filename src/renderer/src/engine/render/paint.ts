/** Bake-time pixel painting helpers (rect based, native resolution). */
import { ctxOf, makeCanvas } from './pixbuf';

export class Painter {
  constructor(readonly g: CanvasRenderingContext2D) {}

  r(x: number, y: number, w: number, h: number, c: string): this {
    if (w <= 0 || h <= 0) return this;
    this.g.fillStyle = c;
    this.g.fillRect(x, y, w, h);
    return this;
  }

  px(x: number, y: number, c: string): this {
    return this.r(x, y, 1, 1, c);
  }

  hl(x: number, y: number, w: number, c: string): this {
    return this.r(x, y, w, 1, c);
  }

  vl(x: number, y: number, h: number, c: string): this {
    return this.r(x, y, 1, h, c);
  }

  /** filled box with 1px outline */
  box(x: number, y: number, w: number, h: number, fill: string, outline: string): this {
    this.r(x, y, w, h, outline);
    return this.r(x + 1, y + 1, w - 2, h - 2, fill);
  }

  /** box with clipped (transparent) corners */
  rbox(x: number, y: number, w: number, h: number, fill: string, outline: string): this {
    this.r(x + 1, y, w - 2, h, outline);
    this.r(x, y + 1, w, h - 2, outline);
    this.r(x + 1, y + 1, w - 2, h - 2, fill);
    return this;
  }

  /** dithered fill: colour b on a checkerboard over the rect */
  dither(x: number, y: number, w: number, h: number, b: string, phase = 0): this {
    this.g.fillStyle = b;
    for (let yy = 0; yy < h; yy++) for (let xx = (yy + phase) & 1; xx < w; xx += 2) this.g.fillRect(x + xx, y + yy, 1, 1);
    return this;
  }

  /** pixel line (Bresenham) */
  line(x0: number, y0: number, x1: number, y1: number, c: string): this {
    this.g.fillStyle = c;
    let x = Math.round(x0);
    let y = Math.round(y0);
    const tx = Math.round(x1);
    const ty = Math.round(y1);
    const dx = Math.abs(tx - x);
    const dy = -Math.abs(ty - y);
    const sx = x < tx ? 1 : -1;
    const sy = y < ty ? 1 : -1;
    let err = dx + dy;
    for (let i = 0; i < 200; i++) {
      this.g.fillRect(x, y, 1, 1);
      if (x === tx && y === ty) break;
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        x += sx;
      }
      if (e2 <= dx) {
        err += dx;
        y += sy;
      }
    }
    return this;
  }

  /** filled pixel ellipse */
  ellipse(cx: number, cy: number, rx: number, ry: number, c: string): this {
    this.g.fillStyle = c;
    for (let y = -ry; y <= ry; y++) {
      const w = Math.round(rx * Math.sqrt(Math.max(0, 1 - (y * y) / (ry * ry + 0.0001))));
      this.g.fillRect(Math.round(cx - w), Math.round(cy + y), w * 2 + 1, 1);
    }
    return this;
  }
}

export interface Sprite {
  c: HTMLCanvasElement;
  /** top-left offset relative to the drawable's anchor */
  ox: number;
  oy: number;
}

export function bake(w: number, h: number, fn: (p: Painter) => void): HTMLCanvasElement {
  const c = makeCanvas(w, h);
  fn(new Painter(ctxOf(c)));
  return c;
}

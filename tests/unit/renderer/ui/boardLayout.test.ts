import { describe, expect, it } from 'vitest';
import { ART, boardLayout, STRIP_MIN_BOTTOM, STRIP_OVERLAY_H, type BoardLayout } from '../../../../src/renderer/src/ui/board/layout';
import { autoFitK } from '../../../../src/renderer/src/engine/core/fit';

function wholeDevicePixels(l: BoardLayout, dpr: number): void {
  for (const r of [l.office, l.canvas, l.strip]) {
    for (const v of [r.x, r.y, r.w, r.h]) expect(Number.isInteger(Math.round(v * dpr * 1e6) / 1e6)).toBe(true);
  }
}

describe('boardLayout', () => {
  it('the art is the office map', () => {
    expect(ART).toEqual({ w: 608, h: 352 });
  });

  // tablet-shaped displays (4:3 and near it) at 2x, and common monitors at 1x
  const cases: Array<[number, number, number, number, 'bottom' | 'right' | 'overlay']> = [
    [1024, 768, 2, 3, 'bottom'],
    [1080, 810, 2, 3, 'bottom'],
    [1180, 820, 2, 3, 'bottom'],
    [1194, 834, 2, 3, 'bottom'],
    [1366, 1024, 2, 4, 'bottom'],
    [1920, 1080, 1, 3, 'overlay'],
    [2560, 1440, 1, 4, 'overlay'],
    [1500, 720, 1, 2, 'right']
  ];

  it.each(cases)('%ix%i @%i: K=%i, strip %s, whole device pixels', (w, h, dpr, k, mode) => {
    const l = boardLayout(w, h, dpr);
    expect(l.k).toBe(k);
    expect(l.strip.mode).toBe(mode);
    wholeDevicePixels(l, dpr);
    // the office is drawn at K device px per art px, inside the canvas, inside the window
    expect(l.office.w * dpr).toBe(ART.w * k);
    expect(l.office.h * dpr).toBe(ART.h * k);
    expect(l.office.x).toBeGreaterThanOrEqual(l.canvas.x);
    expect(l.office.x + l.office.w).toBeLessThanOrEqual(l.canvas.x + l.canvas.w + 1e-9);
    expect(l.canvas.x + l.canvas.w).toBeLessThanOrEqual(w + 1e-9);
    expect(l.canvas.y + l.canvas.h).toBeLessThanOrEqual(h + 1e-9);
    // the same K the engine picks for the canvas with the board's fit option (never shrunk to make room)
    expect(autoFitK(l.canvas.w, l.canvas.h, ART.w, ART.h, dpr, 0)).toBe(k);
  });

  it('bottom band: under the office, full width, at least the minimum', () => {
    const l = boardLayout(1180, 820, 2);
    expect(l.canvas).toEqual({ x: 0, y: 0, w: 1180, h: 528 });
    expect(l.office).toEqual({ x: 134, y: 0, w: 912, h: 528 });
    expect(l.strip).toEqual({ mode: 'bottom', x: 0, y: 528, w: 1180, h: 292 });
    expect(l.strip.h).toBeGreaterThanOrEqual(STRIP_MIN_BOTTOM);
  });

  it('right band: beside the office, full height', () => {
    const l = boardLayout(1500, 720, 1);
    expect(l.canvas).toEqual({ x: 0, y: 0, w: 1216, h: 720 });
    expect(l.strip).toEqual({ mode: 'right', x: 1216, y: 0, w: 284, h: 720 });
  });

  it('overlay: the canvas fills the window, the strip lies over its bottom edge', () => {
    const l = boardLayout(1920, 1080, 1);
    expect(l.canvas).toEqual({ x: 0, y: 0, w: 1920, h: 1080 });
    expect(l.strip).toEqual({ mode: 'overlay', x: 0, y: 1080 - STRIP_OVERLAY_H, w: 1920, h: STRIP_OVERLAY_H });
  });

  it('fractional density (1.5): every rect is still whole device pixels', () => {
    for (const [w, h] of [
      [1280, 800],
      [1366, 768],
      [1001, 667]
    ] as const) {
      wholeDevicePixels(boardLayout(w, h, 1.5), 1.5);
    }
    expect(boardLayout(1280, 800, 1.5)).toMatchObject({ k: 3, strip: { mode: 'bottom' } });
  });

  it('a window smaller than the art: K=1 (overflows rather than resampling); bad input does not throw', () => {
    expect(boardLayout(400, 300, 1)).toMatchObject({ k: 1 });
    expect(boardLayout(0, 0, 1).k).toBe(1);
    expect(boardLayout(Number.NaN, 800, Number.NaN).k).toBe(1);
  });
});

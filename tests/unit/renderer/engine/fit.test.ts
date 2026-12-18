import { describe, expect, it } from 'vitest';
import {
  AUTO_FIT_MIN_FILL,
  autoFitK,
  BUTTON_ZOOM_FACTOR,
  manualK,
  maxZoomK,
  minZoomK,
  snapK,
  wheelZoomFactor,
  zoomScale
} from '../../../../src/renderer/src/engine/core/fit';
import { OFFICE_WORLD } from '../../../../src/renderer/src/engine/world/officeMap';
import { TILE } from '../../../../src/renderer/src/engine/world/types';

/**
 * The fit policy is independent of the map size; its cases below are written for the v0.1
 * office (704 × 416 native px). The real office size and what it buys are checked separately.
 */
const W = 704;
const H = 416;

describe('office size (WP11: tightened map, larger people)', () => {
  const OW = OFFICE_WORLD.cols * TILE;
  const OH = OFFICE_WORLD.rows * TILE;

  it('the office is 608x352 native pixels (38 × 22 tiles)', () => {
    expect([OW, OH]).toEqual([608, 352]);
  });

  it.each([
    // 1440 × 900 at DPR 1: the playground's full window, and the app's office canvas beside the side panel
    ['full 1440x900 window', 1440, 900, 2, 1440 / OW],
    ['app office canvas at 1440x900', 1060, 812, 1060 / 704, 1060 / OW]
  ])('auto fit grows at least 12%%: %s', (_label, cssW, cssH, before, after) => {
    expect(autoFitK(cssW, cssH, W, H, 1)).toBeCloseTo(before, 6);
    const k = autoFitK(cssW, cssH, OW, OH, 1);
    expect(k).toBeCloseTo(after, 6);
    expect(k / before).toBeGreaterThanOrEqual(1.12);
  });
});

describe('office auto-fit (FOLLOWUPS 23)', () => {
  it.each([
    // [label, css canvas w, h, dpr, expected K (device px per native px)]
    ['1440x900 window, DPR 1 → fractional fill', 1108, 812, 1, 1108 / 704],
    ['1440x900 window, DPR 2 → 3 device px (1.5x), pixel perfect', 1108, 812, 2, 3],
    ['1920x1080 window, DPR 1 → 2x would fill 89%: fractional', 1588, 992, 1, 1588 / 704],
    ['exact 2x fit, DPR 1', 1408, 832, 1, 2],
    ['just under 1.18x, DPR 1 → 1x fills 85%: fractional (v0.2.1)', 704 * 1.17, 416 * 1.17, 1, 1.17],
    ['1.05x, DPR 1 → 1x still fills >= 95%', 704 * 1.05, 416 * 1.05, 1, 1],
    ['DPR 1.25, fit 1.5 → 1.875 device px: fractional', 1056, 624, 1.25, 1.875],
    ['DPR 1.25, fit 2.4 → exactly 3 device px', 1689.6, 998.4, 1.25, 3],
    ['DPR 1.25, fit 1.7 → 2.125 device px: 2 fills 94%, fractional', 1196.8, 707.2, 1.25, 2.125],
    ['tiny window never goes below 1 device px', 300, 200, 1, 1],
    ['tiny window on DPR 2', 300, 200, 2, 1],
    ['height-limited (wide, short window), 1x fills 87%: fractional', 2400, 480, 1, 480 / 416],
    ['height-limited (wide, short window), 1x fills 83% → fractional', 2400, 500, 1, 500 / 416]
  ])('%s', (_label, cssW, cssH, dpr, expected) => {
    const k = autoFitK(cssW, cssH, W, H, dpr);
    expect(k).toBeCloseTo(expected, 6);
    const fit = Math.min(cssW / W, cssH / H) * dpr;
    if (Number.isInteger(k)) expect(k / fit >= AUTO_FIT_MIN_FILL || fit < 1).toBe(true);
    else expect(Math.floor(fit) / fit).toBeLessThan(AUTO_FIT_MIN_FILL);
    // never larger than the canvas
    if (fit >= 1) expect(k).toBeLessThanOrEqual(fit + 1e-9);
  });

});

describe('fine zoom (WP7): step, snap, clamp', () => {
  it('snaps K to a whole number of device pixels only within 3%', () => {
    expect(snapK(2)).toBe(2);
    expect(snapK(2.05)).toBe(2);
    expect(snapK(1.95)).toBe(2);
    expect(snapK(2.07)).toBe(2.07);
    expect(snapK(1.2)).toBe(1.2);
    expect(snapK(1.5)).toBe(1.5);
    expect(snapK(1.03)).toBe(1);
    expect(snapK(10.25)).toBe(10); // relative: 3% of 10
    expect(snapK(0.98)).toBe(1);
    expect(snapK(0.7)).toBe(0.7); // no whole pixel below 1
  });

  it('minimum = the auto fit (or the exact fit below 1 device px), never below 0.5 CSS (v0.2.1)', () => {
    expect(minZoomK(1108, 812, W, H, 1)).toBeCloseTo(autoFitK(1108, 812, W, H, 1), 9); // zooming out ends at the fit
    expect(minZoomK(1108, 812, W, H, 1)).toBeGreaterThan(1); // not at 1 CSS px in a large window
    expect(minZoomK(528, 312, W, H, 1)).toBeCloseTo(0.75, 9); // fit 0.75
    expect(minZoomK(200, 120, W, H, 1)).toBe(0.5); // fit 0.28 → floor 0.5 CSS
    expect(minZoomK(1108, 812, W, H, 2)).toBe(autoFitK(1108, 812, W, H, 2));
    expect(minZoomK(1108, 812, W, H, 3)).toBe(autoFitK(1108, 812, W, H, 3));
    expect(maxZoomK(8, 2)).toBe(16);
  });

  it('manual scales: any float in range, clamped, then snapped', () => {
    expect(manualK(1.2, 1, 1, 8)).toBeCloseTo(1.2, 9);
    expect(manualK(1.5, 2, 1, 16)).toBe(3);
    expect(manualK(1.5, 1, 1, 8)).toBe(1.5);
    expect(manualK(1.02, 1, 1, 8)).toBe(1);
    expect(manualK(2, 1.25, 1, 10)).toBe(2.5);
    expect(manualK(0.1, 2, 1, 16)).toBe(1);
    expect(manualK(0.1, 1, 0.5, 8)).toBe(0.5);
    expect(manualK(20, 2, 1, 16)).toBe(16);
    expect(manualK(Number.NaN, 2, 1, 16)).toBe(2);
  });

  it('a wheel notch is ~10%, proportional to the delta, capped at 3 notches', () => {
    expect(wheelZoomFactor(-100, 0)).toBeCloseTo(1.1, 9);
    expect(wheelZoomFactor(100, 0)).toBeCloseTo(1 / 1.1, 9);
    expect(wheelZoomFactor(0, 0)).toBe(1);
    // trackpad: ten 10px events = one notch
    let f = 1;
    for (let i = 0; i < 10; i++) f *= wheelZoomFactor(-10, 0);
    expect(f).toBeCloseTo(1.1, 9);
    expect(wheelZoomFactor(-3, 1)).toBeCloseTo(1.1, 9); // 3 lines = one notch
    expect(wheelZoomFactor(1, 2)).toBeCloseTo(1 / 1.1, 9); // one page
    expect(wheelZoomFactor(-5000, 0)).toBeCloseTo(1.1 ** 3, 9);
  });

  it('zoomScale multiplies and clamps the continuous scale; small steps accumulate past a snap', () => {
    expect(zoomScale(1, BUTTON_ZOOM_FACTOR, 1, 1, 8)).toBeCloseTo(1.2, 9);
    expect(zoomScale(1, 1 / BUTTON_ZOOM_FACTOR, 1, 1, 8)).toBe(1);
    expect(zoomScale(7.5, 1.2, 1, 1, 8)).toBe(8);
    expect(zoomScale(1.5, 1.2, 2, 1, 16)).toBeCloseTo(1.8, 9);
    // from a snapped 2x, 1% trackpad steps: the rendered K stays 2 for a while, then moves on
    let s = 2;
    const ks: number[] = [];
    for (let i = 0; i < 6; i++) {
      s = zoomScale(s, wheelZoomFactor(-10, 0), 1, 1, 8);
      ks.push(manualK(s, 1, 1, 8));
    }
    expect(ks[0]).toBe(2);
    expect(ks[5]).toBeGreaterThan(2);
  });
});

describe('autoFitK: minimum fill (v0.3.0, the board)', () => {
  it('defaults to AUTO_FIT_MIN_FILL: an exact fit when the whole number would leave too much empty', () => {
    // fit 1.9: K=1 would fill 53%, so the default falls back to the exact fit
    expect(autoFitK(608 * 1.9, 2000, 608, 352, 1)).toBeCloseTo(1.9, 9);
    expect(autoFitK(608 * 1.9, 2000, 608, 352, 1, AUTO_FIT_MIN_FILL)).toBeCloseTo(1.9, 9);
  });

  it('minFill 0: always whole device pixels (never resampled), at least 1', () => {
    expect(autoFitK(608 * 1.9, 2000, 608, 352, 1, 0)).toBe(1);
    expect(autoFitK(1180, 528, 608, 352, 2, 0)).toBe(3);
    expect(autoFitK(1919, 1079, 608, 352, 1, 0)).toBe(3);
    expect(autoFitK(300, 200, 608, 352, 1, 0)).toBe(1);
    for (const [w, h, dpr] of [
      [1024, 768, 2],
      [1366, 1024, 2],
      [2560, 1440, 1],
      [1280, 800, 1.5]
    ] as const) {
      expect(Number.isInteger(autoFitK(w, h, 608, 352, dpr, 0))).toBe(true);
    }
  });
});

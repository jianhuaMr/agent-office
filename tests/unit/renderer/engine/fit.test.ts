import { describe, expect, it } from 'vitest';
import { AUTO_FIT_MIN_FILL, autoFitK, manualK, zoomStep } from '../../../../src/renderer/src/engine/core/fit';
import { OFFICE_WORLD } from '../../../../src/renderer/src/engine/world/officeMap';
import { TILE } from '../../../../src/renderer/src/engine/world/types';

const W = OFFICE_WORLD.cols * TILE;
const H = OFFICE_WORLD.rows * TILE;

describe('office auto-fit (FOLLOWUPS 23)', () => {
  it('the office is 704x416 native pixels', () => {
    expect([W, H]).toEqual([704, 416]);
  });

  it.each([
    // [label, css canvas w, h, dpr, expected K (device px per native px)]
    ['1440x900 window, DPR 1 → fractional fill', 1108, 812, 1, 1108 / 704],
    ['1440x900 window, DPR 2 → 3 device px (1.5x), pixel perfect', 1108, 812, 2, 3],
    ['1920x1080 window, DPR 1 → 2x, pixel perfect', 1588, 992, 1, 2],
    ['exact 2x fit, DPR 1', 1408, 832, 1, 2],
    ['just under 1.18x, DPR 1 → 1x still fills >= 85%', 704 * 1.17, 416 * 1.17, 1, 1],
    ['DPR 1.25, fit 1.5 → 1.875 device px: fractional', 1056, 624, 1.25, 1.875],
    ['DPR 1.25, fit 2.4 → exactly 3 device px', 1689.6, 998.4, 1.25, 3],
    ['DPR 1.25, fit 1.7 → 2.125 device px: 2 fills 94%', 1196.8, 707.2, 1.25, 2],
    ['tiny window never goes below 1 device px', 300, 200, 1, 1],
    ['tiny window on DPR 2', 300, 200, 2, 1],
    ['height-limited (wide, short window), 1x fills 87%', 2400, 480, 1, 1],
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

  it('manual scales snap to whole device pixels', () => {
    expect(manualK(1.5, 2, 8)).toBe(3);
    expect(manualK(1.5, 1, 8)).toBe(2);
    expect(manualK(2, 1.25, 8)).toBe(3); // 2.5 → 3
    expect(manualK(0.1, 2, 8)).toBe(1);
    expect(manualK(20, 2, 8)).toBe(16);
    expect(manualK(Number.NaN, 2, 8)).toBe(2);
  });

  it('zoom steps move one device pixel (to the neighbouring whole pixel from a fractional fill)', () => {
    expect(zoomStep(3, 1, 2, 1, 8)).toBe(2); // K 3 → 4 device px = 2 CSS
    expect(zoomStep(3, -1, 2, 1, 8)).toBe(1); // K 3 → 2
    expect(zoomStep(2, -1, 2, 1, 8)).toBe(1); // at 1 CSS px: no further
    expect(zoomStep(1.574, 1, 1, 1, 8)).toBe(2);
    expect(zoomStep(1.574, -1, 1, 1, 8)).toBe(1);
    expect(zoomStep(2.4, -1, 1, 1, 8)).toBe(2);
    expect(zoomStep(16, 1, 2, 1, 8)).toBe(8); // max
    expect(zoomStep(1.875, 1, 1.25, 1, 8)).toBe(2 / 1.25);
  });
});

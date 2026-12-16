import { describe, expect, it } from 'vitest';
import { toolBadgeColors } from '../../../../src/renderer/src/engine/render/icons';
import { hexToRgb } from '../../../../src/renderer/src/engine/core/palette';
import { LEGEND_COLOR } from '../../../../src/shared/legend';

const TOOLS = ['pencil', 'book', 'magnifier', 'terminal', 'globe', 'phone', 'note', 'gear', 'bulb'] as const;
const STATUS = ['waiting', 'maybeWaiting', 'delivered', 'error', 'unconfirmed'] as const;

const dist = (a: string, b: string): number => {
  const [r1, g1, b1] = hexToRgb(a);
  const [r2, g2, b2] = hexToRgb(b);
  return Math.hypot(r1 - r2, g1 - g2, b1 - b2);
};

/** hue (degrees), chroma and lightness (0..1) */
function hsl(hex: string): [number, number, number] {
  const [r, g, b] = hexToRgb(hex).map((v) => v / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const h = max === r ? ((g - b) / d + (g < b ? 6 : 0)) * 60 : max === g ? ((b - r) / d + 2) * 60 : ((r - g) / d + 4) * 60;
  return [h, d, l];
}

describe('tool badges', () => {
  // a coloured badge must not share a status colour's hue at a similar lightness (a blue book
  // frame read as the blue "delivered" bubble at 1×, though its RGB was far from it)
  for (const tool of TOOLS) {
    it(`${tool}: no colour of a status hue`, () => {
      for (const c of toolBadgeColors(tool)) {
        const [h, s, l] = hsl(c);
        if (s < 0.15) continue;
        for (const k of STATUS) {
          const [hk, sk, lk] = hsl(LEGEND_COLOR[k]);
          if (sk < 0.15) continue;
          const dh = Math.min(Math.abs(h - hk), 360 - Math.abs(h - hk));
          expect(dh < 20 && Math.abs(l - lk) < 0.3, `${tool} ${c} vs ${k} ${LEGEND_COLOR[k]}`).toBe(false);
        }
      }
    });
  }

  // TRUST.md §2.6: the status colours belong to the status bubbles and halos alone
  for (const tool of TOOLS) {
    it(`${tool}: no colour close to a status colour of the legend`, () => {
      for (const c of toolBadgeColors(tool)) {
        for (const k of STATUS) expect(dist(c, LEGEND_COLOR[k]), `${tool} ${c} vs ${k} ${LEGEND_COLOR[k]}`).toBeGreaterThan(60);
      }
    });
  }
});

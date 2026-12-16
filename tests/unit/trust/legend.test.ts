/** (WP9) One status legend for both windows (docs/TRUST.md §2.6): CSS mirrors src/shared/legend.ts. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { LEGEND_COLOR, legendVar, type LegendKey } from '@shared/legend';

const css = (rel: string): string => readFileSync(fileURLToPath(new URL(`../../../src/renderer/src/ui/${rel}`, import.meta.url)), 'utf8');

function vars(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of text.matchAll(/(--lg-[A-Za-z]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g)) out.set(m[1]!, m[2]!.toLowerCase());
  return out;
}

describe('status legend', () => {
  for (const file of ['theme.css', 'widget/widget.css']) {
    it(`${file} defines every legend colour with the shared value`, () => {
      const v = vars(css(file));
      for (const key of Object.keys(LEGEND_COLOR) as LegendKey[]) {
        expect(v.get(legendVar(key)), `${file} ${legendVar(key)}`).toBe(LEGEND_COLOR[key].toLowerCase());
      }
    });
  }

  it('the widget no longer uses the WP8 teal for deliveries', () => {
    expect(css('widget/widget.css')).not.toMatch(/--teal|#3fd0bd/i);
  });

  it('delivered is blue, unconfirmed grey (distinct from every other level)', () => {
    const values = Object.values(LEGEND_COLOR);
    expect(new Set(values).size).toBe(values.length);
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(LEGEND_COLOR.delivered.slice(i, i + 2), 16));
    expect(b!).toBeGreaterThan(r! + 40);
    expect(b!).toBeGreaterThan(g!);
    const grey = [1, 3, 5].map((i) => parseInt(LEGEND_COLOR.unconfirmed.slice(i, i + 2), 16));
    expect(Math.max(...grey) - Math.min(...grey)).toBeLessThan(30);
  });
});

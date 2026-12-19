import { describe, expect, it } from 'vitest';
import { INFO_LINE, infoSegments, layoutInfoCounts, type Measure } from '../../../../src/renderer/src/engine/render/infoLayout';
import { spaceStrings } from '../../../../src/renderer/src/engine/render/spaceText';
import { LEGEND_COLOR } from '../../../../src/shared/legend';
import type { InfoView } from '../../../../src/renderer/src/engine/render/frame';

/**
 * A bold UI font, a little wider than Chromium's measure of the office font stack (CJK 1 em,
 * digits 0.67 em, "Waiting 12" 5.0 em): if this fits, the real text fits.
 */
const measure: Measure = (t, px) => {
  let w = 0;
  for (const ch of t) {
    if (/[　-鿿]/.test(ch)) w += 1;
    else if (/[0-9–]/.test(ch)) w += 0.68;
    else if (ch === ' ' || ch === '·') w += 0.3;
    else if (/[A-Z]/.test(ch)) w += 0.75;
    else w += 0.56;
  }
  return w * px;
};

/** the info screen at scale K (dpr 1): as engine.ts lays it out */
function screen(K: number): { w: number; h: number; pxMax: number; pxMin: number } {
  const w = 90 * K - 2 * 3 * K;
  const h = 26 * K * 0.52;
  return { w, h, pxMax: Math.max(8, Math.min(5.4 * K, 16)), pxMin: 8 };
}

const info = (o: Partial<InfoView>): InfoView => ({ waiting: 0, error: 0, maybe: 0, working: 0, line: null, ...o });

describe('info screen count line', () => {
  it('errors are their own red segment, shown only when there are some; 等你 never includes them', () => {
    const S = spaceStrings('zh-CN');
    const none = infoSegments(info({ waiting: 0, error: 0, working: 3 }), S);
    expect(none.map((s) => s.text)).toEqual(['等你 0', '工作中 3']);
    expect(none[0]!.color).not.toBe(LEGEND_COLOR.waiting);
    const some = infoSegments(info({ waiting: 0, error: 2, maybe: 1, working: 3 }), S);
    expect(some.map((s) => s.text)).toEqual(['等你 0', '出错 2', '可能 1', '工作中 3']);
    // no running total on the wall: only counts of right now
    for (const segs of [none, some]) expect(segs.some((s) => s.text.includes('今日'))).toBe(false);
    // (v0.3.0) the wall keeps no total at all: no field and no words for one
    expect(Object.keys(info({}))).not.toContain('today');
    for (const loc of ['zh-CN', 'en'] as const) expect(Object.values(spaceStrings(loc)).filter((v) => typeof v === 'string').join('|')).not.toMatch(/今日|今天|today/i);
    expect(some[1]!.color).toBe(LEGEND_COLOR.error);
    expect(some[0]!.color).not.toBe(LEGEND_COLOR.waiting);
    expect(infoSegments(info({ waiting: 1 }), S)[0]!.color).toBe(LEGEND_COLOR.waiting);
    expect(infoSegments(info({ error: 1 }), spaceStrings('en'))[1]!.text).toBe('Errors 1');
  });

  const cases: [string, InfoView][] = [
    ['small counts', info({ waiting: 1, working: 3 })],
    ['two-digit counts', info({ waiting: 12, working: 15 })],
    ['maybe', info({ waiting: 12, maybe: 4, working: 15 })],
    ['error', info({ waiting: 12, error: 3, working: 15 })],
    ['everything', info({ waiting: 12, error: 13, maybe: 14, working: 15 })],
    ['no stats', info({ waiting: 2, working: 1 })]
  ];

  for (const locale of ['zh-CN', 'en'] as const) {
    for (const K of [1.5, 1.74, 2.37]) {
      for (const [name, v] of cases) {
        it(`${locale}, K ${K}, ${name}: fits, legible, every count whole`, () => {
          const S = spaceStrings(locale);
          const segs = infoSegments(v, S);
          const sc = screen(K);
          const L = layoutInfoCounts(segs, sc, sc.pxMax, sc.pxMin, measure);
          expect(L.px).toBeGreaterThanOrEqual(sc.pxMin);
          expect(L.lines.length * L.px * INFO_LINE).toBeLessThanOrEqual(sc.h + 1e-6);
          const shown: string[] = [];
          for (const line of L.lines) {
            expect(line.width).toBeLessThanOrEqual(sc.w + 1e-6);
            let x = 0;
            for (const it of line.items) {
              expect(it.dx).toBeCloseTo(x, 6);
              x += measure(it.text, L.px);
              if (it.text !== ' · ') shown.push(it.text);
            }
            expect(x).toBeCloseTo(line.width, 6);
          }
          // nothing is cut: each shown text is one of the segments, whole, in order
          const texts = segs.map((s) => s.text);
          expect(shown.every((t) => texts.includes(t))).toBe(true);
          expect(shown).toEqual(texts.filter((t) => shown.includes(t)));
          expect(shown[0]).toBe(texts[0]);
          // the screen holds every segment; only a crowded English line on the smallest
          // screen may leave out "Working"
          if (locale === 'en' && K < 1.6) {
            expect(L.dropped).toBeLessThanOrEqual(1);
            expect(shown).toEqual(texts.slice(0, texts.length - L.dropped));
          } else {
            expect(L.dropped).toBe(0);
            expect(shown).toEqual(texts);
          }
        });
      }
    }
  }

  it('on a tiny screen it leaves out working before it would cut a number', () => {
    const S = spaceStrings('en');
    const segs = infoSegments(info({ waiting: 12, error: 3, working: 15 }), S);
    const L = layoutInfoCounts(segs, { w: 70, h: 9 }, 8, 8, measure);
    const shown = L.lines.flatMap((l) => l.items.map((i) => i.text)).filter((t) => t !== ' · ');
    expect(L.dropped).toBeGreaterThan(0);
    expect(shown[0]).toBe('Waiting 12');
    expect(shown).not.toContain('Working 15');
    for (const l of L.lines) expect(l.width).toBeLessThanOrEqual(70);
  });

  it('prefers one line with smaller type over two lines', () => {
    const S = spaceStrings('zh-CN');
    const segs = infoSegments(info({ waiting: 1, working: 3 }), S);
    const sc = screen(2.37);
    const L = layoutInfoCounts(segs, sc, sc.pxMax, sc.pxMin, measure);
    expect(L.lines.length).toBe(1);
    expect(L.px).toBe(Math.round(sc.pxMax));
  });

  it('wraps onto two lines rather than shrinking one line to the minimum on a big screen', () => {
    const S = spaceStrings('zh-CN');
    const segs = infoSegments(info({ waiting: 12, error: 13, maybe: 14, working: 15 }), S);
    const sc = screen(2.37);
    const L = layoutInfoCounts(segs, sc, sc.pxMax, sc.pxMin, measure);
    expect(L.lines.length).toBe(2);
    expect(L.px).toBeGreaterThanOrEqual(Math.round(sc.pxMax) - 1);
  });
});

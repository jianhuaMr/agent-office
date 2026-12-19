/**
 * (v0.3.0) The office keeps no running totals (docs/OFFICE.md, plan 一: "墙上大屏去掉今日交付 N 这种累计
 *数字"): no "今日交付 N", no "today: N", no results wall — on the office canvas, the widget and the
 * board. What they show is what is true right now ("等你 1 · 工作中 3", "刚完成：…"), never a count
 * of the day. This scans the text builders of those surfaces and their words.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// renderer modules, loaded at run time (this project type-checks the main side only)
const RENDERER = '../../../src/renderer/src';
type Locale = 'zh-CN' | 'en';
async function load<T>(path: string): Promise<T> {
  return (await import(/* @vite-ignore */ `${RENDERER}/${path}`)) as T;
}

const ROOT = join(__dirname, '../../..');
/** the surfaces that draw the office and its summaries */
const SURFACES = ['src/renderer/src/engine', 'src/renderer/src/ui/widget', 'src/renderer/src/ui/board'];

function sources(dir: string): string[] {
  return readdirSync(join(ROOT, dir)).flatMap((n) => {
    const rel = `${dir}/${n}`;
    if (statSync(join(ROOT, rel)).isDirectory()) return sources(rel);
    return /\.(ts|tsx)$/.test(n) ? [rel] : [];
  });
}

/** the code without its comments (a comment may say what the office does NOT show) */
function code(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

/** a day word next to a number or a placeholder, in one string */
const DAY_TOTAL = /(今日|今天|\btoday\b)[^'"`\n]{0,12}(\d|\{\w+\}|\$\{)|(\d|\{\w+\}|\$\{)[^'"`\n]{0,6}(今日|今天|\btoday\b)/i;
/** reading the day's running stats */
const DAY_STATS = /\btoday\s*\.\s*(deliveries|toolCalls|edits|commands|sessions|usage)\b/;

describe('no running totals on the office, the widget or the board', () => {
  const files = SURFACES.flatMap(sources);

  it('finds the surfaces it scans', () => {
    expect(files.length).toBeGreaterThan(20);
    expect(files).toContain('src/renderer/src/engine/render/spaceText.ts');
    expect(files).toContain('src/renderer/src/ui/widget/model.ts');
    expect(files).toContain('src/renderer/src/ui/board/strip.ts');
  });

  it.each(SURFACES.flatMap(sources))('%s: no day total in its strings, no reading of the day stats', (file) => {
    const src = code(readFileSync(join(ROOT, file), 'utf8'));
    const strings = src.match(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g) ?? [];
    for (const s of strings) expect(s, file).not.toMatch(DAY_TOTAL);
    expect(src, file).not.toMatch(DAY_STATS);
  });

  it('the words of the widget, the board and the office space carry no day total', async () => {
    const { zhCN } = await load<{ zhCN: Record<string, string> }>('i18n/zh-CN');
    const { en } = await load<{ en: Record<string, string> }>('i18n/en');
    const { spaceStrings } = await load<{ spaceStrings(l: Locale): Record<string, unknown> }>('engine/render/spaceText');
    const { engineStrings } = await load<{ engineStrings(l: Locale): Record<string, unknown> }>('engine/text');
    for (const dict of [zhCN, en]) {
      for (const [k, v] of Object.entries(dict)) {
        if (!/^(wdg|widget|board|office)\./.test(k)) continue;
        expect(`${k}: ${v}`).not.toMatch(DAY_TOTAL);
      }
    }
    for (const loc of ['zh-CN', 'en'] as const) {
      const S = spaceStrings(loc);
      for (const v of Object.values(S)) {
        const text = typeof v === 'function' ? (v as (a: number, b: number) => string)(3, 2) : String(v);
        expect(text).not.toMatch(/今日|今天|\btoday\b/i);
      }
      for (const v of Object.values(engineStrings(loc))) {
        if (typeof v === 'string') expect(v).not.toMatch(DAY_TOTAL);
      }
    }
  });

  it('the pattern catches what it is for', () => {
    for (const bad of ["'今日交付 ${n}'", "'今天还没有交付 3'", "'Delivered today: {n}'", "`${n} today`"]) expect(bad).toMatch(DAY_TOTAL);
    for (const ok of ["'今天没来'", "'刚完成：'", "'等你 {n}'"]) expect(ok).not.toMatch(DAY_TOTAL);
    expect('stats.today.deliveries').toMatch(DAY_STATS);
  });
});

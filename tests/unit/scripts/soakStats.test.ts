import { describe, expect, it } from 'vitest';
import { growth, privateKB, slope, steadyFrom } from '../../../scripts/lib/soak-stats.mjs';

/* (v0.3.0) scripts/soak.mjs: which memory a process is judged by, and over which samples */

const STATUS = ['Name:\telectron', 'VmRSS:\t  210000 kB', 'RssAnon:\t   91234 kB', 'RssFile:\t  101000 kB', 'RssShmem:\t   18000 kB', ''].join('\n');

describe('privateKB', () => {
  it('linux: RssAnon from /proc/<pid>/status; null when the process is gone', () => {
    expect(privateKB('linux', {}, STATUS)).toBe(91234);
    expect(privateKB('linux', {}, null)).toBeNull();
    expect(privateKB('linux', {}, 'Name:\tx\n')).toBeNull();
  });
  it('windows: privateBytes; macOS: none (the working set is used)', () => {
    expect(privateKB('win32', { privateBytes: 5000 }, null)).toBe(5000);
    expect(privateKB('win32', {}, null)).toBeNull();
    expect(privateKB('darwin', { privateBytes: 5000 }, STATUS)).toBeNull();
  });
});

describe('growth', () => {
  /** one sample every 10 s for `min` minutes */
  const run = (min: number, priv: (h: number) => number | null, ws: (h: number) => number = () => 700) =>
    Array.from({ length: (min * 60) / 10 + 1 }, (_, i) => {
      const t = i * 10;
      return { t, rssMB: ws(t / 3600), privMB: priv(t / 3600) };
    });

  it('slope is least squares', () => {
    expect(slope([[0, 1], [1, 3], [2, 5]])).toBe(2);
    expect(slope([[0, 1]])).toBe(0);
  });

  it('the window is the later half of the run, never before the warm-up', () => {
    expect(steadyFrom(3600, 300)).toBe(1800);
    expect(steadyFrom(400, 300)).toBe(300);
  });

  it('a heap that fills up and then levels off passes; measured over the whole run after 5 min it would not', () => {
    // 200 MB rising towards 260 MB with a 15 minute time constant, for an hour
    const samples = run(60, (h) => 260 - 60 * Math.exp(-(h * 60) / 15));
    const g = growth(samples, 300);
    expect(g.basis).toBe('private');
    expect(g.fromS).toBe(1800);
    expect(g.slopeMBh).toBeLessThan(15);
    const whole = slope(samples.filter((s) => s.t >= 300).map((s) => [s.t, s.privMB as number])) * 3600;
    expect(whole).toBeGreaterThan(30);
  });

  it('a steady leak is still caught: 40 MB/h over 90 minutes', () => {
    const g = growth(run(90, (h) => 220 + 40 * h), 300);
    expect(g.slopeMBh).toBeCloseTo(40, 0);
  });

  it('a leak behind a plateau is caught too', () => {
    const g = growth(run(120, (h) => 260 - 40 * Math.exp(-(h * 60) / 15) + 35 * h), 300);
    expect(g.slopeMBh).toBeGreaterThan(30);
  });

  it('without private memory (macOS) the working set is judged', () => {
    const g = growth(run(60, () => null, (h) => 700 + 50 * h), 300);
    expect(g.basis).toBe('working set');
    expect(g.slopeMBh).toBeCloseTo(50, 0);
    expect(g.wsSlopeMBh).toBeCloseTo(50, 0);
  });
});

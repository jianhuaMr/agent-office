import { describe, expect, it, vi } from 'vitest';
import { AWAY_MIN_MS, AwayWatcher, stepAway } from '../../../src/main/shell/away';

const T0 = 1_800_000_000_000;

describe('away detection', () => {
  it('nothing happens while the user is active or idle for less than 5 minutes', () => {
    expect(stepAway({}, 0, T0)).toEqual({ state: {} });
    expect(stepAway({}, 299, T0)).toEqual({ state: {} });
  });

  it('idle >= 5 min starts an away stretch; coming back reports how long and since when', () => {
    let r = stepAway({}, 300, T0);
    expect(r.state).toEqual({ awaySince: T0 - 300_000 });
    expect(r.returned).toBeUndefined();
    // still away 25 minutes later: same start
    r = stepAway(r.state, 1800, T0 + 1_500_000);
    expect(r.state).toEqual({ awaySince: T0 - 300_000 });
    // input 3 s ago: back after 32 min
    r = stepAway(r.state, 3, T0 + 1_620_000);
    expect(r.state).toEqual({});
    expect(r.returned).toEqual({ since: T0 - 300_000, awayMs: 1_620_000 - 3_000 + 300_000 });
    // only once
    expect(stepAway(r.state, 1, T0 + 1_635_000).returned).toBeUndefined();
  });

  it('a short idle that never reached 5 minutes is not an absence', () => {
    let r = stepAway({}, 240, T0);
    r = stepAway(r.state, 2, T0 + 15_000);
    expect(r.returned).toBeUndefined();
  });

  it('ignores garbage idle values', () => {
    expect(stepAway({}, Number.NaN, T0)).toEqual({ state: {} });
    expect(stepAway({}, -5, T0)).toEqual({ state: {} });
  });

  it('the watcher polls on a timer and reports returns', () => {
    vi.useFakeTimers();
    try {
      let idle = 0;
      let now = T0;
      const seen: { awayMs: number; since: number }[] = [];
      const w = new AwayWatcher({ idleSeconds: () => idle, now: () => now, onReturned: (r) => seen.push(r), pollMs: 15_000 });
      w.start();
      idle = AWAY_MIN_MS / 1000 + 60;
      now += 15_000;
      vi.advanceTimersByTime(15_000);
      idle = 1;
      now += 15_000;
      vi.advanceTimersByTime(15_000);
      expect(seen).toHaveLength(1);
      expect(seen[0]?.awayMs).toBe(AWAY_MIN_MS + 60_000 + 15_000 - 1000);
      w.dispose();
      vi.advanceTimersByTime(60_000);
      expect(seen).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

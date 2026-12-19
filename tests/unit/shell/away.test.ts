import { describe, expect, it, vi } from 'vitest';
import { AWAY_MIN_MS, AwayWatcher, markSuspended, stepAway } from '../../../src/main/shell/away';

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

describe('away detection across a system sleep', () => {
  it('a sleep that starts before 5 min of idle counts from the sleep (or the last input)', () => {
    // 1 minute idle, then the lid closes
    let s = markSuspended({}, 60, T0);
    expect(s).toEqual({ awaySince: T0 - 60_000 });
    // woken 40 minutes later; the idle counter is small after waking, the user typed 2 s ago
    const r = stepAway(s, 2, T0 + 40 * 60_000);
    expect(r.state).toEqual({});
    expect(r.returned).toEqual({ since: T0 - 60_000, awayMs: 40 * 60_000 + 60_000 - 2_000 });
    // an earlier start is kept
    s = markSuspended({ awaySince: T0 - 600_000 }, 60, T0);
    expect(s).toEqual({ awaySince: T0 - 600_000 });
  });

  it('a short sleep (under 5 minutes in all) is not an absence', () => {
    const s = markSuspended({}, 10, T0);
    const r = stepAway(s, 1, T0 + 2 * 60_000);
    expect(r.state).toEqual({});
    expect(r.returned).toBeUndefined();
  });

  it('if the idle counter still counts the sleep after waking, the stretch goes on until input', () => {
    const s = markSuspended({}, 0, T0);
    let r = stepAway(s, 20 * 60, T0 + 20 * 60_000);
    expect(r.returned).toBeUndefined();
    expect(r.state.awaySince).toBe(T0);
    r = stepAway(r.state, 1, T0 + 21 * 60_000);
    expect(r.returned?.since).toBe(T0);
  });

  it('the watcher marks the sleep and checks right after waking', () => {
    let now = T0;
    let idle = 30;
    const onReturned = vi.fn();
    const w = new AwayWatcher({ idleSeconds: () => idle, onReturned, now: () => now });
    w.suspend();
    now += 30 * 60_000;
    idle = 1;
    w.resume();
    expect(onReturned).toHaveBeenCalledWith({ since: T0 - 30_000, awayMs: 30 * 60_000 + 30_000 - 1_000 });
    w.dispose();
  });

  it('a garbage idle value at suspend counts as active (the sleep itself starts the stretch)', () => {
    expect(markSuspended({}, Number.NaN, T0)).toEqual({ awaySince: T0 });
  });
});

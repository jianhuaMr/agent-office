/**
 * (v0.3.0) Renderer crash recovery policy (src/main/shell/recovery.ts): reload with backoff,
 * bounded within a minute, then the static fallback page.
 */
import { describe, expect, it } from 'vitest';
import {
  HEARTBEAT_CHECK_MS,
  HEARTBEAT_LIMIT_MS,
  heartbeatTimingFromEnv,
  heartbeatVerdict,
  isReopenUrl,
  loadFailureNeedsRecovery,
  RECOVERY_DELAYS_MS,
  RECOVERY_WINDOW_MS,
  recentFailures,
  recoveryDelaysFromEnv,
  recoveryPlan
} from '../../../src/main/shell/recovery';

describe('recoveryPlan', () => {
  it('reloads after 1 s, 5 s, 15 s, then shows the fallback', () => {
    expect(RECOVERY_DELAYS_MS).toEqual([1_000, 5_000, 15_000]);
    const t = 1_000_000;
    expect(recoveryPlan([], t)).toEqual({ action: 'reload', delayMs: 1_000, attempt: 1 });
    expect(recoveryPlan([t - 3_000], t)).toEqual({ action: 'reload', delayMs: 5_000, attempt: 2 });
    expect(recoveryPlan([t - 20_000, t - 10_000], t)).toEqual({ action: 'reload', delayMs: 15_000, attempt: 3 });
    expect(recoveryPlan([t - 30_000, t - 20_000, t - 1_000], t)).toEqual({ action: 'fallback' });
  });

  it('failures older than the window no longer count', () => {
    const t = 1_000_000;
    const old = [t - RECOVERY_WINDOW_MS - 1, t - RECOVERY_WINDOW_MS, t - 90_000];
    expect(recoveryPlan(old, t)).toEqual({ action: 'reload', delayMs: 1_000, attempt: 1 });
    expect(recoveryPlan([...old, t - 59_999], t)).toEqual({ action: 'reload', delayMs: 5_000, attempt: 2 });
  });

  it('a page that crashes at once on every load ends on the fallback within the bound', () => {
    let now = 0;
    let failures: number[] = [];
    let reloads = 0;
    for (;;) {
      const plan = recoveryPlan(failures, now);
      failures = [...recentFailures(failures, now), now];
      if (plan.action === 'fallback') break;
      reloads++;
      now += plan.delayMs + 50; // crashes 50 ms after each reload
      expect(reloads).toBeLessThan(10);
    }
    expect(reloads).toBe(3);
    expect(now).toBeLessThan(RECOVERY_WINDOW_MS);
  });

  it('custom delays and an empty list', () => {
    expect(recoveryPlan([], 0, [10])).toEqual({ action: 'reload', delayMs: 10, attempt: 1 });
    expect(recoveryPlan([0], 5, [10])).toEqual({ action: 'fallback' });
    expect(recoveryPlan([], 0, [])).toEqual({ action: 'fallback' });
  });

  it('clock going backwards: future failure times are ignored', () => {
    expect(recentFailures([5_000, 100], 1_000)).toEqual([100]);
  });
});

describe('loadFailureNeedsRecovery', () => {
  it('only the main frame, not an aborted load, not the fallback page itself', () => {
    expect(loadFailureNeedsRecovery({ errorCode: -6, isMainFrame: true, onFallback: false })).toBe(true);
    expect(loadFailureNeedsRecovery({ errorCode: -3, isMainFrame: true, onFallback: false })).toBe(false);
    expect(loadFailureNeedsRecovery({ errorCode: -6, isMainFrame: false, onFallback: false })).toBe(false);
    expect(loadFailureNeedsRecovery({ errorCode: -6, isMainFrame: true, onFallback: true })).toBe(false);
    expect(loadFailureNeedsRecovery({ errorCode: 0, isMainFrame: true, onFallback: false })).toBe(false);
  });
});

describe('isReopenUrl', () => {
  it("the fallback page's link, from the build or the dev server", () => {
    expect(isReopenUrl('file:///opt/app/out/renderer/fallback.html?reopen=1')).toBe(true);
    expect(isReopenUrl('file:///C:/app/out/renderer/fallback.html?kind=main&reopen=1')).toBe(true);
    expect(isReopenUrl('http://localhost:5173/fallback.html?reopen=1')).toBe(true);
    expect(isReopenUrl('file:///opt/app/out/renderer/fallback.html?kind=main')).toBe(false);
    expect(isReopenUrl('file:///opt/app/out/renderer/index.html?reopen=1')).toBe(false);
    expect(isReopenUrl('https://example.com/fallback.html?reopen=1')).toBe(false);
    expect(isReopenUrl('not a url')).toBe(false);
  });
});

describe('recoveryDelaysFromEnv', () => {
  it('only in E2E mode, only a valid list', () => {
    expect(recoveryDelaysFromEnv({ AGENT_OFFICE_E2E_RECOVERY_DELAYS_MS: '1,2' })).toBe(RECOVERY_DELAYS_MS);
    expect(recoveryDelaysFromEnv({ AGENT_OFFICE_E2E: '1', AGENT_OFFICE_E2E_RECOVERY_DELAYS_MS: '100, 200,300' })).toEqual([100, 200, 300]);
    expect(recoveryDelaysFromEnv({ AGENT_OFFICE_E2E: '1', AGENT_OFFICE_E2E_RECOVERY_DELAYS_MS: '1,x' })).toBe(RECOVERY_DELAYS_MS);
    expect(recoveryDelaysFromEnv({ AGENT_OFFICE_E2E: '1' })).toBe(RECOVERY_DELAYS_MS);
  });
});

describe('heartbeat (a page stuck in a loop on a window nobody clicks)', () => {
  const t0 = 1_000_000;
  const look = (o: Partial<Parameters<typeof heartbeatVerdict>[0]>): ReturnType<typeof heartbeatVerdict> =>
    heartbeatVerdict({ now: t0, lastBeatAt: t0 - 1_000, lastCheckAt: t0 - HEARTBEAT_CHECK_MS, watching: true, ...o });

  it('a shown page that stops beating for the limit is hung; before that it is fine', () => {
    expect(look({})).toBe('ok');
    expect(look({ lastBeatAt: t0 - HEARTBEAT_LIMIT_MS })).toBe('ok');
    expect(look({ lastBeatAt: t0 - HEARTBEAT_LIMIT_MS - 1 })).toBe('hung');
    // a few missed beats are not enough: the page beats every few seconds, the limit is several beats
    expect(HEARTBEAT_LIMIT_MS).toBeGreaterThanOrEqual(4 * 5_000);
  });

  it('not armed (loading, the fallback page, gone): never hung', () => {
    expect(look({ lastBeatAt: null })).toBe('ok');
  });

  it('hidden, throttled or with DevTools open: not judged, the time starts again', () => {
    expect(look({ watching: false, lastBeatAt: t0 - 10 * HEARTBEAT_LIMIT_MS })).toBe('rearm');
  });

  it('after a sleep (the previous look long ago) the page gets the whole limit again', () => {
    expect(look({ lastBeatAt: t0 - 3_600_000, lastCheckAt: t0 - 3_600_000 })).toBe('rearm');
  });

  it('E2E timing only with AGENT_OFFICE_E2E=1 and a sane value', () => {
    expect(heartbeatTimingFromEnv({ AGENT_OFFICE_E2E_HEARTBEAT_MS: '300' })).toBeNull();
    expect(heartbeatTimingFromEnv({ AGENT_OFFICE_E2E: '1', AGENT_OFFICE_E2E_HEARTBEAT_MS: '300' })).toEqual({ beatMs: 300, checkMs: 300, limitMs: 1200 });
    expect(heartbeatTimingFromEnv({ AGENT_OFFICE_E2E: '1', AGENT_OFFICE_E2E_HEARTBEAT_MS: 'x' })).toBeNull();
    expect(heartbeatTimingFromEnv({ AGENT_OFFICE_E2E: '1' })).toBeNull();
  });
});

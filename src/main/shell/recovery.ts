/**
 * (v0.3.0) What to do when a window's page dies (pure, unit-tested in
 * tests/unit/shell/recovery.test.ts; rendererGuard.ts runs it).
 *
 * A page that crashed (`render-process-gone`), stayed hung (`unresponsive` for longer than
 * UNRESPONSIVE_GRACE_MS) or failed to load is loaded again after a growing pause (1 s, 5 s, 15 s).
 * When it fails again after the last of those within RECOVERY_WINDOW_MS, it is not loaded again
 * by itself: the window shows a static page that says so in plain words, with a "重新打开" link.
 * A window never stays white or empty, and a page that crashes at once on every load cannot make
 * the app spin.
 */

/** failures within this time count together */
export const RECOVERY_WINDOW_MS = 60_000;
/** pause before the 1st, 2nd, 3rd reload within the window; one more failure shows the fallback */
export const RECOVERY_DELAYS_MS: readonly number[] = [1_000, 5_000, 15_000];
/** a page reported unresponsive this long is crashed on purpose (then recovered as a crash) */
export const UNRESPONSIVE_GRACE_MS = 10_000;

export type RecoveryPlan = { action: 'reload'; delayMs: number; attempt: number } | { action: 'fallback' };

/** the failure times still inside the window (`now` included in the window) */
export function recentFailures(times: readonly number[], now: number, windowMs: number = RECOVERY_WINDOW_MS): number[] {
  return times.filter((t) => t <= now && now - t < windowMs);
}

/**
 * A failure happened at `now`; `earlier` = the times of the failures before it. Reload after the
 * next pause, or show the fallback once every pause has been used within the window.
 */
export function recoveryPlan(
  earlier: readonly number[],
  now: number,
  delays: readonly number[] = RECOVERY_DELAYS_MS,
  windowMs: number = RECOVERY_WINDOW_MS
): RecoveryPlan {
  const n = recentFailures(earlier, now, windowMs).length;
  const delayMs = delays[n];
  return delayMs === undefined ? { action: 'fallback' } : { action: 'reload', delayMs, attempt: n + 1 };
}

/**
 * `did-fail-load` worth recovering from: the window's own page (main frame), not an abort (-3:
 * another load replaced this one, e.g. our own reload) and not the fallback page itself (it is
 * never retried: a broken install would otherwise loop).
 */
export function loadFailureNeedsRecovery(input: { errorCode: number; isMainFrame: boolean; onFallback: boolean }): boolean {
  return input.isMainFrame && input.errorCode !== -3 && input.errorCode !== 0 && !input.onFallback;
}

/** the fallback page's "重新打开" link (fallback.html?reopen=1), from the dev server or the build */
export function isReopenUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return (u.protocol === 'file:' || u.protocol === 'http:') && /\/fallback\.html$/.test(u.pathname) && u.searchParams.get('reopen') === '1';
  } catch {
    return false;
  }
}

/** E2E only: `AGENT_OFFICE_E2E_RECOVERY_DELAYS_MS=100,100,100` shortens the pauses (else the defaults) */
export function recoveryDelaysFromEnv(env: NodeJS.ProcessEnv): readonly number[] {
  if (env.AGENT_OFFICE_E2E !== '1' || !env.AGENT_OFFICE_E2E_RECOVERY_DELAYS_MS) return RECOVERY_DELAYS_MS;
  const list = env.AGENT_OFFICE_E2E_RECOVERY_DELAYS_MS.split(',').map((s) => Number(s.trim()));
  return list.length > 0 && list.every((n) => Number.isFinite(n) && n >= 0 && n <= 60_000) ? list : RECOVERY_DELAYS_MS;
}

/* ------------------------------------ heartbeat ------------------------------------ */

/**
 * (v0.3.0) A page stuck in a loop is only reported 'unresponsive' by Electron once input is sent to
 * it, and nobody clicks the widget or the board. Their pages send a heartbeat every
 * RENDERER_HEARTBEAT_MS (shared/ipc.ts); a page that sent none for this long while it is watched
 * is crashed on purpose and recovered as from a crash.
 */
export const HEARTBEAT_LIMIT_MS = 30_000;
/** how often the main process looks */
export const HEARTBEAT_CHECK_MS = 5_000;

export type HeartbeatVerdict = 'ok' | 'rearm' | 'hung';

/**
 * One look at a page's heartbeat at `now`.
 * - `lastBeatAt` null: not armed (the page is loading, or is the fallback page) → 'ok'.
 * - not `watching` (the window is hidden or minimized, throttled — its timers may be held back —
 *   or its DevTools are open) → 'rearm': the time starts again from now, so a page shown again
 *   has the whole limit to beat.
 * - the previous look was long ago (the system slept, the main process was busy): the page's
 *   timers were held up as well → 'rearm'.
 * - otherwise 'hung' once no beat came for `limitMs`.
 */
export function heartbeatVerdict(i: { now: number; lastBeatAt: number | null; lastCheckAt: number; watching: boolean; checkMs?: number; limitMs?: number }): HeartbeatVerdict {
  const checkMs = i.checkMs ?? HEARTBEAT_CHECK_MS;
  const limitMs = i.limitMs ?? HEARTBEAT_LIMIT_MS;
  if (i.lastBeatAt === null) return 'ok';
  if (!i.watching) return 'rearm';
  if (i.now - i.lastCheckAt > 2 * checkMs) return 'rearm';
  return i.now - i.lastBeatAt > limitMs ? 'hung' : 'ok';
}

/**
 * E2E only: `AGENT_OFFICE_E2E_HEARTBEAT_MS=500` makes the pages beat every 500 ms (passed to them
 * as `?hb=500`) and the main process look every 500 ms and give up after 4 beats (else the defaults).
 */
export function heartbeatTimingFromEnv(env: NodeJS.ProcessEnv): { beatMs: number; checkMs: number; limitMs: number } | null {
  if (env.AGENT_OFFICE_E2E !== '1' || !env.AGENT_OFFICE_E2E_HEARTBEAT_MS) return null;
  const ms = Number(env.AGENT_OFFICE_E2E_HEARTBEAT_MS);
  if (!Number.isFinite(ms) || ms < 50 || ms > 60_000) return null;
  return { beatMs: ms, checkMs: ms, limitMs: 4 * ms };
}

/**
 * What `before-quit` does (pure, unit-tested in tests/unit/main/quitPolicy.test.ts).
 *
 * - 'dispose': the first quit request. Hold the quit (preventDefault), dispose everything in
 *   reverse boot order (up to 5 s), then quit again.
 * - 'hold': disposal is running; keep holding.
 * - 'proceed': disposal finished; let the quit go on.
 * - 'fast': the system is shutting down or logging out (macOS powerMonitor 'shutdown'). Never
 *   hold the quit: macOS asks every app to terminate, and an app that cancels and quits later
 *   makes it report that the app interrupted the log out. Flush what must survive
 *   synchronously and let the quit go on.
 */
export type QuitState = 'running' | 'disposing' | 'done';

export function beforeQuitPlan(state: QuitState, systemShutdown: boolean): 'dispose' | 'hold' | 'proceed' | 'fast' {
  if (state === 'done') return 'proceed';
  if (systemShutdown) return 'fast';
  return state === 'disposing' ? 'hold' : 'dispose';
}

/** powerMonitor 'shutdown' is wired on macOS only (on Linux the quit path stays as it was). */
export function handlesSystemShutdown(platform: NodeJS.Platform): boolean {
  return platform === 'darwin';
}

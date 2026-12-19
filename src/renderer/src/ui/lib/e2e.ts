/**
 * E2E observability: the main process loads its pages with `?e2e=1` when it runs with
 * AGENT_OFFICE_E2E=1 (shell/windows.ts). Only then are engine instances exposed on `window`
 * (`__aoEngine` main office, `__aoWidgetEngine` widget, `__aoBoardEngine` board) so Playwright can read their
 * `debugState()`. Never set in normal runs.
 */
export const IS_E2E = typeof location !== 'undefined' && new URLSearchParams(location.search).get('e2e') === '1';

/** Expose `value` as `window[name]` in E2E runs; returns the cleanup. */
export function exposeForE2E(name: '__aoEngine' | '__aoWidgetEngine' | '__aoBoardEngine', value: unknown): () => void {
  if (!IS_E2E) return () => undefined;
  const g = window as unknown as Record<string, unknown>;
  g[name] = value;
  return () => {
    if (g[name] === value) delete g[name];
  };
}

/**
 * E2E test hooks (only active with AGENT_OFFICE_E2E=1).
 *
 * Playwright attaches to the app after it has started, so early stdout lines can be
 * missed. In E2E mode every main-process console line is mirrored into a bounded buffer
 * on `globalThis.__agentOfficeLogs`, which tests read with
 *   electronApp.evaluate(() => globalThis.__agentOfficeLogs)
 * (see tests/e2e/helpers.ts `mainLogs` / `waitForLog`).
 */
import { format } from 'node:util';

export const E2E_LOG_KEY = '__agentOfficeLogs';
const MAX_LINES = 2000;

export function installE2EHooks(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  if (Array.isArray(g[E2E_LOG_KEY])) return;
  const lines: string[] = [];
  g[E2E_LOG_KEY] = lines;
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      lines.push(`[${level}] ${format(...args)}`);
      if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
      original(...args);
    };
  }
}

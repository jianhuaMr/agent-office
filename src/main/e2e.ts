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

/**
 * `AGENT_OFFICE_E2E_CLOCK_OFFSET_MS=<ms>` shifts the data core's clock (reproducible screenshots
 * at a fixed time of day: the test shifts the renderer's Date by the same offset).
 */
export function e2eClock(env: NodeJS.ProcessEnv = process.env): (() => number) | undefined {
  const offset = Number(env.AGENT_OFFICE_E2E_CLOCK_OFFSET_MS);
  return env.AGENT_OFFICE_E2E === '1' && Number.isFinite(offset) && offset !== 0 ? () => Date.now() + offset : undefined;
}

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

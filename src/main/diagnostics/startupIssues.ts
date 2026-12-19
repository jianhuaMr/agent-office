/**
 * (v0.3.0) Startup steps that failed but did not stop the app. The office starts in parts
 * (settings, staff directory, transcript watcher, hook server, tray, board, …): a part that fails
 * is recorded here, logged (`startup.failed <step> <error type>`) and the rest starts anyway. The
 * self-check card shows one plain-language line per recorded step (`SelfCheck.startup`). A part
 * that recovers later in the run (the staff directory read again in the background, the hook
 * server started by a later sync) clears its line (`clearStartupIssue`): the card never keeps
 * saying something that has stopped being true.
 *
 * Only the step and the error's code or type are kept (`EACCES`, `TypeError`, `corrupt`): never a
 * message (fs messages carry full paths). No Electron imports.
 */
import type { StartupIssue, StartupStep } from '@shared/selfCheck';
import { logEvent } from './log';

const issues = new Map<StartupStep, StartupIssue>();

/** `EACCES` / `TypeError` / a given short token; 'error' when there is nothing usable */
export function issueCode(err: unknown): string {
  if (typeof err === 'string') return /^[A-Za-z][\w-]{0,31}$/.test(err) ? err : 'error';
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,31}$/.test(code)) return code;
  if (err instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(err.name)) return err.name;
  return 'error';
}

/** A startup step failed (the first failure of each step is kept). */
export function recordStartupIssue(step: StartupStep, err: unknown): void {
  const error = issueCode(err);
  logEvent('error', 'startup.failed', `${step} ${error}`);
  console.warn(`[startup] ${step} failed (${error}); the rest of the app starts anyway`);
  if (!issues.has(step)) issues.set(step, { step, error });
}

/** A step that failed at startup works now (logged once as `startup.recovered <step>`). */
export function clearStartupIssue(step: StartupStep): void {
  if (!issues.delete(step)) return;
  logEvent('info', 'startup.recovered', step);
  console.log(`[startup] ${step} works again`);
}

export function startupIssues(): StartupIssue[] {
  return [...issues.values()];
}

/** (tests) */
export function clearStartupIssuesForTests(): void {
  issues.clear();
}

/**
 * Run one startup step. When it throws (or rejects), the failure is recorded and `fallback`
 * (if given) supplies what the rest of the app needs instead; without one, undefined.
 */
export async function softStep<T>(step: StartupStep, fn: () => T | Promise<T>, fallback: () => T | Promise<T>): Promise<T>;
export async function softStep<T>(step: StartupStep, fn: () => T | Promise<T>): Promise<T | undefined>;
export async function softStep<T>(step: StartupStep, fn: () => T | Promise<T>, fallback?: () => T | Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (err) {
    recordStartupIssue(step, err);
    return fallback ? await fallback() : undefined;
  }
}

/** The synchronous form of softStep (shell construction runs synchronously). */
export function softStepSync<T>(step: StartupStep, fn: () => T): T | undefined {
  try {
    return fn();
  } catch (err) {
    recordStartupIssue(step, err);
    return undefined;
  }
}

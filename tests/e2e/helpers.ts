/**
 * Launch the BUILT app (out/) with Playwright's Electron driver in an isolated sandbox:
 * temp userData + temp CLAUDE_CONFIG_DIR, E2E mode, --no-sandbox (containers run as root).
 *
 *   const app = await launchApp();
 *   const page = await app.mainWindow();
 *   ...
 *   await app.close();
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import type { OfficeAPI } from '../../src/shared/ipc';

export const PROJECT_ROOT = resolve(import.meta.dirname, '../..');
export const SCREENSHOT_DIR = join(PROJECT_ROOT, 'artifacts', 'screenshots');

export interface LaunchedApp {
  electronApp: ElectronApplication;
  /** temp root containing `userData/` and `claude/` */
  tmpDir: string;
  userDataDir: string;
  /** CLAUDE_CONFIG_DIR given to the app (create `projects/...` jsonl files here) */
  claudeConfigDir: string;
  /** main-process stdout+stderr lines captured after launch (early lines may be missing: use `mainLogs`) */
  logs: string[];
  mainWindow(): Promise<Page>;
  close(): Promise<void>;
}

export interface LaunchOptions {
  env?: Record<string, string>;
  /** keep the temp dir after close (debugging) */
  keepTmp?: boolean;
}

/** Access `window.office` inside `page.evaluate` callbacks (node-side typing). */
export type OfficeWindow = { office: OfficeAPI };

export async function launchApp(opts: LaunchOptions = {}): Promise<LaunchedApp> {
  const tmpDir = mkdtempSync(join(tmpdir(), 'agent-office-e2e-'));
  const userDataDir = join(tmpDir, 'userData');
  const claudeConfigDir = join(tmpDir, 'claude');
  mkdirSync(join(claudeConfigDir, 'projects'), { recursive: true });

  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  // never pick up a dev server or node-mode leftovers; NODE_OPTIONS flags often aren't supported by Electron
  delete env.ELECTRON_RENDERER_URL;
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  Object.assign(env, {
    AGENT_OFFICE_E2E: '1',
    AGENT_OFFICE_USER_DATA: userDataDir,
    CLAUDE_CONFIG_DIR: claudeConfigDir,
    ...opts.env
  });

  const electronApp = await electron.launch({
    // the project root: Electron reads package.json "main" (out/main/index.js), name and version
    args: [PROJECT_ROOT, '--no-sandbox'],
    cwd: PROJECT_ROOT,
    env
  });

  const logs: string[] = [];
  const proc = electronApp.process();
  for (const stream of [proc.stdout, proc.stderr]) {
    stream?.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString().split('\n')) if (line.trim()) logs.push(line);
    });
  }

  return {
    electronApp,
    tmpDir,
    userDataDir,
    claudeConfigDir,
    logs,
    async mainWindow() {
      const page = await electronApp.firstWindow();
      await page.waitForLoadState('domcontentloaded');
      return page;
    },
    async close() {
      try {
        await electronApp.close();
      } finally {
        if (!opts.keepTmp) rmSync(tmpDir, { recursive: true, force: true });
      }
    }
  };
}

/**
 * All main-process console lines since startup (E2E mode mirrors them into
 * `globalThis.__agentOfficeLogs`, see src/main/e2e.ts). Falls back to the captured
 * stdout/stderr lines when the app is no longer running.
 */
export async function mainLogs(app: LaunchedApp): Promise<string[]> {
  try {
    return await app.electronApp.evaluate(
      () => ((globalThis as unknown as Record<string, unknown>).__agentOfficeLogs as string[] | undefined) ?? []
    );
  } catch {
    return [...app.logs];
  }
}

/** Wait until a main-process log line matches. */
export async function waitForLog(app: LaunchedApp, pattern: RegExp, timeoutMs = 10_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let lines: string[] = [];
  while (Date.now() < deadline) {
    lines = await mainLogs(app);
    const hit = lines.find((l) => pattern.test(l)) ?? app.logs.find((l) => pattern.test(l));
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`log line ${pattern} not seen within ${timeoutMs}ms. Logs:\n${lines.join('\n')}`);
}

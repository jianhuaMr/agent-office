/**
 * Launch the BUILT app (out/) with Playwright's Electron driver in an isolated sandbox:
 * temp userData + temp CLAUDE_CONFIG_DIR, E2E mode, --no-sandbox (containers run as root).
 *
 *   const app = await launchApp();
 *   const page = await app.mainWindow();
 *   ...
 *   await app.close();
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import type { OfficeAPI } from '../../src/shared/ipc';
import type { AgentSnapshot, Settings } from '../../src/shared/types';

export const PROJECT_ROOT = resolve(import.meta.dirname, '../..');
export const SCREENSHOT_DIR = join(PROJECT_ROOT, 'artifacts', 'screenshots');
export const FIXTURES = join(PROJECT_ROOT, 'fixtures', 'transcripts');

/**
 * Settings written to `<userData>/settings.json` before a fresh launch (merged with
 * `LaunchOptions.settings`): no onboarding overlay, no demo agents, Chinese UI.
 */
export const BASE_SETTINGS: Partial<Settings> = { onboardingDone: true, demoMode: 'off', locale: 'zh-CN' };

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
  /** keep the temp dir after close (debugging, or to relaunch with `tmpDir`) */
  keepTmp?: boolean;
  /** reuse the temp root of an earlier launch (same userData + config dir); nothing is seeded */
  tmpDir?: string;
  /** seed `<userData>/settings.json` with BASE_SETTINGS + these (fresh temp root only); null: no file */
  settings?: Partial<Settings> | null;
  /** extra command-line switches for Electron/Chromium */
  args?: string[];
}

/** Access `window.office` inside `page.evaluate` callbacks (node-side typing). */
export type OfficeWindow = { office: OfficeAPI };

export async function launchApp(opts: LaunchOptions = {}): Promise<LaunchedApp> {
  const tmpDir = opts.tmpDir ?? mkdtempSync(join(tmpdir(), 'agent-office-e2e-'));
  const userDataDir = join(tmpDir, 'userData');
  const claudeConfigDir = join(tmpDir, 'claude');
  mkdirSync(join(claudeConfigDir, 'projects'), { recursive: true });
  if (!opts.tmpDir && opts.settings !== null) {
    mkdirSync(userDataDir, { recursive: true });
    writeFileSync(join(userDataDir, 'settings.json'), JSON.stringify({ ...BASE_SETTINGS, ...opts.settings }, null, 2));
  }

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
    args: [PROJECT_ROOT, '--no-sandbox', ...(opts.args ?? [])],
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
      // the widget window can open first when it is enabled at startup: pick the main page by URL
      const isMain = (p: Page): boolean => !/widget\.html/.test(p.url());
      let page = electronApp.windows().find(isMain);
      while (!page) {
        const next = await electronApp.waitForEvent('window');
        await next.waitForLoadState('domcontentloaded').catch(() => {});
        page = electronApp.windows().find(isMain);
      }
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

/* ----------------------------------- WP5 helpers ----------------------------------- */

/** Current agents as the main process reports them (getInitialState). */
export async function agentsOf(page: Page): Promise<AgentSnapshot[]> {
  return page.evaluate(async () => (await (globalThis as unknown as OfficeWindow).office.getInitialState()).agents.full ?? []);
}

/** Wait until the React UI is mounted and has its initial state. */
export async function waitForUi(page: Page): Promise<void> {
  await page.locator('[data-testid="app"][data-ready="true"]').waitFor({ timeout: 20_000 });
}

/** Renderer console errors + uncaught page errors from now on. */
export function collectPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));
  return errors;
}

export interface AgentLogEntry {
  at: number;
  id: string;
  status: string;
  parentId?: string;
  kind: string;
  todos: number;
  turns: number;
  waitingCertain?: boolean;
  lastText?: string;
}

/**
 * Record every agent snapshot the renderer receives (initial state + `onAgents` pushes), so a
 * test can assert transitions that are over by the time it polls (e.g. working → done).
 */
export async function recordAgents(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const w = globalThis as unknown as OfficeWindow & { __agentLog?: AgentLogEntry[] };
    if (w.__agentLog) return;
    const log: AgentLogEntry[] = (w.__agentLog = []);
    const push = (list: AgentSnapshot[] | undefined): void => {
      for (const a of list ?? []) {
        log.push({
          at: Date.now(),
          id: a.id,
          status: a.status,
          kind: a.kind,
          todos: a.todos?.length ?? 0,
          turns: a.counters.turns,
          ...(a.parentId ? { parentId: a.parentId } : {}),
          ...(a.waiting ? { waitingCertain: !!a.waiting.certain } : {}),
          ...(a.lastText ? { lastText: a.lastText } : {})
        });
      }
    };
    w.office.onAgents((u) => {
      push(u.full);
      push(u.upserts);
    });
    push((await w.office.getInitialState()).agents.full);
  });
}

export async function agentLog(page: Page): Promise<AgentLogEntry[]> {
  return page.evaluate(() => (globalThis as unknown as { __agentLog?: AgentLogEntry[] }).__agentLog ?? []);
}

/** Distinct consecutive statuses an agent went through (from `recordAgents`). */
export function statusHistory(log: AgentLogEntry[], id: string): string[] {
  const out: string[] = [];
  for (const e of log) if (e.id === id && out[out.length - 1] !== e.status) out.push(e.status);
  return out;
}

/**
 * Replay a fixture transcript into the app's config dir with fresh timestamps
 * (scripts/replay.mjs). Resolves when the whole transcript has been written.
 */
export function replay(app: LaunchedApp, src: string, extraArgs: string[] = []): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(
      process.execPath,
      [join(PROJECT_ROOT, 'scripts', 'replay.mjs'), '--src', src, '--config', app.claudeConfigDir, '--quiet', ...extraArgs],
      { cwd: PROJECT_ROOT, stdio: ['ignore', 'ignore', 'pipe'] }
    );
    let stderr = '';
    child.stderr?.on('data', (c: Buffer) => (stderr += c.toString()));
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolvePromise() : reject(new Error(`replay exited with ${code}: ${stderr}`))));
  });
}

/** POST a JSON body to the hook server (plain node:http: never goes through a proxy). */
export function postJson(url: string, body: unknown): Promise<{ status: number; text: string }> {
  const data = Buffer.from(JSON.stringify(body));
  return new Promise((resolvePromise, reject) => {
    const req = request(url, { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': data.length } }, (res) => {
      let text = '';
      res.on('data', (c: Buffer) => (text += c.toString()));
      res.on('end', () => resolvePromise({ status: res.statusCode ?? 0, text }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

/** Screenshot into artifacts/screenshots/wp5/<name>. */
export async function shot(page: Page, name: string): Promise<string> {
  const dir = join(SCREENSHOT_DIR, 'wp5');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  await page.screenshot({ path });
  return path;
}

/** Resize the main window's content area (BrowserWindow.setContentSize) and wait for the page to follow. */
export async function setWindowSize(app: LaunchedApp, page: Page, width: number, height: number): Promise<void> {
  await app.electronApp.evaluate(
    ({ BrowserWindow }, size) => {
      const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().includes('index.html'));
      win?.setContentSize(size.width, size.height);
    },
    { width, height }
  );
  await page.waitForFunction(
    (size) => {
      const w = globalThis as unknown as { innerWidth: number; innerHeight: number };
      return w.innerWidth === size.width && w.innerHeight === size.height;
    },
    { width, height }
  );
}

/**
 * The roster (agent list) as a person reaches it at the window's current size: below 1100px
 * wide (e.g. on a small display) the side panel is an overlay drawer, closed until the top bar's
 * side-panel toggle opens it; on wider windows the panel is shown unless it was collapsed.
 */
export async function showRoster(page: Page): Promise<Locator> {
  const list = page.getByTestId('agent-list');
  if (!(await list.isVisible())) {
    const toggle = page.getByTestId('toggle-panel');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await toggle.click();
  }
  await expect(list).toBeVisible();
  return list;
}

/** Close the narrow layout's roster drawer (it and its scrim cover the office canvas); no-op otherwise. */
export async function closeRosterDrawer(page: Page): Promise<void> {
  const drawer = page.locator('.ao-panel.is-drawer');
  if ((await drawer.count()) === 0) return;
  await page.getByTestId('toggle-panel').click();
  await expect(drawer).toHaveCount(0);
}

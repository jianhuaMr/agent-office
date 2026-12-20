/**
 * (v0.3.0) The app never leaves a blank or dead window, and it keeps a local log:
 *   - the log file is written under <userData>/logs, redacted (no temp-dir paths, no session ids);
 *     Settings → About → self-check opens its folder.
 *   - a crashed page is loaded again by itself; after repeated crashes the window shows a static
 *     fallback page whose "重新打开" brings the office back (pauses shortened for the test).
 *   - a render error inside a window shows a small panel with "重试" (the other windows go on);
 *     only the error's type is logged; the widget's panel retries by itself.
 *   - a startup part that fails (here: staff.json is a folder) does not stop the rest; the
 *     self-check says so in one line; uncaught errors in the main process are logged, not fatal.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { BASE_SETTINGS, launchApp, SCREENSHOT_DIR, waitForLog, waitForUi, type LaunchedApp } from './helpers';

let app: LaunchedApp | undefined;

test.afterEach(async () => {
  await app?.close();
  app = undefined;
});

/** the pauses between reloads, shortened (the real ones are 1 s, 5 s, 15 s) */
const FAST_RECOVERY = { AGENT_OFFICE_E2E_RECOVERY_DELAYS_MS: '200,200,200' };

/** crash the page of the window whose URL contains `page` (by window id once known) */
async function crashWindow(a: LaunchedApp, id: number): Promise<void> {
  await a.electronApp.evaluate(({ BrowserWindow }, winId) => BrowserWindow.fromId(winId)?.webContents.forcefullyCrashRenderer(), id);
}

async function windowIdOf(a: LaunchedApp, page: string): Promise<number> {
  const id = await a.electronApp.evaluate(
    ({ BrowserWindow }, p) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes(p))?.id ?? -1,
    page
  );
  expect(id).toBeGreaterThan(0);
  return id;
}

async function urlOf(a: LaunchedApp, id: number): Promise<string> {
  return a.electronApp.evaluate(({ BrowserWindow }, winId) => BrowserWindow.fromId(winId)?.webContents.getURL() ?? '', id);
}

function logFile(a: LaunchedApp): string {
  return join(a.userDataDir, 'logs', 'agent-office.log');
}

async function openAbout(page: Page): Promise<void> {
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-tab-about').click();
  await expect(page.getByTestId('selfcheck')).toHaveAttribute('data-ready', 'true');
}

test('the local log: written under userData/logs, redacted; the self-check opens its folder', async () => {
  app = await launchApp();
  const page = await app.mainWindow();
  await waitForUi(page);
  await waitForLog(app, /\[agent-office\] booted/);
  const path = logFile(app);
  await expect.poll(() => existsSync(path) && readFileSync(path, 'utf8')).toContain(' info app.start version ');
  const text = readFileSync(path, 'utf8');
  // the boot line names userData by its full path on the console; the file keeps the last segment
  expect(text).toMatch(/info console\.agent-office booted .*userData …\/userData/);
  expect(text).not.toContain(app.tmpDir);
  // a normal start: every part started
  expect(text).not.toMatch(/startup\.failed/);
  for (const line of text.split('\n').filter(Boolean)) expect(line).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z (info|warn|error) [a-z][a-z0-9._-]*( |$)/);

  await openAbout(page);
  await expect(page.getByTestId('selfcheck-logs-note')).toBeVisible();
  await page.getByTestId('selfcheck-open-logs').click();
  await waitForLog(app, /E2E mode: would open the log folder/);
});

/**
 * Playwright marks a page whose renderer crashed as gone for good (the same window loads a new
 * renderer, but the Page object stays "crashed"): pages are checked through the main process.
 */
async function inWindow<T>(a: LaunchedApp, id: number, script: string): Promise<T | null> {
  return a.electronApp.evaluate(
    async ({ BrowserWindow }, [winId, js]) => {
      const w = BrowserWindow.fromId(winId as number);
      if (!w || w.webContents.isCrashed() || w.webContents.isLoading()) return null;
      try {
        return (await w.webContents.executeJavaScript(js as string)) as unknown;
      } catch {
        return null;
      }
    },
    [id, script] as const
  ) as Promise<T | null>;
}

/** a screenshot of a window taken by the main process (its Page may be marked crashed) */
async function captureWindow(a: LaunchedApp, id: number, name: string): Promise<void> {
  const b64 = await a.electronApp.evaluate(async ({ BrowserWindow }, winId) => (await BrowserWindow.fromId(winId)!.webContents.capturePage()).toPNG().toString('base64'), id);
  mkdirSync(join(SCREENSHOT_DIR, 'resilience'), { recursive: true });
  writeFileSync(join(SCREENSHOT_DIR, 'resilience', `${name}.png`), Buffer.from(b64, 'base64'));
}

const OFFICE_READY = `!!document.querySelector('[data-testid="app"][data-ready="true"]')`;

test('a crashed main window reloads by itself; repeated crashes show the fallback page, "重新打开" restores the office', async () => {
  app = await launchApp({ env: FAST_RECOVERY });
  await app.mainWindow();
  const id = await windowIdOf(app, 'index.html');
  // ready, checked through the main process like every later step: no Playwright command may be
  // in flight on the page's own DevTools session when it is crashed. A reply that arrives after
  // the crash (e.g. to the object release that follows a locator wait) trips an assertion inside
  // Playwright and takes the whole connection down ("Target crashed").
  await expect.poll(() => inWindow(app!, id, OFFICE_READY), { timeout: 20_000 }).toBe(true);

  // one crash: the office comes back by itself
  await crashWindow(app, id);
  await waitForLog(app, /main window: page gone \(\w[\w-]*\); reloading in 200 ms \(attempt 1\)/);
  await expect.poll(() => inWindow(app!, id, OFFICE_READY), { timeout: 20_000 }).toBe(true);

  // crashing again and again within a minute: the fallback page, never a blank window
  for (let attempt = 2; attempt <= 4; attempt++) {
    await expect.poll(() => inWindow(app!, id, OFFICE_READY), { timeout: 20_000 }).toBe(true);
    await crashWindow(app, id);
    if (attempt < 4) await waitForLog(app, new RegExp(`reloading in 200 ms \\(attempt ${attempt}\\)`));
  }
  await waitForLog(app, /main window: page gone .*; showing the fallback page/);
  await expect.poll(() => urlOf(app!, id)).toContain('fallback.html');
  await expect
    .poll(() => inWindow<string>(app!, id, `document.querySelector('[data-testid="window-fallback"]')?.textContent ?? ''`))
    .toContain('这个窗口出了点问题');
  expect(await inWindow(app, id, `getComputedStyle(document.body).backgroundColor`)).toBe('rgb(27, 24, 32)');
  await captureWindow(app, id, 'main-fallback');

  // "重新打开": the real page again
  await inWindow(app, id, `document.querySelector('[data-testid="window-fallback-reopen"]').click(), true`);
  await expect.poll(() => inWindow(app!, id, OFFICE_READY), { timeout: 20_000 }).toBe(true);
  expect(await urlOf(app, id)).toContain('index.html');

  const text = readFileSync(logFile(app), 'utf8');
  expect(text).toMatch(/error renderer\.gone main /);
  expect(text).toMatch(/warn renderer\.reload main attempt 1 in 200 ms/);
  expect(text).toMatch(/error renderer\.fallback main after 4 failures/);
  expect(text).toMatch(/info renderer\.reopen main/);
});

test('a crashed widget page reloads by itself; repeated crashes show the compact fallback card', async () => {
  app = await launchApp({ env: FAST_RECOVERY, settings: { widget: { enabled: true } as never } });
  const page = await app.mainWindow();
  await waitForUi(page);
  await waitForLog(app, /widget opened at/);
  const id = await windowIdOf(app, 'widget.html');
  await expect.poll(() => inWindow(app!, id, 'window.__aoReady === true'), { timeout: 20_000 }).toBe(true);
  await crashWindow(app, id);
  await waitForLog(app, /widget window: page gone .*; reloading in 200 ms \(attempt 1\)/);
  await expect.poll(() => inWindow(app!, id, 'window.__aoReady === true'), { timeout: 20_000 }).toBe(true);
  expect(await urlOf(app, id)).toContain('widget.html');

  // repeated crashes: the compact fallback card, large enough for its text and link
  for (let attempt = 2; attempt <= 4; attempt++) {
    await expect.poll(() => inWindow(app!, id, 'window.__aoReady === true'), { timeout: 20_000 }).toBe(true);
    await crashWindow(app, id);
  }
  await waitForLog(app, /widget window: page gone .*; showing the fallback page/);
  await expect.poll(() => inWindow<boolean>(app!, id, `document.body.classList.contains('widget') && !!document.querySelector('[data-testid="window-fallback-reopen"]')`)).toBe(true);
  const size = await app.electronApp.evaluate(({ BrowserWindow }, winId) => BrowserWindow.fromId(winId)?.getBounds(), id);
  expect(size).toMatchObject({ width: 240, height: 110 });
  await captureWindow(app, id, 'widget-fallback');
  await inWindow(app, id, `document.querySelector('[data-testid="window-fallback-reopen"]').click(), true`);
  await expect.poll(() => inWindow(app!, id, 'window.__aoReady === true'), { timeout: 20_000 }).toBe(true);
});

test('a widget page stuck in a loop (no input, so never "unresponsive") is restarted by the heartbeat watchdog', async () => {
  // beats every 300 ms; the main process gives up after 1.2 s without one (the real ones: 5 s, 30 s)
  app = await launchApp({ env: { ...FAST_RECOVERY, AGENT_OFFICE_E2E_HEARTBEAT_MS: '300' }, settings: { widget: { enabled: true } as never } });
  const page = await app.mainWindow();
  await waitForUi(page);
  await waitForLog(app, /widget opened at/);
  const id = await windowIdOf(app, 'widget.html');
  await expect.poll(() => inWindow(app!, id, 'window.__aoReady === true'), { timeout: 20_000 }).toBe(true);
  // a healthy page beating on time is left alone
  await new Promise((r) => setTimeout(r, 3_000));
  expect(readFileSync(logFile(app), 'utf8')).not.toMatch(/renderer\.hung/);
  // the page hangs; nothing is clicked or typed
  await inWindow(app, id, 'setTimeout(() => { for (;;) {} }, 50), true');
  await waitForLog(app, /widget window: no heartbeat for 1200 ms; restarting its page/);
  await waitForLog(app, /widget window: page gone .*; reloading in 200 ms \(attempt 1\)/);
  await expect.poll(() => inWindow(app!, id, 'window.__aoReady === true'), { timeout: 20_000 }).toBe(true);
  expect(await urlOf(app, id)).toContain('widget.html');
  expect(readFileSync(logFile(app), 'utf8')).toMatch(/error renderer\.hung widget no heartbeat for 1 s: restarting its page/);
});

test('a render error shows the panel with "重试"; the widget goes on; only the error type is logged', async () => {
  app = await launchApp({ settings: { widget: { enabled: true } as never } });
  const page = await app.mainWindow();
  await waitForUi(page);
  await waitForLog(app, /widget opened at/);
  const widgetId = await windowIdOf(app, 'widget.html');
  await expect.poll(() => inWindow(app!, widgetId, 'window.__aoReady === true'), { timeout: 20_000 }).toBe(true);

  await page.evaluate(() => (globalThis as unknown as { __aoForceRenderError: () => void }).__aoForceRenderError());
  await expect(page.getByTestId('render-error')).toBeVisible();
  await expect(page.getByTestId('render-error')).toContainText('这里出了点问题');
  await expect(page.locator('[data-testid="app"]')).toHaveCount(0);
  await captureWindow(app, await windowIdOf(app, 'index.html'), 'main-render-error');
  await waitForLog(app, /main window: render error TypeError/);
  // the widget is a separate page: still there
  expect(await inWindow(app, widgetId, `!!document.querySelector('#root')?.children.length`)).toBe(true);

  await page.getByTestId('render-error-retry').click();
  await waitForUi(page);
  await expect(page.getByTestId('render-error')).toHaveCount(0);

  // the widget's own boundary: the compact panel, then back
  await inWindow(app, widgetId, 'window.__aoForceRenderError(), true');
  await expect.poll(() => inWindow(app!, widgetId, `!!document.querySelector('[data-testid="render-error"]')`)).toBe(true);
  await waitForLog(app, /widget window: render error TypeError/);
  await captureWindow(app, widgetId, 'widget-render-error');
  await inWindow(app, widgetId, `document.querySelector('[data-testid="render-error-retry"]').click(), true`);
  await expect.poll(() => inWindow(app!, widgetId, `!document.querySelector('[data-testid="render-error"]')`)).toBe(true);
  // (v0.3.0) nobody clicks: the widget's panel retries by itself after 5 s (then 30 s, 2 min)
  await inWindow(app, widgetId, 'window.__aoForceRenderError(), true');
  await expect.poll(() => inWindow(app!, widgetId, `!!document.querySelector('[data-testid="render-error"]')`)).toBe(true);
  const shownAt = Date.now();
  await expect.poll(() => inWindow(app!, widgetId, `!document.querySelector('[data-testid="render-error"]') && !!document.querySelector('#root')?.children.length`), { timeout: 15_000 }).toBe(true);
  expect(Date.now() - shownAt).toBeGreaterThan(3_000);

  const text = readFileSync(logFile(app), 'utf8');
  expect(text).toMatch(/error renderer\.error main render TypeError/);
  expect(text).not.toContain('forced render error');
});

test('a failing startup part does not stop the app; the self-check names it; uncaught main errors are logged, not fatal', async () => {
  const base = mkdtempSync(join(tmpdir(), 'agent-office-e2e-'));
  // a folder where staff.json should be: it can never be read (EISDIR), also as root
  mkdirSync(join(base, 'userData', 'staff.json'), { recursive: true });
  writeFileSync(join(base, 'userData', 'settings.json'), JSON.stringify({ ...BASE_SETTINGS }, null, 2));
  mkdirSync(join(base, 'claude', 'projects'), { recursive: true });
  app = await launchApp({ tmpDir: base });
  const page = await app.mainWindow();
  await waitForUi(page);
  await waitForLog(app, /\[startup\] staff failed \(unavailable\); the rest of the app starts anyway/);

  // uncaught errors of the main process: logged, the app goes on
  await app.electronApp.evaluate(() => {
    setTimeout(() => {
      throw new TypeError('E2E uncaught in a timer');
    }, 0);
    void Promise.reject(new RangeError('E2E unhandled rejection'));
  });
  await expect.poll(() => readFileSync(logFile(app!), 'utf8')).toMatch(/error main\.uncaught TypeError: E2E uncaught in a timer/);
  await expect.poll(() => readFileSync(logFile(app!), 'utf8')).toMatch(/error main\.unhandled-rejection RangeError: E2E unhandled rejection/);
  expect(await app.electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBeGreaterThan(0);

  await openAbout(page);
  const startup = page.getByTestId('selfcheck-startup');
  await expect(startup).toBeVisible();
  await expect(startup.locator('li[data-step="staff"]')).toHaveText('同事名册没能读取，这次的改动不会保存 (unavailable)');
  await expect(startup).toContainText('其余部分照常运行');
  expect(readFileSync(logFile(app), 'utf8')).toMatch(/error startup\.failed staff unavailable/);
});

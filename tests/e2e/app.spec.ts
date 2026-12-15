import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { PROJECT_ROOT, SCREENSHOT_DIR, launchApp, waitForLog, type LaunchedApp, type OfficeWindow } from './helpers';

const pkg = JSON.parse(readFileSync(join(PROJECT_ROOT, 'package.json'), 'utf8')) as { version: string };

let app: LaunchedApp;

test.afterEach(async () => {
  await app?.close();
});

test('boots the built app and exposes window.office', async () => {
  app = await launchApp();
  const page = await app.mainWindow();
  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => consoleErrors.push(err.message));

  // preload contract
  const api = await page.evaluate(() => {
    const office = (globalThis as unknown as OfficeWindow).office;
    return { type: typeof office, windowKind: office.windowKind, platform: office.platform, keys: Object.keys(office).sort() };
  });
  expect(api.type).toBe('object');
  expect(api.windowKind).toBe('main');
  expect(api.platform).toBe(process.platform);
  expect(api.keys).toContain('getInitialState');
  expect(api.keys).toContain('onOpenDispatch');

  // invoke round trip
  const state = await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.getInitialState());
  expect(state.appVersion).toBe(pkg.version);
  expect(Array.isArray(state.agents.full)).toBe(true);
  expect(state.settings.historyHours).toBe(24);
  expect(['zh-CN', 'en']).toContain(state.locale);

  // settings update round trip + push event
  const updated = await page.evaluate(async () => {
    const office = (globalThis as unknown as OfficeWindow).office;
    const pushed = new Promise<boolean>((resolve) => {
      const off = office.onSettings((s) => {
        off();
        resolve(s.sound);
      });
    });
    const ret = await office.updateSettings({ sound: true });
    return { ret: ret.sound, pushed: await pushed };
  });
  expect(updated).toEqual({ ret: true, pushed: true });

  // handler errors reach the renderer as readable rejections
  const err = await page.evaluate(() =>
    (globalThis as unknown as OfficeWindow).office
      .dispatch({ prompt: 'x', cwd: '/tmp', permissionMode: 'default' })
      .then(
        () => 'resolved',
        (e: unknown) => (e instanceof Error ? e.message : String(e))
      )
  );
  expect(err).toBe('dispatch is not implemented yet');

  // the ESM agent SDK loads in the built main process
  const env = await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.getEnv());
  expect(env.sdkAvailable).toBe(true);
  expect(env.configDirs[0]?.path).toBe(app.claudeConfigDir);
  await waitForLog(app, /agent-sdk query: function/);

  // UI rendered
  await expect(page.getByTestId('agent-count')).toHaveText('0');
  await expect(page.getByTestId('app-version')).toHaveText(`v${pkg.version}`);
  await page.screenshot({ path: join(SCREENSHOT_DIR, 'wp0', 'main.png') });

  expect(consoleErrors).toEqual([]);
});

test('quits gracefully (modules disposed before exit)', async () => {
  app = await launchApp();
  await app.mainWindow();
  await waitForLog(app, /booted/);
  const exited = new Promise<number | null>((resolve) => app.electronApp.process().once('exit', (code) => resolve(code)));
  await app.electronApp.close();
  expect(await exited).toBe(0);
  expect(app.logs.some((l) => /disposed, quitting/.test(l))).toBe(true);
});

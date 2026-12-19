/**
 * Demo mode: switching it on fills the office with scripted demo agents (≥ 5 within 10 s), and
 * the top bar says they are a demo. (v0.3.0) Off by default: a settings file from 0.2.1 holding
 * the old default 'auto' is migrated to 'off' and an empty office stays empty.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { agentsOf, collectPageErrors, launchApp, shot, showRoster, waitForUi, type LaunchedApp, type OfficeWindow } from './helpers';

let app: LaunchedApp | undefined;

test.afterEach(async () => {
  await app?.close();
  app = undefined;
});

test('demo mode on → at least 5 demo agents within 10 s', async () => {
  app = await launchApp();
  const page = await app.mainWindow();
  const pageErrors = collectPageErrors(page);
  await waitForUi(page);
  await expect(page.getByTestId('empty-office')).toBeVisible();

  await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.updateSettings({ demoMode: 'on' }));
  await expect
    .poll(async () => (await agentsOf(page)).filter((a) => a.origin === 'demo').length, { timeout: 10_000 })
    .toBeGreaterThanOrEqual(5);
  const list = await showRoster(page); // a drawer on a narrow window (small display)
  await expect.poll(() => list.locator('li.ao-row').count()).toBeGreaterThanOrEqual(5);
  await expect(page.getByTestId('empty-office')).toHaveCount(0);
  const agents = await agentsOf(page);
  expect(agents.every((a) => a.origin === 'demo')).toBe(true);
  // the demo opens with every attention state (waiting, error, deliveries); someone starts working shortly after
  await expect
    .poll(async () => (await agentsOf(page)).some((a) => a.status === 'working'), { timeout: 10_000 })
    .toBe(true);

  // the top bar says plainly that these people are a demo, with their number
  const indicator = page.getByTestId('demo-indicator');
  await expect(indicator).toBeVisible();
  await expect.poll(async () => Number((await indicator.textContent())?.match(/\d+/)?.[0] ?? 0)).toBeGreaterThanOrEqual(5);

  await page.waitForTimeout(1500); // let the avatars walk to their desks for the screenshot
  await shot(page, 'e2e-demo.png');

  // turning it off sends them home and the indicator goes with them
  await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.updateSettings({ demoMode: 'off' }));
  await expect(indicator).toHaveCount(0, { timeout: 15_000 });

  expect(pageErrors).toEqual([]);
});

test("(v0.3.0) a 0.2.1 settings file with demo mode 'auto' is migrated to off: the empty office stays empty", async () => {
  // 0.2.1 wrote its default 'auto' and no schemaVersion
  app = await launchApp({ settings: { demoMode: 'auto' } });
  const page = await app.mainWindow();
  const pageErrors = collectPageErrors(page);
  await waitForUi(page);
  const settings = await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.getSettings());
  expect(settings.demoMode).toBe('off');
  await expect
    .poll(() => JSON.parse(readFileSync(join(app!.userDataDir, 'settings.json'), 'utf8')) as Record<string, unknown>)
    .toMatchObject({ demoMode: 'off', schemaVersion: 3 }); // 3: every migration ran (see settingsMigrations.ts)
  // 'auto' started the demo at once when the office was empty; off: nobody shows up
  await page.waitForTimeout(4000);
  expect((await agentsOf(page)).filter((a) => a.origin === 'demo')).toEqual([]);
  await expect(page.getByTestId('empty-office')).toBeVisible();
  await expect(page.getByTestId('demo-indicator')).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

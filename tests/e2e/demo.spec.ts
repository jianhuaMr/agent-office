/**
 * Demo mode: switching it on fills the office with scripted demo agents (≥ 5 within 10 s).
 */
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

  await page.waitForTimeout(1500); // let the avatars walk to their desks for the screenshot
  await shot(page, 'e2e-demo.png');

  expect(pageErrors).toEqual([]);
});

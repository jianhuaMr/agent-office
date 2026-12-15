/**
 * Desktop widget: the top-bar toggle opens a second window (windowKind 'widget') that renders
 * the mini office, and closes it again.
 */
import { expect, test } from '@playwright/test';
import { collectPageErrors, launchApp, waitForUi, type LaunchedApp, type OfficeWindow } from './helpers';

let app: LaunchedApp | undefined;

test.afterEach(async () => {
  await app?.close();
  app = undefined;
});

test('widget window toggles from the top bar', async () => {
  app = await launchApp();
  const electronApp = app.electronApp;
  const page = await app.mainWindow();
  const pageErrors = collectPageErrors(page);
  await waitForUi(page);
  const windowCount = (): Promise<number> =>
    electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).length);
  expect(await windowCount()).toBe(1);

  const toggle = page.getByTestId('toggle-widget');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  const opened = electronApp.waitForEvent('window');
  await toggle.click();
  const widget = await opened;
  await widget.waitForLoadState('domcontentloaded');
  const widgetErrors = collectPageErrors(widget);

  expect(await widget.evaluate(() => (globalThis as unknown as OfficeWindow).office.windowKind)).toBe('widget');
  await expect(widget.getByTestId('widget')).toBeVisible();
  await expect(widget.locator('canvas')).toHaveCount(1);
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  expect(await windowCount()).toBe(2);
  expect((await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.getSettings())).widget.enabled).toBe(true);

  // toggle off → the widget window is closed
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(windowCount).toBe(1);
  await expect.poll(() => widget.isClosed()).toBe(true);

  expect(pageErrors).toEqual([]);
  expect(widgetErrors).toEqual([]);
});

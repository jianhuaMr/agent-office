/**
 * (v0.3.0) The app never leaves a blank or dead window, and it keeps a local log:
 *   - the log file is written under <userData>/logs, redacted (no temp-dir paths, no session ids);
 *     Settings → About → self-check opens its folder.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchApp, waitForLog, waitForUi, type LaunchedApp } from './helpers';

let app: LaunchedApp | undefined;

test.afterEach(async () => {
  await app?.close();
  app = undefined;
});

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
  for (const line of text.split('\n').filter(Boolean)) expect(line).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z (info|warn|error) [a-z][a-z0-9._-]*( |$)/);

  await openAbout(page);
  await expect(page.getByTestId('selfcheck-logs-note')).toBeVisible();
  await page.getByTestId('selfcheck-open-logs').click();
  await waitForLog(app, /E2E mode: would open the log folder/);
});

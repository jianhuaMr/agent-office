/**
 * (v0.3.0) The office is read-only. Sessions an earlier version started from the office
 * (`<userData>/office-sessions.json`, written by 0.2.1) are listed in Settings → Claude with a
 * plain note and the command that continues them in Claude; nothing there acts on a session,
 * and the file is never changed. Without such sessions the section is not shown at all.
 * All data is synthetic.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { BASE_SETTINGS, launchApp, shot, waitForUi, type LaunchedApp, type OfficeWindow } from './helpers';

let app: LaunchedApp | undefined;

test.afterEach(async () => {
  await app?.close();
  app = undefined;
});

const SESSIONS = {
  version: 1,
  sessions: [
    { sessionId: '00000000-0000-4000-8000-0000000000a1', cwd: '/work/demo-finance', dispatchedAt: Date.parse('2026-11-02T09:00:00Z') },
    { sessionId: '00000000-0000-4000-8000-0000000000a2', cwd: '/work/demo-docs', dispatchedAt: Date.parse('2026-11-03T09:00:00Z') }
  ]
};

test('sessions an earlier version started are listed read-only in Settings', async () => {
  test.setTimeout(60_000);
  const tmpDir = mkdtempSync(join(tmpdir(), 'agent-office-e2e-'));
  const userData = join(tmpDir, 'userData');
  mkdirSync(userData, { recursive: true });
  writeFileSync(join(userData, 'settings.json'), JSON.stringify(BASE_SETTINGS, null, 2));
  const file = join(userData, 'office-sessions.json');
  const body = JSON.stringify(SESSIONS, null, 2);
  writeFileSync(file, body);

  app = await launchApp({ tmpDir });
  const page = await app.mainWindow();
  await waitForUi(page);

  const listed = await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.pastOfficeSessions?.());
  expect(listed?.map((s) => s.sessionId)).toEqual([SESSIONS.sessions[1]!.sessionId, SESSIONS.sessions[0]!.sessionId]);

  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-tab-claude').click();
  const section = page.getByTestId('past-sessions');
  await expect(section).toBeVisible();
  await expect(page.getByText('办公室现在只显示会话，不再启动或操作会话', { exact: false })).toBeVisible();
  const rows = section.getByTestId('past-session');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('demo-docs');
  await expect(rows.first()).toContainText(`claude --resume ${SESSIONS.sessions[1]!.sessionId}`);
  await expect(rows.nth(1)).toContainText('demo-finance');
  // read-only: no button, link or input in the list
  await expect(section.locator('button, a, input, textarea, select')).toHaveCount(0);
  await shot(page, 'past-sessions.png');

  // the file is read, never written
  expect(readFileSync(file, 'utf8')).toBe(body);
});

test('without such sessions there is no section', async () => {
  app = await launchApp();
  const page = await app.mainWindow();
  await waitForUi(page);
  expect(await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.pastOfficeSessions?.())).toEqual([]);
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-tab-claude').click();
  await expect(page.getByTestId('cli-status')).toBeVisible();
  await expect(page.getByTestId('past-sessions')).toHaveCount(0);
});

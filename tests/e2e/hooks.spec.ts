/**
 * Precise mode: preview → install writes our HTTP hooks into the temp CLAUDE_CONFIG_DIR's
 * settings.json (keeping the user's own entries); hook events POSTed to the hook server drive
 * the office (certain "waiting" with "!"); uninstall restores the file byte for byte.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { agentsOf, collectPageErrors, launchApp, postJson, waitForUi, type LaunchedApp, type OfficeWindow } from './helpers';

let app: LaunchedApp | undefined;

test.afterEach(async () => {
  await app?.close();
  app = undefined;
});

const USER_SETTINGS = {
  model: 'sonnet',
  permissions: { allow: ['Bash(npm test:*)'] },
  hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo done' }] }] }
};

test('install hooks, hook events show a certain wait, uninstall restores settings.json', async () => {
  app = await launchApp();
  const settingsPath = join(app.claudeConfigDir, 'settings.json');
  const original = JSON.stringify(USER_SETTINGS, null, 2) + '\n';
  writeFileSync(settingsPath, original);

  const page = await app.mainWindow();
  const pageErrors = collectPageErrors(page);
  await waitForUi(page);

  // preview: a diff, nothing written
  const preview = await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.hooksPreview());
  expect(preview.settingsPath).toBe(settingsPath);
  expect(preview.creates).toBe(false);
  expect(preview.before).toBe(original);
  expect(preview.after).toContain('/hooks/');
  expect(readFileSync(settingsPath, 'utf8')).toBe(original);

  // install: our entries added, the user's kept, a backup written, the server listening
  const status = await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.hooksInstall());
  expect(status).toMatchObject({ installed: true, serverRunning: true });
  expect(status.error).toBeUndefined();
  const installed = JSON.parse(readFileSync(settingsPath, 'utf8')) as {
    model: string;
    hooks: Record<string, Array<{ hooks: Array<{ type: string; url?: string; command?: string }> }>>;
  };
  expect(installed.model).toBe('sonnet');
  expect(installed.hooks.Stop?.[0]).toEqual(USER_SETTINGS.hooks.Stop[0]);
  const url = installed.hooks.SessionStart?.[0]?.hooks[0]?.url ?? '';
  expect(url).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${status.port}/hooks/`));
  expect(readdirSync(app.claudeConfigDir).some((f) => f.startsWith('settings.json.agent-office.bak.'))).toBe(true);

  // a Claude Code session reporting through the hooks
  const sessionId = '33333333-3333-4333-8333-333333333333';
  const cwd = join(app.tmpDir, 'hooked-project');
  mkdirSync(cwd);
  const base = { session_id: sessionId, transcript_path: join(app.claudeConfigDir, 'projects', 'x', `${sessionId}.jsonl`), cwd };
  const events = [
    { ...base, hook_event_name: 'SessionStart', source: 'startup', model: 'claude-sonnet-4-5' },
    { ...base, hook_event_name: 'UserPromptSubmit', permission_mode: 'default', prompt: 'Run the test suite' },
    {
      ...base,
      hook_event_name: 'PreToolUse',
      permission_mode: 'default',
      tool_name: 'Bash',
      tool_input: { command: 'npm test' },
      tool_use_id: 'toolu_hook_1'
    },
    { ...base, hook_event_name: 'Notification', message: 'Claude needs your permission to use Bash', notification_type: 'permission_prompt' }
  ];
  for (const body of events) expect((await postJson(url, body)).status).toBe(200);

  await expect
    .poll(async () => {
      const a = (await agentsOf(page)).find((x) => x.id === sessionId);
      return a ? { status: a.status, certain: a.waiting?.certain, reason: a.waiting?.reason } : undefined;
    })
    .toEqual({ status: 'waiting', certain: true, reason: 'permission' });
  const row = page.getByTestId('agent-list').locator(`[data-agent-id="${sessionId}"]`);
  await expect(row).toHaveClass(/st-waiting/);
  await expect(row.locator('.ao-pill')).toContainText('!');
  await expect(page.getByTestId('count-waiting')).toHaveText('1');
  expect((await agentsOf(page)).find((x) => x.id === sessionId)?.lastPrompt).toBe('Run the test suite');

  // the settings dialog shows precise mode as installed
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-tab-hooks').click();
  await expect(page.getByTestId('hooks-state')).toHaveClass(/is-installed/);

  // uninstall: byte-for-byte restore
  const after = await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.hooksUninstall());
  expect(after.installed).toBe(false);
  expect(readFileSync(settingsPath, 'utf8')).toBe(original);

  expect(pageErrors).toEqual([]);
});

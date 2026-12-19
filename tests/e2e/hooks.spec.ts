/**
 * Precise mode: preview → install writes our hooks into the temp CLAUDE_CONFIG_DIR's
 * settings.json (keeping the user's own entries); hook events reaching the hook server drive
 * the office (certain "waiting" with "!"); uninstall restores the file byte for byte.
 * - http transport: events POSTed straight to the server (as Claude Code's http hooks do)
 * - command transport: the installed command itself is run through `/bin/sh -c` with the hook
 *   JSON on stdin (as Claude Code runs async command hooks), so the whole chain is exercised;
 *   switching transports in the settings page previews and reinstalls in one write.
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { agentsOf, collectPageErrors, launchApp, postJson, showRoster, waitForUi, type LaunchedApp, type OfficeWindow } from './helpers';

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

const HTTP_HOOKS = { enabled: false, port: 47821, token: '', transport: 'http' as const };

/** Run a hook command the way Claude Code does: `/bin/sh -c <command>`, hook JSON on stdin. */
function runHookCommand(command: string, body: unknown): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', ['-c', command], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => (stdout += c.toString()));
    child.stderr.on('data', (c: Buffer) => (stderr += c.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(JSON.stringify(body));
  });
}

interface HookHandler {
  type: string;
  url?: string;
  command?: string;
  async?: boolean;
  timeout?: number;
}
type HooksFile = { model: string; hooks: Record<string, Array<{ matcher?: string; hooks: HookHandler[] }>> };

function hookEvents(sessionId: string, cwd: string, configDir: string): Array<Record<string, unknown>> {
  const base = { session_id: sessionId, transcript_path: join(configDir, 'projects', 'x', `${sessionId}.jsonl`), cwd };
  return [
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
}

test('install hooks, hook events show a certain wait, uninstall restores settings.json', async () => {
  app = await launchApp({ settings: { hooks: HTTP_HOOKS } });
  const settingsPath = join(app.claudeConfigDir, 'settings.json');
  const original = JSON.stringify(USER_SETTINGS, null, 2) + '\n';
  writeFileSync(settingsPath, original);

  const page = await app.mainWindow();
  const pageErrors = collectPageErrors(page);
  await waitForUi(page);

  // the top-bar signal light: transcripts only so far
  await expect(page.getByTestId('signal-light')).toHaveAttribute('data-level', 'estimating');
  await expect(page.getByTestId('signal-light')).toHaveAttribute('title', /^估算：/);

  // preview: a diff, nothing written
  const preview = await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.hooksPreview());
  expect(preview.settingsPath).toBe(settingsPath);
  expect(preview.creates).toBe(false);
  expect(preview.before).toBe(original);
  expect(preview.after).toContain('/hooks/');
  expect(readFileSync(settingsPath, 'utf8')).toBe(original);

  // install: our entries added, the user's kept, a backup written, the server listening
  const status = await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.hooksInstall());
  expect(status).toMatchObject({ installed: true, serverRunning: true, transport: 'http', targetTransport: 'http' });
  expect(status.error).toBeUndefined();
  const installed = JSON.parse(readFileSync(settingsPath, 'utf8')) as {
    model: string;
    hooks: Record<string, Array<{ hooks: Array<{ type: string; url?: string; command?: string }> }>>;
  };
  expect(installed.model).toBe('sonnet');
  expect(installed.hooks.Stop?.[0]).toEqual(USER_SETTINGS.hooks.Stop[0]);
  const url = installed.hooks.SessionStart?.[0]?.hooks[0]?.url ?? '';
  expect(url).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${status.port}/hooks/`));
  // (v0.3.0) the backup goes into the app's data folder, nothing is added next to the user's file
  expect(readdirSync(join(app.userDataDir, 'hooks-backups')).some((f) => f.startsWith('settings.json.agent-office.bak.'))).toBe(true);
  expect(readdirSync(app.claudeConfigDir).some((f) => f.includes('.agent-office.'))).toBe(false);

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
  const row = (await showRoster(page)).locator(`[data-agent-id="${sessionId}"]`);
  await expect(row).toHaveClass(/st-waiting/);
  await expect(row.locator('.ao-pill')).toContainText('!');
  await expect(page.getByTestId('count-waiting')).toHaveText('1');
  // hooks installed and events arriving: the light says so (no popup, no toast)
  await expect(page.getByTestId('signal-light')).toHaveAttribute('data-level', 'precise');
  await expect(page.getByTestId('signal-light')).toHaveAttribute('title', /^精准：/);
  expect((await agentsOf(page)).find((x) => x.id === sessionId)?.lastPrompt).toBe('Run the test suite');

  // the settings dialog shows precise mode as installed
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-tab-hooks').click();
  await expect(page.getByTestId('hooks-state')).toHaveClass(/is-installed/);

  // uninstall: byte-for-byte restore
  const after = await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.hooksUninstall());
  expect(after.installed).toBe(false);
  expect(readFileSync(settingsPath, 'utf8')).toBe(original);
  await expect(page.getByTestId('signal-light')).toHaveAttribute('data-level', 'estimating');

  expect(pageErrors).toEqual([]);
});

test('command transport: the installed command delivers events through /bin/sh; switching to http reinstalls; silent when closed', async () => {
  app = await launchApp(); // transport 'auto' → command (Linux, curl on PATH)
  const settingsPath = join(app.claudeConfigDir, 'settings.json');
  const original = JSON.stringify(USER_SETTINGS, null, 4); // 4-space indent, no final newline: kept as is
  writeFileSync(settingsPath, original);

  const page = await app.mainWindow();
  const pageErrors = collectPageErrors(page);
  await waitForUi(page);

  // settings → precise mode: auto selected, it resolves to the command transport
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-tab-hooks').click();
  const transportGroup = page.getByRole('radiogroup', { name: '传输方式' });
  await expect(transportGroup.getByRole('radio', { name: '自动' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('hooks-transport-note')).toHaveAttribute('data-transport', 'command');

  // preview (version unknown in E2E → warning) → install
  await page.getByTestId('hooks-preview').click();
  const modal = page.getByTestId('hooks-preview-modal');
  await expect(modal.getByTestId('diff-transport')).toHaveAttribute('data-transport', 'command');
  await expect(modal.getByTestId('hooks-version-unknown')).toBeVisible();
  await modal.getByTestId('hooks-install').click();
  await expect(modal).toBeHidden();
  await expect(page.getByTestId('hooks-state')).toHaveClass(/is-installed/);
  await expect(page.getByTestId('hooks-state')).toContainText('命令方式');

  const installedText = readFileSync(settingsPath, 'utf8');
  expect(installedText).toContain('\n    "hooks": {'); // the user's 4-space style
  expect(installedText.endsWith('\n')).toBe(false);
  const installed = JSON.parse(installedText) as HooksFile;
  expect(installed.model).toBe('sonnet');
  expect(installed.hooks.Stop?.[0]).toEqual(USER_SETTINGS.hooks.Stop[0]);
  const handler = installed.hooks.PreToolUse?.[0]?.hooks[0];
  const env = await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.getEnv());
  const token = /\/hooks\/([A-Za-z0-9_-]+)'/.exec(handler?.command ?? '')?.[1] ?? '';
  expect(handler).toEqual({
    type: 'command',
    command: `curl -s --noproxy '*' --connect-timeout 1 -m 2 -X POST -H 'Content-Type: application/json' --data-binary @- 'http://127.0.0.1:${env.hooks.port}/hooks/${token}' >/dev/null 2>&1 || true`,
    async: true,
    timeout: 5
  });
  expect(env.hooks).toMatchObject({ installed: true, transport: 'command', targetTransport: 'command', serverRunning: true });
  const command = handler?.command ?? '';

  // a Claude Code session reporting through the installed command
  const sessionId = '44444444-4444-4444-8444-444444444444';
  const cwd = join(app.tmpDir, 'cmd-project');
  mkdirSync(cwd);
  for (const body of hookEvents(sessionId, cwd, app.claudeConfigDir)) {
    expect(await runHookCommand(command, body)).toEqual({ code: 0, stdout: '', stderr: '' });
  }
  await expect
    .poll(async () => {
      const a = (await agentsOf(page)).find((x) => x.id === sessionId);
      return a ? { status: a.status, certain: a.waiting?.certain, prompt: a.lastPrompt } : undefined;
    })
    .toEqual({ status: 'waiting', certain: true, prompt: 'Run the test suite' });

  // switch to http while installed → the preview opens → reinstall replaces our entries
  await transportGroup.getByRole('radio', { name: 'HTTP' }).click();
  await expect(modal).toBeVisible();
  await expect(modal.getByTestId('diff-transport')).toHaveAttribute('data-transport', 'http');
  await modal.getByTestId('hooks-install').click();
  await expect(modal).toBeHidden();
  await expect(page.getByTestId('hooks-state')).toContainText('HTTP');
  const viaHttp = JSON.parse(readFileSync(settingsPath, 'utf8')) as HooksFile;
  const handlers = Object.values(viaHttp.hooks).flatMap((groups) => groups.flatMap((g) => g.hooks));
  expect(handlers.filter((h) => h.type === 'command').map((h) => h.command)).toEqual(['echo done']);
  expect(handlers.filter((h) => h.type === 'http')).toHaveLength(13); // 11 base events + StopFailure, PermissionDenied (no PermissionRequest over http)
  expect(viaHttp.hooks.PermissionRequest).toBeUndefined();
  const url = viaHttp.hooks.Stop?.[1]?.hooks[0]?.url ?? '';
  const stop = { session_id: sessionId, transcript_path: join(app.claudeConfigDir, 'projects', 'x', `${sessionId}.jsonl`), cwd, hook_event_name: 'Stop' };
  expect((await postJson(url, stop)).status).toBe(200);
  await expect.poll(async () => (await agentsOf(page)).find((x) => x.id === sessionId)?.status).not.toBe('waiting');

  // "彻底移除…" from the settings page: a preview first, then a byte-for-byte restore, server stopped
  await page.getByRole('button', { name: '彻底移除…' }).click();
  await expect(modal.getByTestId('hooks-remove-note')).toBeVisible();
  await expect(modal.getByTestId('diff')).toBeVisible();
  expect(readFileSync(settingsPath, 'utf8')).not.toBe(original); // the preview wrote nothing
  await modal.getByTestId('hooks-remove-confirm').click();
  await expect(modal).toBeHidden();
  await expect(page.getByTestId('hooks-state')).toHaveClass(/is-notInstalled/);
  expect(readFileSync(settingsPath, 'utf8')).toBe(original);
  await expect
    .poll(async () => (await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.getEnv())).hooks.serverRunning)
    .toBe(false);

  // the command with the office's server gone: silent, exit 0
  expect(await runHookCommand(command, stop)).toEqual({ code: 0, stdout: '', stderr: '' });

  expect(pageErrors).toEqual([]);
});

test('port moved: "修复…" previews and points only our entries at the new port', async () => {
  // something else holds the port the installed hooks point to
  const blocker = createServer(() => undefined);
  await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', () => resolve()));
  const takenPort = (blocker.address() as AddressInfo).port;
  try {
    const token = 'e2eRepairToken_0123456789';
    const url = `http://127.0.0.1:${takenPort}/hooks/${token}`;
    const groups = (tool: boolean): string =>
      `[ {${tool ? ' "matcher": "*",' : ''} "hooks": [ { "type": "http", "url": "${url}", "timeout": 2 } ] } ]`;
    const events = ['SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Notification', 'Stop', 'SubagentStart', 'SubagentStop', 'PreCompact'];
    const tool = new Set(['PreToolUse', 'PostToolUse', 'PostToolUseFailure']);
    // hand-formatted, the way a person might keep it: tabs, blank line, inline arrays
    const original = `{\n\t"model": "sonnet",\n\n\t"hooks": {\n${events.map((e) => `\t\t"${e}": ${groups(tool.has(e))}`).join(',\n')}\n\t}\n}\n`;
    app = await launchApp({ settings: { hooks: { enabled: true, port: takenPort, token, transport: 'http' } } });
    const settingsPath = join(app.claudeConfigDir, 'settings.json');
    writeFileSync(settingsPath, original);

    const page = await app.mainWindow();
    const pageErrors = collectPageErrors(page);
    await waitForUi(page);
    await page.getByTestId('open-settings').click();
    await page.getByTestId('settings-tab-hooks').click();
    // the server waited for the installed port, then moved for this run: one warning with "修复…"
    await expect(page.getByTestId('hooks-port-mismatch')).toBeVisible({ timeout: 15_000 });
    const env = await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.getEnv());
    const newPort = env.hooks.port ?? 0;
    expect(newPort).not.toBe(takenPort);
    expect(readFileSync(settingsPath, 'utf8')).toBe(original); // nothing rewritten by itself

    await page.getByTestId('hooks-repair').click();
    const modal = page.getByTestId('hooks-preview-modal');
    await expect(modal.getByTestId('diff')).toBeVisible();
    await expect(modal.getByTestId('hooks-install')).toHaveCount(0); // a repair, not an install
    await modal.getByTestId('hooks-repair-confirm').click();
    await expect(modal).toBeHidden();
    await expect(page.getByTestId('hooks-port-mismatch')).toHaveCount(0);
    await expect(page.getByTestId('hooks-state')).toHaveClass(/is-installed/);
    // only the port inside our entries changed; no event added (that stays an offered update)
    expect(readFileSync(settingsPath, 'utf8')).toBe(original.replaceAll(`:${takenPort}/`, `:${newPort}/`));
    await expect(page.getByTestId('hooks-update')).toBeVisible();
    expect(pageErrors).toEqual([]);
  } finally {
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
  }
});

test('"彻底移除…": entries an earlier token left behind are listed, previewed and removed; the rest stays byte for byte', async () => {
  app = await launchApp({ settings: { hooks: HTTP_HOOKS } });
  const settingsPath = join(app.claudeConfigDir, 'settings.json');
  const oldToken = 'an-earlier-token_0123456789';
  const oldCommand = `curl -s --noproxy '*' -m 2 -X POST -H 'Content-Type: application/json' --data-binary @- 'http://127.0.0.1:47821/hooks/${oldToken}' >/dev/null 2>&1 || true`;
  const userOnly = '{\n\t"model": "sonnet",\n\t"hooks": {\n\t\t"Stop": [ { "hooks": [ { "type": "command", "command": "echo done" } ] } ]\n\t}\n}';
  const withLeftovers =
    '{\n\t"model": "sonnet",\n\t"hooks": {\n\t\t"Stop": [ { "hooks": [ { "type": "command", "command": "echo done" } ] }, ' +
    `{ "hooks": [ { "type": "command", "command": ${JSON.stringify(oldCommand)}, "async": true, "timeout": 5 } ] } ],\n` +
    `\t\t"SessionStart": [ { "hooks": [ { "type": "http", "url": "http://localhost:47821/hooks/${oldToken}", "timeout": 2 } ] } ]\n\t}\n}`;
  writeFileSync(settingsPath, withLeftovers);

  const page = await app.mainWindow();
  const pageErrors = collectPageErrors(page);
  await waitForUi(page);
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-tab-hooks').click();
  await expect(page.getByTestId('hooks-state')).toHaveClass(/is-notInstalled/); // another token: not "installed"
  await expect(page.getByTestId('hooks-leftovers')).toContainText('2');
  await page.getByTestId('hooks-remove').click();
  const modal = page.getByTestId('hooks-preview-modal');
  await expect(modal.getByTestId('diff')).toBeVisible();
  expect(readFileSync(settingsPath, 'utf8')).toBe(withLeftovers);
  await modal.getByTestId('hooks-remove-confirm').click();
  await expect(modal).toBeHidden();
  await expect(page.getByTestId('hooks-leftovers')).toHaveCount(0);
  expect(readFileSync(settingsPath, 'utf8')).toBe(userOnly);
  expect(pageErrors).toEqual([]);
});

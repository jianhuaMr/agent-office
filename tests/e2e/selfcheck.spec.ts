/**
 * (v0.3.0) Settings → About → "本机自检": a fresh profile shows four grey lights ("还没有数据");
 * a synthetic transcript (with an entrypoint) and a few hook requests turn them green, the
 * counts on the card match what was sent, the copied text carries the same counts and none of
 * the paths, ids or prompt text, and the 7-day counters survive a restart.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { agentsOf, collectPageErrors, launchApp, postJson, shot, waitForUi, type LaunchedApp, type OfficeWindow } from './helpers';

let app: LaunchedApp | undefined;

test.afterEach(async () => {
  await app?.close();
  app = undefined;
});

const HTTP_HOOKS = { enabled: false, port: 47821, token: '', transport: 'http' as const };
const SESSION = '5e1fc4ec-0000-4000-8000-00000000c0de';
const PROMPT = 'Placeholder prompt for the self-check';

async function openSelfCheck(page: Page): Promise<void> {
  await page.getByTestId('open-settings').click();
  await page.getByTestId('settings-tab-about').click();
  await expect(page.getByTestId('selfcheck')).toHaveAttribute('data-ready', 'true');
}

async function lights(page: Page): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {};
  for (const k of ['sessions', 'entrypoints', 'live', 'waiting']) out[k] = await page.getByTestId(`selfcheck-light-${k}`).getAttribute('data-state');
  return out;
}

test('self-check: grey in a fresh profile, counts and lights follow transcripts and hook requests, copy matches', async () => {
  app = await launchApp({ settings: { hooks: HTTP_HOOKS }, keepTmp: true });
  const tmpDir = app.tmpDir;
  const page = await app.mainWindow();
  const pageErrors = collectPageErrors(page);
  await waitForUi(page);

  // fresh profile: nothing seen yet
  await openSelfCheck(page);
  expect(await lights(page)).toEqual({ sessions: 'grey', entrypoints: 'grey', live: 'grey', waiting: 'grey' });
  await expect(page.getByTestId('selfcheck-light-sessions')).toContainText('还没有数据');
  await expect(page.getByTestId('selfcheck-since-start')).toHaveAttribute('data-events', '0');
  await expect(page.getByTestId('selfcheck-privacy')).toBeVisible();
  // (v0.3.0) the signal line: the same level and words as the top-bar light
  await expect(page.getByTestId('selfcheck-signal')).toHaveAttribute('data-level', 'estimating');
  expect(await page.getByTestId('selfcheck-signal').textContent()).toBe(await page.getByTestId('signal-light').getAttribute('title'));

  // a session written by the desktop app's entrance, with one sub-agent
  const cwd = join(tmpDir, 'selfcheck-project');
  mkdirSync(cwd);
  const dir = join(app.claudeConfigDir, 'projects', '-selfcheck-project');
  mkdirSync(join(dir, SESSION, 'subagents'), { recursive: true });
  const rec = (extra: Record<string, unknown>): string =>
    `${JSON.stringify({ sessionId: SESSION, cwd, version: '2.1.0', entrypoint: 'claude-desktop', uuid: `u-${Math.random()}`, timestamp: new Date().toISOString(), ...extra })}\n`;
  writeFileSync(join(dir, `${SESSION}.jsonl`), rec({ type: 'user', message: { role: 'user', content: PROMPT } }));
  writeFileSync(
    join(dir, SESSION, 'subagents', 'agent-a1.jsonl'),
    rec({ type: 'user', isSidechain: true, agentId: 'a1', message: { role: 'user', content: 'Placeholder sub-agent task' } })
  );
  await expect.poll(async () => (await agentsOf(page)).some((a) => a.id === SESSION), { timeout: 15_000 }).toBe(true);

  // precise mode over http: one prompt (source sdk), one permission wait, one bad token
  const status = await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.hooksInstall());
  expect(status).toMatchObject({ installed: true, serverRunning: true, transport: 'http' });
  const installed = JSON.parse(readFileSync(join(app.claudeConfigDir, 'settings.json'), 'utf8')) as {
    hooks: Record<string, Array<{ hooks: Array<{ url?: string }> }>>;
  };
  const url = installed.hooks.SessionStart?.[0]?.hooks[0]?.url ?? '';
  expect(url).toMatch(/\/hooks\//);
  const base = { session_id: SESSION, transcript_path: join(dir, `${SESSION}.jsonl`), cwd };
  expect((await postJson(url, { ...base, hook_event_name: 'UserPromptSubmit', permission_mode: 'default', prompt: PROMPT, source: 'sdk' })).status).toBe(200);
  expect(
    (await postJson(url, { ...base, hook_event_name: 'Notification', message: 'Claude needs your permission to use Bash', notification_type: 'permission_prompt' })).status
  ).toBe(200);
  expect((await postJson(url.replace(/\/hooks\/.*$/, '/hooks/not-the-token'), { ...base, hook_event_name: 'Stop' })).status).toBe(404);

  // "重新检查": everything green, the counts are what was sent
  await expect
    .poll(
      async () => {
        await page.getByTestId('selfcheck-refresh').click();
        await expect(page.getByTestId('selfcheck-refresh')).toBeEnabled();
        return lights(page);
      },
      { timeout: 15_000 }
    )
    .toEqual({ sessions: 'green', entrypoints: 'green', live: 'green', waiting: 'green' });
  await expect(page.getByTestId('selfcheck-signal')).toHaveAttribute('data-level', 'precise');
  await expect(page.getByTestId('signal-light')).toHaveAttribute('data-level', 'precise');
  expect(await page.getByTestId('selfcheck-signal').textContent()).toBe(await page.getByTestId('signal-light').getAttribute('title'));
  const since = page.getByTestId('selfcheck-since-start');
  await expect(since).toHaveAttribute('data-events', '2');
  await expect(since).toHaveAttribute('data-rejected', '1');
  await expect(since).toContainText('UserPromptSubmit 1');
  await expect(since).toContainText('Notification 1');
  await expect(since).toContainText('bad-token 1');
  await expect(page.getByTestId('selfcheck-7d')).toHaveAttribute('data-events', '2');
  const row = page.getByTestId('selfcheck-sessions').locator('tr[data-entrypoint="claude-desktop"]').first();
  await expect(row).toContainText('claude-desktop');
  await expect(row.locator('td').nth(1)).toHaveText('1');
  await expect(row.locator('td').nth(2)).toHaveText('1');
  await expect(page.getByTestId('selfcheck-prompts')).toContainText('claude-desktop');
  await expect(page.getByTestId('selfcheck-prompts')).toContainText('sdk 1');
  await expect(page.getByTestId('selfcheck-waiting')).toContainText('claude-desktop');
  await page.getByTestId('selfcheck').scrollIntoViewIfNeeded();
  await shot(page, 'e2e-selfcheck.png');

  // the copied text: same counts, none of the paths, ids or the prompt
  await page.getByTestId('selfcheck-copy').click();
  await expect.poll(async () => app!.electronApp.evaluate(({ clipboard }) => clipboard.readText())).toContain('Agent Office 自检结果');
  const text = await app.electronApp.evaluate(({ clipboard }) => clipboard.readText());
  for (const want of ['分得清入口 = 正常', '收得到“等你”信号 = 正常', 'UserPromptSubmit 1', 'Notification 1', 'bad-token 1', 'claude-desktop', 'sdk 1']) {
    expect(text, want).toContain(want);
  }
  expect(text).toMatch(/收到的事件 2 \(/);
  for (const secret of [tmpDir, SESSION, PROMPT, 'selfcheck-project', 'not-the-token', url]) expect(text, secret).not.toContain(secret);
  const direct = await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.selfCheck!());
  expect(JSON.stringify(direct)).not.toContain(tmpDir);
  expect(JSON.stringify(direct)).not.toContain(SESSION);
  expect(pageErrors).toEqual([]);

  // after a restart: since-start is back to zero, the 7-day counters are kept
  await app.electronApp.close();
  app = await launchApp({ tmpDir });
  const page2 = await app.mainWindow();
  await waitForUi(page2);
  await openSelfCheck(page2);
  await expect(page2.getByTestId('selfcheck-since-start')).toHaveAttribute('data-events', '0');
  await expect(page2.getByTestId('selfcheck-7d')).toHaveAttribute('data-events', '2');
  await expect(page2.getByTestId('selfcheck-7d')).toHaveAttribute('data-rejected', '1');
  expect(await page2.getByTestId('selfcheck-light-waiting').getAttribute('data-state')).toBe('green');
});

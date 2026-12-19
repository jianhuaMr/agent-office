/**
 * (WP9) docs/TRUST.md §4 scenario 4, end to end: while a Claude Code session waits for the user's
 * permission to Edit a file (precise mode: PreToolUse + Notification hooks), the session ends
 * (SessionEnd hook). The agent goes offline at once; lines the transcript still gets afterwards
 * (the CLI flushing) do not bring it back or show it thinking; the feed never says "修改了"; a new
 * prompt in the same session does bring it back. The detail panel offers no way to answer the
 * wait: the office is read-only. Synthetic transcript and hook requests, temp dirs only.
 */
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { FeedItem } from '../../src/shared/types';
import {
  agentLog,
  agentsOf,
  collectPageErrors,
  launchApp,
  postJson,
  recordAgents,
  SCREENSHOT_DIR,
  showRoster,
  statusHistory,
  waitForUi,
  type LaunchedApp,
  type OfficeWindow
} from './helpers';

let app: LaunchedApp | undefined;

test.afterEach(async () => {
  await app?.close();
  app = undefined;
});

const HTTP_HOOKS = { enabled: false, port: 47821, token: '', transport: 'http' as const };
const SESSION = '7a0e5e55-0000-4000-8000-00000000e2e4';

async function recordFeed(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = globalThis as unknown as OfficeWindow & { __feed?: FeedItem[] };
    if (w.__feed) return;
    const feed: FeedItem[] = (w.__feed = []);
    w.office.onFeed((f) => feed.push(f));
  });
}

const feedOf = (page: Page): Promise<FeedItem[]> => page.evaluate(() => (globalThis as unknown as { __feed?: FeedItem[] }).__feed ?? []);

test('session ends while a permission wait is pending: offline at once, late transcript lines do not revive it, no "修改了"', async () => {
  test.setTimeout(60_000);
  app = await launchApp({ settings: { hooks: HTTP_HOOKS } });
  const page = await app.mainWindow();
  const pageErrors = collectPageErrors(page);
  await waitForUi(page);
  await recordAgents(page);
  await recordFeed(page);

  // a terminal session asks to Edit notes.md
  const cwd = join(app.tmpDir, 'work');
  mkdirSync(cwd, { recursive: true });
  const dir = join(app.claudeConfigDir, 'projects', '-e2e-work');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${SESSION}.jsonl`);
  const line = (rec: Record<string, unknown>): void =>
    appendFileSync(file, `${JSON.stringify({ sessionId: SESSION, cwd, version: '2.1.0', entrypoint: 'cli', uuid: `u-${Math.random()}`, timestamp: new Date().toISOString(), ...rec })}\n`);
  const edit = { file_path: join(cwd, 'notes.md'), old_string: 'one', new_string: 'two' };
  line({ type: 'user', message: { role: 'user', content: 'Placeholder task' } });
  line({ type: 'assistant', message: { id: 'msg_1', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_e2e', name: 'Edit', input: edit }] } });
  await expect.poll(async () => (await agentsOf(page)).find((a) => a.id === SESSION)?.status, { timeout: 15_000 }).toBe('working');

  // precise mode over http: the permission prompt is certain
  const status = await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.hooksInstall());
  expect(status).toMatchObject({ installed: true, serverRunning: true, transport: 'http' });
  const installed = JSON.parse(readFileSync(join(app.claudeConfigDir, 'settings.json'), 'utf8')) as {
    hooks: Record<string, Array<{ hooks: Array<{ url?: string }> }>>;
  };
  const url = installed.hooks.SessionStart?.[0]?.hooks[0]?.url ?? '';
  expect(url).toMatch(/\/hooks\//);
  const base = { session_id: SESSION, transcript_path: file, cwd };
  expect((await postJson(url, { ...base, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_use_id: 'toolu_e2e', tool_input: edit })).status).toBe(200);
  expect(
    (await postJson(url, { ...base, hook_event_name: 'Notification', message: 'Claude needs your permission to use Edit', notification_type: 'permission_prompt' })).status
  ).toBe(200);
  await expect
    .poll(async () => (await agentsOf(page)).find((a) => a.id === SESSION)?.waiting)
    .toMatchObject({ reason: 'permission', certain: true });

  // the detail panel says where to answer; it has nothing that would answer for the user
  await (await showRoster(page)).locator(`[data-agent-id="${SESSION}"]`).click();
  const detail = page.getByTestId('agent-detail');
  await expect(detail.locator('.ao-waiting')).toBeVisible();
  await expect(detail.getByRole('button', { name: /批准|拒绝|中断|结束/ })).toHaveCount(0);
  await expect(detail.locator('textarea')).toHaveCount(0);

  // the user ends the session in Claude Code
  expect((await postJson(url, { ...base, hook_event_name: 'SessionEnd', reason: 'prompt_input_exit' })).status).toBe(200);
  await expect.poll(async () => (await agentsOf(page)).find((a) => a.id === SESSION)?.status ?? 'offline').toBe('offline');
  const endedAt = (await agentLog(page)).length;

  // the CLI's transcript still gets a few lines after the end
  line({ type: 'assistant', message: { id: 'msg_late', role: 'assistant', content: [{ type: 'thinking', thinking: 'Placeholder late thought.', signature: 's' }] } });
  line({ type: 'assistant', message: { id: 'msg_late', role: 'assistant', content: [{ type: 'text', text: 'Placeholder late words.' }], stop_reason: 'end_turn' } });

  // give the transcript watcher time to read them: still offline, never working / waiting again
  await page.waitForTimeout(4000);
  const after = statusHistory((await agentLog(page)).slice(endedAt), SESSION);
  expect(after.filter((s) => s !== 'offline'), after.join(' → ')).toEqual([]);
  expect((await agentsOf(page)).find((a) => a.id === SESSION)?.status ?? 'offline').toBe('offline');
  const texts = (await feedOf(page)).filter((f) => f.agentId === SESSION).map((f) => `${f.kind}:${f.params?.activity ?? ''}:${f.text}`);
  expect(texts.filter((t) => t.startsWith('tool:writing')), texts.join('\n')).toEqual([]);
  await expect(page.getByTestId('feed')).not.toContainText('修改了');
  mkdirSync(join(SCREENSHOT_DIR, 'wp9'), { recursive: true });
  await page.screenshot({ path: join(SCREENSHOT_DIR, 'wp9', 'e2e-end-during-permission-wait.png') });

  // a new prompt in that session brings it back
  line({ type: 'user', message: { role: 'user', content: 'Placeholder follow-up' } });
  await expect.poll(async () => (await agentsOf(page)).find((a) => a.id === SESSION)?.status, { timeout: 15_000 }).toBe('working');

  expect(pageErrors).toEqual([]);
});

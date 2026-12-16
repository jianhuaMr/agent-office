/**
 * (WP9) docs/TRUST.md §4 scenario 4, end to end: while an office agent waits for approval of an
 * Edit, the user clicks "结束". The agent goes offline at once; lines the transcript still gets
 * afterwards (the CLI flushing) do not bring it back or show it thinking; the feed never says
 * "修改了"; a new prompt in the same session does bring it back. Scripted SDK, temp dirs only.
 */
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { FeedItem } from '../../src/shared/types';
import { agentLog, agentsOf, collectPageErrors, launchApp, recordAgents, SCREENSHOT_DIR, statusHistory, waitForUi, type LaunchedApp, type OfficeWindow } from './helpers';

let app: LaunchedApp | undefined;
let workDir: string | undefined;

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  if (workDir) rmSync(workDir, { recursive: true, force: true });
  workDir = undefined;
});

async function recordFeed(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = globalThis as unknown as OfficeWindow & { __feed?: FeedItem[] };
    if (w.__feed) return;
    const feed: FeedItem[] = (w.__feed = []);
    w.office.onFeed((f) => feed.push(f));
  });
}

const feedOf = (page: Page): Promise<FeedItem[]> => page.evaluate(() => (globalThis as unknown as { __feed?: FeedItem[] }).__feed ?? []);

test('stop while an approval is pending: offline at once, late transcript lines do not revive it, no "修改了"', async () => {
  test.setTimeout(60_000);
  workDir = mkdtempSync(join(tmpdir(), 'agent-office-e2e-work-'));
  app = await launchApp({ env: { AGENT_OFFICE_E2E_PICK_DIR: workDir } });
  const page = await app.mainWindow();
  const pageErrors = collectPageErrors(page);
  await waitForUi(page);
  await recordAgents(page);
  await recordFeed(page);

  // dispatch: the scripted SDK asks to Edit notes.md and waits for approval
  await page.getByTestId('open-dispatch').click();
  const dialog = page.getByTestId('dispatch-dialog');
  await dialog.locator('#ao-dispatch-prompt').fill('Tidy the notes [edit]');
  await dialog.getByRole('button', { name: '选择…' }).click();
  await expect(dialog.locator('#ao-dispatch-cwd')).toHaveValue(workDir);
  await page.getByTestId('dispatch-submit').click();
  await expect(dialog).toBeHidden();

  await expect.poll(async () => (await agentsOf(page)).filter((a) => a.origin === 'office').length).toBe(1);
  const id = (await agentsOf(page)).find((a) => a.origin === 'office')?.id ?? '';
  await expect(page.getByTestId('approval-pinned').getByTestId('approval')).toBeVisible({ timeout: 15_000 });
  await expect
    .poll(async () => (await agentsOf(page)).find((a) => a.id === id)?.waiting)
    .toMatchObject({ reason: 'permission', certain: true });

  // "结束" (two clicks: arm, confirm)
  const detail = page.getByTestId('agent-detail');
  await detail.getByRole('button', { name: '结束' }).click();
  await detail.getByRole('button', { name: '再点一次结束会话' }).click();
  await expect.poll(async () => (await agentsOf(page)).find((a) => a.id === id)?.status ?? 'offline').toBe('offline');
  const stoppedAt = (await agentLog(page)).length;

  // the CLI's transcript still gets a few lines after the end
  const dir = join(app.claudeConfigDir, 'projects', '-e2e-work');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${id}.jsonl`);
  const line = (rec: Record<string, unknown>): void =>
    appendFileSync(file, `${JSON.stringify({ sessionId: id, cwd: workDir, version: '2.1.0', entrypoint: 'sdk-ts', uuid: `late-${Math.random()}`, timestamp: new Date().toISOString(), ...rec })}\n`);
  line({ type: 'assistant', message: { id: 'msg_late', role: 'assistant', content: [{ type: 'thinking', thinking: 'Placeholder late thought.', signature: 's' }] } });
  line({ type: 'assistant', message: { id: 'msg_late', role: 'assistant', content: [{ type: 'text', text: 'Placeholder late words.' }], stop_reason: 'end_turn' } });

  // give the transcript watcher time to read them: still offline, never working / waiting again
  await page.waitForTimeout(4000);
  const after = statusHistory((await agentLog(page)).slice(stoppedAt), id);
  expect(after.filter((s) => s !== 'offline'), after.join(' → ')).toEqual([]);
  expect((await agentsOf(page)).find((a) => a.id === id)?.status ?? 'offline').toBe('offline');
  const texts = (await feedOf(page)).filter((f) => f.agentId === id).map((f) => `${f.kind}:${f.params?.activity ?? ''}:${f.text}`);
  expect(texts.filter((t) => t.startsWith('tool:writing')), texts.join('\n')).toEqual([]);
  await expect(page.getByTestId('feed')).not.toContainText('修改了');
  mkdirSync(join(SCREENSHOT_DIR, 'wp9'), { recursive: true });
  await page.screenshot({ path: join(SCREENSHOT_DIR, 'wp9', 'e2e-stop-during-approval.png') });

  // a new prompt in that session brings it back
  line({ type: 'user', message: { role: 'user', content: 'Placeholder follow-up' } });
  await expect.poll(async () => (await agentsOf(page)).find((a) => a.id === id)?.status, { timeout: 15_000 }).toBe('working');

  expect(pageErrors).toEqual([]);
});

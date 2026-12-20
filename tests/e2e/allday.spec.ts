/**
 * (v0.3.0) All day without clicking: the empty office is one quiet line at the top (no card),
 * 【今天】 lists what happened, a finished turn does not notify by default, a certain wait
 * notifies once, and do-not-disturb holds notifications and ends with one summary.
 * Synthetic transcripts and hook requests, temp dirs only. Notifications are read from the
 * E2E record (`__aoNotified`): tests cannot read the OS notification centre.
 */
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { FeedItem } from '../../src/shared/types';
import { agentsOf, collectPageErrors, launchApp, openPanelIfDrawer, postJson, waitForUi, type LaunchedApp, type OfficeWindow } from './helpers';

let app: LaunchedApp | undefined;

test.afterEach(async () => {
  await app?.close();
  app = undefined;
});

const SHOTS = process.env.AO_P2_SHOTS;

async function notified(a: LaunchedApp): Promise<Array<{ title: string; body: string }>> {
  return a.electronApp.evaluate(() => [...((globalThis as unknown as { __aoNotified?: Array<{ title: string; body: string }> }).__aoNotified ?? [])]);
}

async function recordFeed(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = globalThis as unknown as OfficeWindow & { __feed?: FeedItem[] };
    if (w.__feed) return;
    const feed: FeedItem[] = (w.__feed = []);
    w.office.onFeed((f) => feed.push(f));
  });
}
const feedOf = (page: Page): Promise<FeedItem[]> => page.evaluate(() => (globalThis as unknown as { __feed?: FeedItem[] }).__feed ?? []);

async function setDnd(a: LaunchedApp, active: boolean): Promise<void> {
  await a.electronApp.evaluate((_e, on) => {
    const set = (globalThis as unknown as { __aoSetMeState: (s: unknown) => void }).__aoSetMeState;
    set({ present: true, dnd: { active: on, until: null, source: on ? 'manual' : null } });
  }, active);
}

/** Precise mode over http (the hooks go into the temp config dir); the hook URL. */
async function installHooks(page: Page, a: LaunchedApp): Promise<string> {
  const status = await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.hooksInstall());
  expect(status).toMatchObject({ installed: true, serverRunning: true, transport: 'http' });
  const installed = JSON.parse(readFileSync(join(a.claudeConfigDir, 'settings.json'), 'utf8')) as {
    hooks: Record<string, Array<{ hooks: Array<{ url?: string }> }>>;
  };
  const url = installed.hooks.SessionStart?.[0]?.hooks[0]?.url ?? '';
  expect(url).toMatch(/\/hooks\//);
  return url;
}

/** A session that certainly waits for permission to run a command (hooks only). */
async function certainWait(url: string, sessionId: string, cwd: string): Promise<void> {
  const base = { session_id: sessionId, transcript_path: join(cwd, `${sessionId}.jsonl`), cwd };
  const events = [
    { ...base, hook_event_name: 'SessionStart', source: 'startup', model: 'claude-sonnet-4-5' },
    { ...base, hook_event_name: 'UserPromptSubmit', permission_mode: 'default', prompt: 'Placeholder task' },
    { ...base, hook_event_name: 'PreToolUse', permission_mode: 'default', tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_use_id: `toolu_${sessionId.slice(0, 8)}` },
    { ...base, hook_event_name: 'Notification', message: 'Claude needs your permission to use Bash', notification_type: 'permission_prompt' }
  ];
  for (const body of events) expect((await postJson(url, body)).status).toBe(200);
}

test('empty office: one quiet line at the top, no card, nothing to click; 【今天】 is empty', async () => {
  app = await launchApp();
  const page = await app.mainWindow();
  const pageErrors = collectPageErrors(page);
  await waitForUi(page);
  const strip = page.getByTestId('empty-office');
  await expect(strip).toBeVisible();
  await expect(strip).toHaveText('还没有会话 · 你在 Claude 里开始工作，同事就会坐回位子');
  await expect(strip).toHaveClass(/ao-empty-strip/);
  await expect(page.locator('.ao-empty-card')).toHaveCount(0);
  await expect(strip.locator('button, a')).toHaveCount(0);
  // a line at the top edge, not a layer over the office
  const office = await page.getByTestId('office').boundingBox();
  const box = await strip.boundingBox();
  expect(office && box).toBeTruthy();
  expect(box!.height).toBeLessThan(40);
  expect(Math.abs(box!.y - office!.y)).toBeLessThan(2);
  const g = (el: unknown): string =>
    (globalThis as unknown as { getComputedStyle(e: unknown): { pointerEvents: string } }).getComputedStyle(el).pointerEvents;
  expect(await strip.evaluate(g)).toBe('none');
  await openPanelIfDrawer(page);
  const panel = page.getByTestId('side-panel');
  await expect(panel.locator('.ao-panel-title')).toHaveText('同事');
  await expect(panel.getByRole('searchbox', { name: '搜索同事、项目或动作', exact: true })).toHaveAttribute('placeholder', '搜索同事、项目或动作');
  await expect(page.getByTestId('today-empty')).toBeVisible();
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'empty-office.png') });
  expect(pageErrors).toEqual([]);
});

test('a finished turn does not notify by default (it does when switched on); 【今天】 lists the handover', async () => {
  test.setTimeout(90_000);
  app = await launchApp();
  const page = await app.mainWindow();
  const pageErrors = collectPageErrors(page);
  await waitForUi(page);
  await recordFeed(page);
  expect((await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.getSettings())).notifications).toEqual({ waiting: true, finished: false });
  // the main window out of the way: a focused main window would suppress the notification anyway
  await app.electronApp.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) w.blur();
  });

  const session = '7a0e5e55-0000-4000-8000-00000000a11d';
  const cwd = join(app.tmpDir, 'work');
  mkdirSync(cwd, { recursive: true });
  const dir = join(app.claudeConfigDir, 'projects', '-e2e-work');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${session}.jsonl`);
  let n = 0;
  const line = (rec: Record<string, unknown>, at = Date.now()): void =>
    appendFileSync(file, `${JSON.stringify({ sessionId: session, cwd, version: '2.1.0', entrypoint: 'cli', uuid: `u-${(n += 1)}`, timestamp: new Date(at).toISOString(), ...rec })}\n`);
  /** one turn of about 45 s (the prompt's timestamp lies in the past), ending normally */
  const turn = async (k: number): Promise<void> => {
    const finishedBefore = (await feedOf(page)).filter((f) => f.kind === 'finished').length;
    line({ type: 'user', message: { role: 'user', content: `Placeholder task ${k}` } }, Date.now() - 45_000);
    line({ type: 'assistant', message: { id: `msg_${k}`, role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] } });
    line({ type: 'system', subtype: 'stop_hook_summary', hookCount: 0, hookInfos: [], hookErrors: [], preventedContinuation: false, stopReason: '', hasOutput: false, level: 'suggestion' });
    await expect
      .poll(async () => (await feedOf(page)).filter((f) => f.kind === 'finished' && f.agentId === session).length, { timeout: 20_000 })
      .toBeGreaterThan(finishedBefore);
  };

  await turn(1);
  const fin = (await feedOf(page)).filter((f) => f.kind === 'finished');
  expect(Number(fin.at(-1)?.params?.durationSec)).toBeGreaterThanOrEqual(30);
  // give a late notification every chance to show up
  await expect.poll(async () => (await agentsOf(page)).find((a) => a.id === session)?.status, { timeout: 10_000 }).not.toBe('working');
  expect(await notified(app)).toEqual([]);

  // 【今天】 (nobody selected) names the handover
  await openPanelIfDrawer(page);
  const rows = page.getByTestId('today-rows');
  await expect(rows).toContainText('你交代给');
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'today.png') });

  // switched on, the same kind of turn notifies once
  await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.updateSettings({ notifications: { finished: true } }));
  await turn(2);
  await expect.poll(async () => (await notified(app!)).length, { timeout: 10_000 }).toBe(1);
  expect((await notified(app))[0]?.title).toMatch(/完成了工作$/);
  expect(pageErrors).toEqual([]);
});

test('a certain wait notifies once; do-not-disturb holds the next one and ends with one summary', async () => {
  test.setTimeout(90_000);
  app = await launchApp({ settings: { hooks: { enabled: false, port: 47821, token: '', transport: 'http' } } });
  const page = await app.mainWindow();
  const pageErrors = collectPageErrors(page);
  await waitForUi(page);
  const url = await installHooks(page, app);
  const cwd = join(app.tmpDir, 'hooked');
  mkdirSync(cwd, { recursive: true });

  const first = '7a0e5e55-0000-4000-8000-0000000d0001';
  await certainWait(url, first, cwd);
  await expect
    .poll(async () => (await agentsOf(page)).find((a) => a.id === first)?.waiting?.certain, { timeout: 15_000 })
    .toBe(true);
  await expect.poll(async () => (await notified(app!)).length, { timeout: 10_000 }).toBe(1);
  expect((await notified(app))[0]).toMatchObject({ title: expect.stringMatching(/需要你$/), body: '请求授权：Bash' });

  // do-not-disturb on: a second certain wait is held
  await setDnd(app, true);
  const second = '7a0e5e55-0000-4000-8000-0000000d0002';
  await certainWait(url, second, cwd);
  await expect
    .poll(async () => (await agentsOf(page)).find((a) => a.id === second)?.waiting?.certain, { timeout: 15_000 })
    .toBe(true);
  // past the per-notification coalescing window: still nothing new
  await page.waitForTimeout(4_000);
  expect(await notified(app)).toHaveLength(1);

  // off: one summary with the away digest's numbers (both colleagues wait now)
  await setDnd(app, false);
  await expect.poll(async () => (await notified(app!)).length, { timeout: 10_000 }).toBe(2);
  expect((await notified(app))[1]).toEqual({ title: '勿扰已结束', body: '勿扰期间：等你 2 · 完成 0' });
  await page.waitForTimeout(4_000); // the held one is not delivered afterwards
  expect(await notified(app)).toHaveLength(2);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'waiting-today.png') });
  expect(pageErrors).toEqual([]);
});

/**
 * Dispatch through the UI with the scripted SDK (E2E mode never starts Claude Code): fill the
 * dialog, pick the folder, submit → the new agent is selected; its tool call waits for approval
 * (pinned card, reachable at the minimum window size); approve → done; a follow-up from the
 * composer runs a second turn.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import {
  agentLog,
  agentsOf,
  collectPageErrors,
  launchApp,
  recordAgents,
  setWindowSize,
  shot,
  statusHistory,
  waitForUi,
  type LaunchedApp
} from './helpers';

let app: LaunchedApp | undefined;
let workDir: string | undefined;

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  if (workDir) rmSync(workDir, { recursive: true, force: true });
  workDir = undefined;
});

test('dispatch from the UI: approval card, approve, done, follow-up turn', async () => {
  workDir = mkdtempSync(join(tmpdir(), 'agent-office-e2e-work-'));
  app = await launchApp({ env: { AGENT_OFFICE_E2E_PICK_DIR: workDir } });
  const page = await app.mainWindow();
  const pageErrors = collectPageErrors(page);
  await waitForUi(page);
  await setWindowSize(app, page, 960, 600); // the minimum window size
  await recordAgents(page);

  // fill the dispatch dialog
  await page.getByTestId('open-dispatch').click();
  const dialog = page.getByTestId('dispatch-dialog');
  await expect(dialog).toBeVisible();
  const prompt = 'Check the build [tool] and report back';
  await dialog.locator('#ao-dispatch-prompt').fill(prompt);
  await dialog.getByRole('button', { name: '选择…' }).click();
  await expect(dialog.locator('#ao-dispatch-cwd')).toHaveValue(workDir);
  await page.getByTestId('dispatch-submit').click();
  await expect(dialog).toBeHidden();

  // the new office agent is selected; its tool call waits for approval in the pinned card
  await expect.poll(async () => (await agentsOf(page)).filter((a) => a.origin === 'office').length).toBe(1);
  const agent = (await agentsOf(page)).find((a) => a.origin === 'office');
  const id = agent?.id ?? '';
  expect(agent?.project.cwd).toBe(workDir);
  const detail = page.getByTestId('agent-detail');
  await expect(detail).toBeVisible();
  await expect(page.getByTestId('agent-list').locator(`[data-agent-id="${id}"]`)).toHaveClass(/is-selected/);
  const approval = page.getByTestId('approval-pinned').getByTestId('approval');
  await expect(approval).toBeVisible({ timeout: 15_000 });
  const approve = page.getByTestId('approve');
  await expect(approve).toBeInViewport({ ratio: 1 }); // no scrolling needed at 960×600
  await expect
    .poll(async () => (await agentsOf(page)).find((a) => a.id === id)?.waiting)
    .toMatchObject({ reason: 'permission', certain: true });
  // narrow layout: the detail is an overlay drawer; let its slide-in finish before the screenshot
  await page
    .locator('.ao-panel.is-drawer')
    .evaluate((el) => Promise.all((el as unknown as { getAnimations(): Array<{ finished: Promise<unknown> }> }).getAnimations().map((a) => a.finished)));
  await shot(page, 'e2e-dispatch-approval.png');

  // approve → the turn finishes
  await approve.click();
  await expect(approval).toBeHidden();
  await expect
    .poll(async () => {
      const a = (await agentsOf(page)).find((x) => x.id === id);
      return a && { status: a.status, turns: a.counters.turns, lastText: a.lastText };
    })
    .toEqual({ status: 'done', turns: 1, lastText: `Scripted reply to: ${prompt}` });

  // follow-up from the composer → second turn ("[slow]": the scripted SDK thinks for 1.5 s,
  // so "working" outlasts the ≤ 10 Hz agent-update throttle and shows up in the history)
  const followUp = 'Now update the changelog [slow]';
  await page.getByTestId('composer').locator('textarea').fill(followUp);
  await page.getByTestId('composer-send').click();
  await expect
    .poll(async () => {
      const a = (await agentsOf(page)).find((x) => x.id === id);
      return a && { status: a.status, turns: a.counters.turns, lastText: a.lastText };
    })
    .toEqual({ status: 'done', turns: 2, lastText: `Scripted reply to: ${followUp}` });
  await expect(detail).toContainText(`Scripted reply to: ${followUp}`);

  // waiting (approval) → done → working (follow-up) → done
  const history = statusHistory(await agentLog(page), id);
  const waiting = history.indexOf('waiting');
  const firstDone = history.indexOf('done', waiting);
  const working = history.indexOf('working', firstDone);
  expect(waiting, history.join(' → ')).toBeGreaterThanOrEqual(0);
  expect(firstDone, history.join(' → ')).toBeGreaterThan(waiting);
  expect(working, history.join(' → ')).toBeGreaterThan(firstDone);
  expect(history.lastIndexOf('done'), history.join(' → ')).toBeGreaterThan(working);

  expect(pageErrors).toEqual([]);
});

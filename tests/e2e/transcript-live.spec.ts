/**
 * Automatic mode: transcripts written "live" (fixtures replayed with fresh timestamps into the
 * temp CLAUDE_CONFIG_DIR) become agents — main agents work and finish, todos show up, a
 * subagent appears under its parent and leaves the office after its last turn.
 */
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import {
  FIXTURES,
  agentLog,
  agentsOf,
  collectPageErrors,
  launchApp,
  recordAgents,
  replay,
  shot,
  showRoster,
  statusHistory,
  waitForUi,
  type LaunchedApp
} from './helpers';

const BASIC = '11111111-1111-4111-8111-111111111111';
const LEAD = '22222222-2222-4222-8222-222222222222';
const SUB = `${LEAD}/a1b2c3d4e5f6a7b8c`;

let app: LaunchedApp | undefined;

test.afterEach(async () => {
  await app?.close();
  app = undefined;
});

/** `seq` contains `a` and, later, `b`. */
function hasTransition(seq: string[], a: string, b: string): boolean {
  const i = seq.indexOf(a);
  return i >= 0 && seq.indexOf(b, i + 1) > i;
}

test('replayed transcripts become live agents: work → done, todos, subagent comes and goes', async () => {
  test.setTimeout(90_000);
  app = await launchApp();
  const page = await app.mainWindow();
  const pageErrors = collectPageErrors(page);
  await waitForUi(page);
  await recordAgents(page);

  const pace = ['--speed', '4', '--max-gap', '1.5'];
  const replays = Promise.all([
    replay(app, join(FIXTURES, 'basic-cli.jsonl'), pace),
    replay(app, join(FIXTURES, 'todo-and-subagent', `${LEAD}.jsonl`), pace)
  ]);

  // both sessions appear (main process + agent list)
  await expect
    .poll(async () => (await agentsOf(page)).map((a) => a.id), { timeout: 15_000 })
    .toEqual(expect.arrayContaining([BASIC, LEAD]));
  const list = await showRoster(page); // a drawer on a narrow window (small display)
  await expect(list.locator(`[data-agent-id="${BASIC}"]`)).toBeVisible();
  await expect(list.locator(`[data-agent-id="${LEAD}"]`)).toBeVisible();

  // the subagent appears with its parent, as a child row
  await expect
    .poll(async () => (await agentsOf(page)).find((a) => a.id === SUB)?.parentId, { timeout: 15_000 })
    .toBe(LEAD);
  const subRow = list.locator(`[data-agent-id="${SUB}"]`);
  await expect(subRow).toBeVisible();
  await expect(subRow).toHaveClass(/is-child/);

  // the lead's todo list arrives
  await expect.poll(async () => (await agentsOf(page)).find((a) => a.id === LEAD)?.todos?.length ?? 0).toBeGreaterThan(0);

  await list.locator(`[data-agent-id="${LEAD}"]`).click();
  await expect(page.getByTestId('agent-detail')).toBeVisible();
  await shot(page, 'e2e-transcript.png');

  await replays;

  // both main agents went working → done (the basic session then starts a second, interrupted turn)
  await expect.poll(async () => hasTransition(statusHistory(await agentLog(page), LEAD), 'working', 'done')).toBe(true);
  await expect.poll(async () => hasTransition(statusHistory(await agentLog(page), BASIC), 'working', 'done')).toBe(true);
  const lead = (await agentsOf(page)).find((a) => a.id === LEAD);
  expect(lead?.kind).toBe('main');
  expect(lead?.origin).toBe('cli');
  expect(lead?.counters.turns).toBeGreaterThanOrEqual(1);

  // the subagent leaves the office ~15 s after its final turn
  await expect.poll(async () => (await agentsOf(page)).find((a) => a.id === SUB)?.status ?? 'gone', { timeout: 40_000 }).toMatch(/offline|gone/);
  expect(statusHistory(await agentLog(page), SUB)).toContain('working');

  expect(pageErrors).toEqual([]);
});

/**
 * (v0.2.0 UI lane: WP10 / WP12) Deliveries and staff in the real app, on the demo office (demo
 * agents only, demo:// files that are never opened; synthetic paths under /work):
 *  - selecting a person does not open their delivery; 查看成果 does, and acknowledges it
 *  - renaming a person in the profile renames them in the office and in the list
 *  - a wardrobe change is saved to the directory
 *  - moving a department on the 2×2 map swaps the two areas
 *  - the dispatch dialog says who would take the task (no name field any more)
 */
import { expect, test, type Page } from '@playwright/test';
import type { StaffDirectory } from '../../src/shared/staff';
import { agentsOf, collectPageErrors, launchApp, showRoster, waitForUi, type LaunchedApp, type OfficeWindow } from './helpers';

let app: LaunchedApp | undefined;

test.afterEach(async () => {
  await app?.close();
  app = undefined;
});

const FINANCE = '/work/finance-reports';

async function staffOf(page: Page): Promise<StaffDirectory> {
  return page.evaluate(() => (globalThis as unknown as OfficeWindow).office.getStaff());
}

async function startDemo(): Promise<Page> {
  app = await launchApp({ settings: { dispatch: { model: 'default', permissionMode: 'default', recentCwds: [FINANCE], roleId: 'fullstack' } } });
  const page = await app.mainWindow();
  await waitForUi(page);
  await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.updateSettings({ demoMode: 'on' }));
  await expect.poll(async () => (await agentsOf(page)).filter((a) => a.origin === 'demo').length, { timeout: 10_000 }).toBeGreaterThanOrEqual(5);
  await expect.poll(async () => (await staffOf(page)).staff.some((s) => s.presentAgentId), { timeout: 10_000 }).toBe(true);
  return page;
}

test('selecting a person keeps the delivery unseen; 查看成果 opens the card and acknowledges it', async () => {
  const page = await startDemo();
  const errors = collectPageErrors(page);
  await expect.poll(async () => (await agentsOf(page)).some((a) => a.origin === 'demo' && a.delivery), { timeout: 10_000 }).toBe(true);
  const holder = (await agentsOf(page)).find((a) => a.origin === 'demo' && a.delivery)!;

  // a click on the person only selects; the detail panel's 查看成果 opens the card (OFFICE.md §2.5)
  await (await showRoster(page)).locator(`[data-agent-id="${holder.id}"]`).click();
  const card = page.getByTestId('delivery-card');
  await expect(page.getByTestId('detail-delivery')).toBeVisible();
  await expect(card).toHaveCount(0);
  expect((await agentsOf(page)).find((a) => a.id === holder.id)?.delivery?.at).toBe(holder.delivery!.at);
  await page.getByTestId('detail-delivery-open').click();
  await expect(card).toBeVisible();
  await expect(page.getByTestId('delivery-title')).toContainText(/完成|留了/);
  await expect.poll(async () => (await agentsOf(page)).find((a) => a.id === holder.id)?.delivery, { timeout: 5_000 }).toBeUndefined();
  // still open after the acknowledgement: the files can be opened from it
  await expect(card).toBeVisible();
  const files = page.getByTestId('delivery-file');
  if ((await files.count()) > 0) await expect(page.getByTestId('delivery-demo-hint')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('renaming a person in the profile renames them in the office and the list', async () => {
  const page = await startDemo();
  const dir = await staffOf(page);
  const person = dir.staff.find((s) => s.kind === 'staff' && s.presentAgentId)!;
  const agentId = person.presentAgentId!;
  const list = await showRoster(page); // a drawer on a narrow window (small display); it stays open

  await page.getByTestId('open-team').click();
  await page.locator(`[data-testid="team-person"][data-staff-id="${person.id}"]`).click();
  await expect(page.getByTestId('profile-name')).toHaveText(person.name);
  await page.getByTestId('profile-rename').click();
  await page.getByTestId('profile-name-input').fill('小新');
  await page.getByTestId('profile-name-input').press('Enter');

  await expect(page.getByTestId('profile-name')).toHaveText('小新');
  await expect.poll(async () => (await agentsOf(page)).find((a) => a.id === agentId)?.displayName, { timeout: 5_000 }).toBe('小新');
  await expect(list.locator(`[data-agent-id="${agentId}"] .ao-row-name`)).toHaveText('小新');
});

test('a wardrobe change is saved to the directory', async () => {
  const page = await startDemo();
  const person = (await staffOf(page)).staff.find((s) => s.kind === 'staff' && !s.appearance)!;
  await page.getByTestId('open-team').click();
  await page.locator(`[data-testid="team-person"][data-staff-id="${person.id}"]`).click();
  await page.getByTestId('open-wardrobe').click();
  await page.getByTestId('wardrobe-next-hairStyle').click();
  await page.getByTestId('wardrobe-next-shirt').click();
  await page.getByTestId('wardrobe-save').click();
  await expect(page.getByTestId('wardrobe')).toHaveCount(0);
  await expect
    .poll(async () => (await staffOf(page)).staff.find((s) => s.id === person.id)?.appearance, { timeout: 5_000 })
    .toMatchObject({ hairStyle: expect.any(String), shirt: 0 });
});

test('moving a department on the map swaps the two areas', async () => {
  const page = await startDemo();
  const dir = await staffOf(page);
  const fin = dir.departments.find((d) => d.cwd === FINANCE)!;
  const target = fin.area === 3 ? 0 : 3;
  const holder = dir.departments.find((d) => d.area === target);

  await page.getByTestId('open-team').click();
  await page.locator(`[data-testid="team-dept"][data-department-id="${fin.id}"] [data-testid="team-dept-open"]`).click();
  await page.getByTestId(`dept-cell-${target}`).click();
  await expect.poll(async () => (await staffOf(page)).departments.find((d) => d.id === fin.id)?.area, { timeout: 5_000 }).toBe(target);
  if (holder) expect((await staffOf(page)).departments.find((d) => d.id === holder.id)?.area).toBe(fin.area);
});

test('the dispatch dialog previews who takes the task', async () => {
  const page = await startDemo();
  await page.getByTestId('open-dispatch').click();
  await expect(page.locator('#ao-dispatch-name')).toHaveCount(0);
  await expect(page.getByTestId('dispatch-preview')).toContainText(/接手|招聘/, { timeout: 5_000 });
});

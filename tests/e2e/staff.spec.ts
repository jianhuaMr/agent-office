/**
 * (WP12) Staff directory smoke: a session is bound to a person on first launch (migration), the
 * directory is served over IPC, and after quitting and relaunching with the same userData the
 * same session is still the same person (staff.json). Synthetic transcript and paths only.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { BASE_SETTINGS, launchApp, waitForUi, type LaunchedApp, type OfficeWindow } from './helpers';

const SID = '0e2e5aff-0000-4000-8000-000000000001';
const CWD = '/work/demo-ledger';

let first: LaunchedApp | undefined;
let app: LaunchedApp | undefined;
let root: string | undefined;

test.afterEach(async () => {
  await first?.close();
  await app?.close();
  if (root) rmSync(root, { recursive: true, force: true });
  first = app = root = undefined;
});

function seedSession(claudeConfigDir: string): void {
  const dir = join(claudeConfigDir, 'projects', '-work-demo-ledger');
  mkdirSync(dir, { recursive: true });
  const line = {
    type: 'user',
    sessionId: SID,
    cwd: CWD,
    uuid: 'u-0001',
    timestamp: new Date().toISOString(),
    version: '2.1.347',
    message: { role: 'user', content: 'placeholder task' }
  };
  writeFileSync(join(dir, `${SID}.jsonl`), JSON.stringify(line) + '\n');
}

test('a session stays the same person across a restart', async () => {
  test.setTimeout(90_000);
  // seeded before the first launch, so the session is replayed and bound by the migration
  root = mkdtempSync(join(tmpdir(), 'agent-office-e2e-'));
  mkdirSync(join(root, 'userData'), { recursive: true });
  writeFileSync(join(root, 'userData', 'settings.json'), JSON.stringify(BASE_SETTINGS, null, 2));
  seedSession(join(root, 'claude'));
  first = await launchApp({ tmpDir: root, keepTmp: true });
  const page = await first.mainWindow();
  await waitForUi(page);

  const office = (p: typeof page) => ({
    staff: () => p.evaluate(() => (globalThis as unknown as OfficeWindow).office.getStaff()),
    agent: () =>
      p.evaluate(async (sid) => {
        const st = await (globalThis as unknown as OfficeWindow).office.getInitialState();
        const a = st.agents.full?.find((x) => x.id === sid);
        return a ? { staffId: a.staffId, departmentId: a.departmentId, displayName: a.displayName, avatarSeed: a.avatarSeed } : undefined;
      }, SID)
  });

  // the transcript may be picked up after the window opened: wait until it is bound
  await expect.poll(async () => (await office(page).agent())?.staffId ?? null, { timeout: 20_000 }).not.toBeNull();
  const before = (await office(page).agent())!;
  const dir = await office(page).staff();
  expect(dir.departments.map((d) => d.name)).toEqual(['demo-ledger']);
  expect(dir.departments[0]?.id).toBe(before.departmentId);
  expect(dir.staff).toHaveLength(1);
  expect(dir.staff[0]).toMatchObject({ id: before.staffId, name: before.displayName, departmentId: before.departmentId });
  expect(dir.recordingSince).toBeGreaterThan(0);

  const tmpDir = first.tmpDir;
  const userDataDir = first.userDataDir;
  await first.electronApp.close(); // quit (temp dir kept; staff.json flushed on exit)
  first = undefined;
  const file = join(userDataDir, 'staff.json');
  expect(existsSync(file)).toBe(true);
  const saved = JSON.parse(readFileSync(file, 'utf8')) as { version: number; bindings: Record<string, { staffId: string }> };
  expect(saved.version).toBe(1);
  expect(saved.bindings[SID]?.staffId).toBe(before.staffId);

  app = await launchApp({ tmpDir });
  const page2 = await app.mainWindow();
  await waitForUi(page2);
  await expect.poll(async () => (await office(page2).agent())?.staffId ?? null, { timeout: 20_000 }).toBe(before.staffId);
  expect(await office(page2).agent()).toEqual(before);
  const dir2 = await office(page2).staff();
  expect(dir2.staff.map((p) => p.id)).toEqual([before.staffId]);
  expect(dir2.recordingSince).toBe(dir.recordingSince);
});

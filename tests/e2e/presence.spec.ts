/**
 * (v0.3.0) docs/OFFICE.md §8.1, end to end: a person of the team is in the office with or without
 * a session. A synthetic session is bound to a person (bind), works at that person's desk, ends
 * (SessionEnd hook: unbind) — the person stays in the office, grey, with the same desk — and a
 * new prompt in that session brings the same person back to the same desk. Checked on the
 * engine's debug state (who is where), not on pixels. Synthetic transcript and hook requests,
 * temp dirs only.
 */
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { agentsOf, collectPageErrors, launchApp, postJson, waitForUi, type LaunchedApp, type OfficeWindow } from './helpers';

let app: LaunchedApp | undefined;

test.afterEach(async () => {
  await app?.close();
  app = undefined;
});

const HTTP_HOOKS = { enabled: false, port: 47823, token: '', transport: 'http' as const };
const SESSION = '7a0e5e55-0000-4000-8000-00000000e2e8';
const CWD = '/work/demo-presence';

interface Person {
  id: string;
  presence: string;
  staffId: string | null;
  home: string | null;
  spot: string | null;
  atSpot: boolean;
  leaving: boolean;
  hidden: boolean;
}
type E2EWindow = { __aoEngine?: { debugState(): { people: Person[] }; debugSetHour(h: number | null): void } };

/** the people in the office (daytime: the presence rules at 11:00 whatever the clock says) */
function people(page: Page): Promise<Person[]> {
  return page.evaluate(() => {
    const e = (globalThis as unknown as E2EWindow).__aoEngine;
    if (!e) return [];
    e.debugSetHour(11);
    return e.debugState().people;
  });
}

const find = async (page: Page, id: string): Promise<Person | null> => (await people(page)).find((p) => p.id === id) ?? null;

test('bind → work → unbind: the colleague stays in the office and comes back to the same desk', async () => {
  test.setTimeout(90_000);
  app = await launchApp({ settings: { hooks: HTTP_HOOKS } });
  const page = await app.mainWindow();
  const pageErrors = collectPageErrors(page);
  await waitForUi(page);

  // a terminal session starts in a project folder (synthetic path: a temp folder would be the
  // temporary group, whose people have no desk of their own)
  const cwd = CWD;
  const dir = join(app.claudeConfigDir, 'projects', '-work-demo-presence');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${SESSION}.jsonl`);
  const line = (rec: Record<string, unknown>): void =>
    appendFileSync(file, `${JSON.stringify({ sessionId: SESSION, cwd, version: '2.1.0', entrypoint: 'cli', uuid: `u-${Math.random()}`, timestamp: new Date().toISOString(), ...rec })}\n`);
  line({ type: 'user', message: { role: 'user', content: 'Placeholder task' } });
  await expect.poll(async () => (await agentsOf(page)).find((a) => a.id === SESSION)?.status, { timeout: 20_000 }).toBe('working');

  // bind: the session is a person of the team, at that person's desk
  await expect.poll(async () => (await agentsOf(page)).find((a) => a.id === SESSION)?.staffId ?? null, { timeout: 20_000 }).not.toBe(null);
  const staffId = (await agentsOf(page)).find((a) => a.id === SESSION)!.staffId!;
  await expect.poll(async () => (await find(page, SESSION))?.atSpot ?? false, { timeout: 20_000 }).toBe(true);
  const bound = (await find(page, SESSION))!;
  expect(bound.presence).toBe('bound');
  expect(bound.staffId).toBe(staffId);
  expect(bound.home).not.toBe(null);
  expect(bound.spot).toBe(bound.home);
  // nobody else is that person while the session is attached
  expect(await find(page, `staff:${staffId}`)).toBe(null);

  // unbind: the user ends the session in Claude Code
  const status = await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.hooksInstall());
  expect(status).toMatchObject({ installed: true, serverRunning: true, transport: 'http' });
  const installed = JSON.parse(readFileSync(join(app.claudeConfigDir, 'settings.json'), 'utf8')) as {
    hooks: Record<string, Array<{ hooks: Array<{ url?: string }> }>>;
  };
  const url = installed.hooks.SessionStart?.[0]?.hooks[0]?.url ?? '';
  expect(url).toMatch(/\/hooks\//);
  const base = { session_id: SESSION, transcript_path: file, cwd };
  const endedAt = Date.now();
  expect((await postJson(url, { ...base, hook_event_name: 'SessionEnd', reason: 'prompt_input_exit' })).status).toBe(200);
  await expect.poll(async () => (await agentsOf(page)).find((a) => a.id === SESSION)?.status ?? 'offline').toBe('offline');

  // the person stays in the office (no walk to the elevator), without a session, same desk
  await expect.poll(async () => (await find(page, `staff:${staffId}`))?.presence ?? null, { timeout: 15_000 }).toBe('unbound');
  const resident = (await find(page, `staff:${staffId}`))!;
  expect(resident.home).toBe(bound.home);
  expect(resident.leaving).toBe(false);
  expect(resident.hidden).toBe(false);
  expect(await find(page, SESSION)).toBe(null);
  // and settles somewhere in the office (a break spot or the desk), still there
  await expect.poll(async () => (await find(page, `staff:${staffId}`))?.atSpot ?? false, { timeout: 20_000 }).toBe(true);
  expect((await find(page, `staff:${staffId}`))!.leaving).toBe(false);

  // a new prompt in that session: the same person, back at the same desk. (A prompt within the
  // registry's 2 s reorder window of the end may have been typed before it and does not revive the
  // session: write it after that window.)
  const left = endedAt + 3000 - Date.now();
  if (left > 0) await page.waitForTimeout(left);
  line({ type: 'user', message: { role: 'user', content: 'Placeholder follow-up' } });
  await expect.poll(async () => (await agentsOf(page)).find((a) => a.id === SESSION)?.status, { timeout: 20_000 }).toBe('working');
  await expect
    .poll(
      async () => {
        const p = await find(page, SESSION);
        return p ? { presence: p.presence, home: p.home, spot: p.atSpot ? p.spot : null } : null;
      },
      { timeout: 20_000 }
    )
    .toEqual({ presence: 'bound', home: bound.home, spot: bound.home });
  expect(await find(page, `staff:${staffId}`)).toBe(null);

  expect(pageErrors).toEqual([]);
});

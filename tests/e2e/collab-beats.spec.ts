/**
 * (v0.3.0) docs/COLLAB.md §3, end to end: a synthetic Claude Code session (hook requests only)
 * asks the user for a permission and then runs the call. The collaboration record makes asksMe →
 * approved, and the office acts each out exactly once (the engine's debug state lists every beat
 * it was handed). A window reloaded mid-way never replays a beat: what it finds is history, of
 * which only the end state is drawn (the colleague already stands at the user's desk). Checked on
 * the engine's debug state, not on pixels; screenshots of the beats are kept as artifacts.
 * Synthetic hook requests and temp dirs only.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { collectPageErrors, launchApp, postJson, waitForUi, type LaunchedApp, type OfficeWindow } from './helpers';

let app: LaunchedApp | undefined;

test.afterEach(async () => {
  await app?.close();
  app = undefined;
});

const HTTP_HOOKS = { enabled: false, port: 47825, token: '', transport: 'http' as const };
const CWD = '/work/demo-collab';

interface Beat {
  kind: string;
  agentId: string;
  live: boolean;
  played: boolean;
  settled: boolean;
}
interface Person {
  id: string;
  spot: string | null;
  atSpot: boolean;
  script: string | null;
  carry: string | null;
}
type E2EEngine = {
  debugState(): { beats: Beat[]; people: Person[] };
  debugSetHour(h: number | null): void;
  setMe?(me: { name: string; present: boolean } | null): void;
};
type E2EWindow = { __aoEngine?: E2EEngine };

/** the user is at the computer (the shell's presence feed is not part of this test) */
async function meAtDesk(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => !!(globalThis as unknown as E2EWindow).__aoEngine), { timeout: 20_000 }).toBe(true);
  await page.evaluate(() => {
    const e = (globalThis as unknown as E2EWindow).__aoEngine!;
    e.debugSetHour(11);
    e.setMe?.({ name: '我', present: true });
  });
}

function beatsOf(page: Page, id: string): Promise<Beat[]> {
  return page.evaluate((agentId) => ((globalThis as unknown as E2EWindow).__aoEngine?.debugState().beats ?? []).filter((b) => b.agentId === agentId), id);
}

function personOf(page: Page, id: string): Promise<Person | null> {
  return page.evaluate((agentId) => (globalThis as unknown as E2EWindow).__aoEngine?.debugState().people.find((p) => p.id === agentId) ?? null, id);
}

/** the office canvas at 1x, kept as a test artifact */
async function beatShot(page: Page, name: string): Promise<void> {
  await page.locator('canvas').first().screenshot({ path: test.info().outputPath(name) });
}

async function hookUrl(page: Page): Promise<string> {
  const status = await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.hooksInstall());
  expect(status).toMatchObject({ installed: true, serverRunning: true, transport: 'http' });
  const installed = JSON.parse(readFileSync(join(app!.claudeConfigDir, 'settings.json'), 'utf8')) as {
    hooks: Record<string, Array<{ hooks: Array<{ url?: string }> }>>;
  };
  const url = installed.hooks.SessionStart?.[0]?.hooks[0]?.url ?? '';
  expect(url).toMatch(/\/hooks\//);
  return url;
}

/** a session that asks for a permission: prompt, the call, the dialog */
async function askForPermission(url: string, session: string): Promise<(body: Record<string, unknown>) => Promise<void>> {
  const base = { session_id: session, transcript_path: join(app!.claudeConfigDir, 'projects', '-work-demo-collab', `${session}.jsonl`), cwd: CWD };
  const send = async (body: Record<string, unknown>): Promise<void> => {
    expect((await postJson(url, { ...base, ...body })).status).toBe(200);
  };
  await send({ hook_event_name: 'SessionStart', source: 'startup', model: 'claude-sonnet-4-5' });
  await send({ hook_event_name: 'UserPromptSubmit', permission_mode: 'default', prompt: 'Placeholder task' });
  await send({ hook_event_name: 'PreToolUse', permission_mode: 'default', tool_name: 'Bash', tool_input: { command: 'make placeholder' }, tool_use_id: 'toolu_collab_1' });
  await send({ hook_event_name: 'Notification', message: 'Claude needs your permission to use Bash', notification_type: 'permission_prompt' });
  return send;
}

const allowAndRun = (send: (body: Record<string, unknown>) => Promise<void>): Promise<void> =>
  send({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'toolu_collab_1', tool_input: { command: 'make placeholder' }, tool_response: { stdout: 'ok' } });

const played = (beats: Beat[], kind: string): number => beats.filter((b) => b.kind === kind && b.played).length;

test('asksMe → approved: each beat is acted out exactly once', async () => {
  test.setTimeout(90_000);
  const SESSION = '7a0e5e55-0000-4000-8000-0000000c0ab1';
  app = await launchApp({ settings: { hooks: HTTP_HOOKS } });
  const page = await app.mainWindow();
  const pageErrors = collectPageErrors(page);
  await waitForUi(page);
  await meAtDesk(page);
  const url = await hookUrl(page);

  const send = await askForPermission(url, SESSION);
  // the colleague brings the request to the user's desk
  await expect.poll(async () => played(await beatsOf(page, SESSION), 'asksMe'), { timeout: 20_000 }).toBe(1);
  await beatShot(page, 'p1a-1-asks-walking.png');
  await expect.poll(async () => (await personOf(page, SESSION))?.spot ?? '', { timeout: 20_000 }).toMatch(/^visit:me:/);
  await expect.poll(async () => (await personOf(page, SESSION))?.atSpot ?? false, { timeout: 20_000 }).toBe(true);
  await beatShot(page, 'p1a-2-asks-at-my-desk.png');

  // the user allows, the call runs: the colleague walks back with the ✓
  await allowAndRun(send);
  await expect.poll(async () => played(await beatsOf(page, SESSION), 'approved'), { timeout: 20_000 }).toBe(1);
  await beatShot(page, 'p1a-3-approved-walking-back.png');
  await expect.poll(async () => (await personOf(page, SESSION))?.spot ?? '', { timeout: 20_000 }).not.toMatch(/^visit:/);

  // more updates of the same record (the session keeps working) replay nothing
  await send({ hook_event_name: 'PreToolUse', permission_mode: 'default', tool_name: 'Read', tool_input: { file_path: 'placeholder.txt' }, tool_use_id: 'toolu_collab_2' });
  await send({ hook_event_name: 'PostToolUse', tool_name: 'Read', tool_use_id: 'toolu_collab_2', tool_input: { file_path: 'placeholder.txt' }, tool_response: { ok: true } });
  await expect.poll(async () => (await personOf(page, SESSION))?.script ?? null, { timeout: 20_000 }).toBe(null);
  const beats = await beatsOf(page, SESSION);
  expect(played(beats, 'asksMe')).toBe(1);
  expect(played(beats, 'approved')).toBe(1);
  const order = beats.filter((b) => b.played && (b.kind === 'asksMe' || b.kind === 'approved')).map((b) => b.kind);
  expect(order).toEqual(['asksMe', 'approved']);
  // every beat was handed over once
  const keys = beats.map((b) => `${b.kind}|${b.live}`);
  expect(new Set(keys).size).toBe(keys.length);

  expect(pageErrors).toEqual([]);
});

test('a window reloaded mid-way replays no beat: the open request is drawn where it stands', async () => {
  test.setTimeout(120_000);
  const SESSION = '7a0e5e55-0000-4000-8000-0000000c0ab2';
  app = await launchApp({ settings: { hooks: HTTP_HOOKS } });
  const page = await app.mainWindow();
  await waitForUi(page);
  await meAtDesk(page);
  const url = await hookUrl(page);

  const send = await askForPermission(url, SESSION);
  await expect.poll(async () => played(await beatsOf(page, SESSION), 'asksMe'), { timeout: 20_000 }).toBe(1);

  // the window reloads while the colleague asks
  await page.reload();
  const pageErrors = collectPageErrors(page);
  await waitForUi(page);
  await meAtDesk(page);
  // the request is history to this page: not acted out, its end state drawn at once
  await expect.poll(async () => (await beatsOf(page, SESSION)).find((b) => b.kind === 'asksMe') ?? null, { timeout: 20_000 }).toEqual({
    kind: 'asksMe',
    agentId: SESSION,
    live: false,
    played: false,
    settled: true
  });
  await expect.poll(async () => (await personOf(page, SESSION))?.spot ?? '', { timeout: 20_000 }).toMatch(/^visit:me:/);
  await beatShot(page, 'p1a-4-reload-request-settled.png');
  expect((await beatsOf(page, SESSION)).filter((b) => b.played)).toEqual([]);

  // what happens after the reload is news again: the approval is acted out, once
  await allowAndRun(send);
  await expect.poll(async () => played(await beatsOf(page, SESSION), 'approved'), { timeout: 20_000 }).toBe(1);
  await beatShot(page, 'p1a-5-reload-approved.png');
  await expect.poll(async () => (await personOf(page, SESSION))?.spot ?? '', { timeout: 20_000 }).not.toMatch(/^visit:/);
  const beats = await beatsOf(page, SESSION);
  expect(played(beats, 'asksMe')).toBe(0);
  expect(played(beats, 'approved')).toBe(1);
  expect(beats.filter((b) => b.kind === 'handover' && b.played)).toEqual([]);

  expect(pageErrors).toEqual([]);
});

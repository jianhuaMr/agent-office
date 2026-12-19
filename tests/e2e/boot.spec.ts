/**
 * Boot: the built app starts in E2E mode, exposes `window.office`, renders without console
 * errors, watches only the temp CLAUDE_CONFIG_DIR, opens no external network connection and
 * quits cleanly (modules disposed, exit code 0).
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { PROJECT_ROOT, collectPageErrors, launchApp, waitForLog, waitForUi, type LaunchedApp, type OfficeWindow } from './helpers';

const pkg = JSON.parse(readFileSync(join(PROJECT_ROOT, 'package.json'), 'utf8')) as { version: string };

let app: LaunchedApp | undefined;
let netDir: string | undefined;

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  if (netDir) rmSync(netDir, { recursive: true, force: true });
  netDir = undefined;
});

/** Hosts of every URL request in a Chromium net log (`--log-net-log`). */
function netLogHosts(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  const hosts = new Set<string>();
  for (const m of text.matchAll(/"(?:url|original_url)":"((?:https?|wss?):\/\/[^"]+)"/gi)) {
    try {
      hosts.add(new URL(m[1] ?? '').hostname);
    } catch {
      /* not a URL */
    }
  }
  return [...hosts];
}

test('boots, exposes window.office, renders without errors, no network, quits cleanly', async () => {
  netDir = mkdtempSync(join(tmpdir(), 'agent-office-netlog-'));
  const netLog = join(netDir, 'netlog.json');
  app = await launchApp({ args: [`--log-net-log=${netLog}`] });
  const page = await app.mainWindow();
  const pageErrors = collectPageErrors(page);

  // preload contract
  const api = await page.evaluate(() => {
    const office = (globalThis as unknown as OfficeWindow).office;
    return { type: typeof office, windowKind: office.windowKind, platform: office.platform, keys: Object.keys(office).sort() };
  });
  expect(api.type).toBe('object');
  expect(api.windowKind).toBe('main');
  expect(api.platform).toBe(process.platform);
  expect(api.keys).toEqual(expect.arrayContaining(['getInitialState', 'hooksInstall', 'onAgents', 'resumeInTerminal']));
  // the office is read-only: nothing on the bridge starts, messages, stops or approves a session
  expect(api.keys.filter((k) => /^(dispatch|sendMessage|interrupt|stop|respond|approve|deny|listRoles|onOpenDispatch)/.test(k))).toEqual([]);

  // invoke round trip: seeded settings, empty office (demo off, empty config dir)
  const state = await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.getInitialState());
  expect(state.appVersion).toBe(pkg.version);
  expect(state.agents.full).toEqual([]);
  expect(state.settings.onboardingDone).toBe(true);
  expect(state.locale).toBe('zh-CN');

  // settings update round trip + push event
  const updated = await page.evaluate(async () => {
    const office = (globalThis as unknown as OfficeWindow).office;
    const pushed = new Promise<boolean>((resolve) => {
      const off = office.onSettings((s) => {
        off();
        resolve(s.sound);
      });
    });
    const ret = await office.updateSettings({ sound: true });
    return { ret: ret.sound, pushed: await pushed };
  });
  expect(updated).toEqual({ ret: true, pushed: true });

  // handler errors reach the renderer as readable, coded rejections
  const missing = join(app.tmpDir, 'does-not-exist');
  const err = await page.evaluate(
    (cwd) =>
      (globalThis as unknown as OfficeWindow).office.openPath(cwd).then(
        () => 'resolved',
        (e: unknown) => (e instanceof Error ? e.message : String(e))
      ),
    missing
  );
  expect(err).toMatch(/^NOT_FOUND:/);

  // E2E isolation: only the temp config dir is watched (never ~/.claude); no CLI probe runs
  const env = await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.getEnv());
  expect(env.configDirs.map((d) => d.path)).toEqual([app.claudeConfigDir]);
  expect(env.cliFound).toBe(true);
  expect(env.cliPath).toMatch(/E2E/);
  await waitForLog(app, /E2E mode: not watching ~\/\.claude/);

  // no background network: Chromium switches are in place
  const switches = await app.electronApp.evaluate(({ app: electronApp }) =>
    ['disable-component-update', 'disable-background-networking'].map((s) => electronApp.commandLine.hasSwitch(s))
  );
  expect(switches).toEqual([true, true]);

  // web permissions are denied (local pages need none); copying still works through IPC;
  // E2E reports no CLI version (the precise-mode version gate treats it as unknown)
  expect(env.cliVersion).toBeUndefined();
  const perms = await page.evaluate(async () => {
    const g = globalThis as unknown as { Notification: { permission: string; requestPermission(): Promise<string> } };
    return { current: g.Notification.permission, requested: await g.Notification.requestPermission() };
  });
  expect(perms).toEqual({ current: 'denied', requested: 'denied' });
  await page.evaluate(() => (globalThis as unknown as OfficeWindow).office.copyText('agent-office clipboard check'));
  expect(await app.electronApp.evaluate(({ clipboard }) => clipboard.readText())).toBe('agent-office clipboard check');

  // UI rendered
  await waitForUi(page);
  await expect(page.getByTestId('topbar')).toBeVisible();
  await expect(page.getByTestId('open-team')).toContainText('团队');
  await expect(page.getByTestId('empty-office')).toBeVisible();
  await expect(page.getByTestId('count-working')).toHaveText('0');
  await expect(page.getByTestId('onboarding')).toHaveCount(0);

  // clean quit
  await waitForLog(app, /booted/);
  const exited = new Promise<number | null>((resolve) => app?.electronApp.process().once('exit', (code) => resolve(code)));
  await app.electronApp.close();
  expect(await exited).toBe(0);
  expect(app.logs.some((l) => /disposed, quitting/.test(l))).toBe(true);

  expect(pageErrors).toEqual([]);

  // the net log (complete once the app has exited) holds no request to a remote host
  const remote = netLogHosts(netLog).filter((h) => h !== '127.0.0.1' && h !== 'localhost' && h !== '[::1]');
  expect(remote).toEqual([]);
});

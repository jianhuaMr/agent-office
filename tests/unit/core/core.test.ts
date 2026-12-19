/**
 * startCore wiring: config dir resolution, initial load, IPC handlers (validation and the
 * trusted-sender check), settings reactions, sink injection and dispose.
 */
import { appendFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

type Handler = (event: unknown, ...args: unknown[]) => unknown;
const handlers = vi.hoisted(() => new Map<string, (event: unknown, ...args: unknown[]) => unknown>());
const shellCalls = vi.hoisted(() => [] as string[]);

vi.mock('electron', () => ({
  app: { getVersion: () => '9.9.9-test', getLocale: () => 'en-US' },
  ipcMain: {
    handle: (ch: string, fn: Handler) => {
      if (handlers.has(ch)) throw new Error(`duplicate handler ${ch}`);
      handlers.set(ch, fn);
    },
    removeHandler: (ch: string) => handlers.delete(ch)
  },
  shell: {
    openPath: async (p: string) => {
      shellCalls.push(`open ${p}`);
      return '';
    },
    showItemInFolder: (p: string) => void shellCalls.push(`reveal ${p}`)
  }
}));

import type { InitialState } from '@shared/ipc';
import type { StaffDirectory } from '@shared/staff';
import type { AgentsUpdate } from '@shared/types';
import type { CoreHandle } from '../../../src/main/contracts';
import { STARTUP_SETTLE_MS, startCore } from '../../../src/main/core/index';
import { StaffStore } from '../../../src/main/core/staff/store';
import { createSettingsStore } from '../../../src/main/core/settingsStore';
import { clearStartupIssuesForTests, startupIssues } from '../../../src/main/diagnostics/startupIssues';
import { tempDir, waitFor } from './helpers';

const trusted = { senderFrame: { url: 'file:///app/out/renderer/index.html' } };
const untrusted = { senderFrame: { url: 'https://evil.example/' } };
const invoke = (ch: string, ...args: unknown[]): Promise<unknown> => invokeAs(trusted, ch, ...args);
async function invokeAs(event: unknown, ch: string, ...args: unknown[]): Promise<unknown> {
  const fn = handlers.get(ch);
  if (!fn) throw new Error(`no handler for ${ch}`);
  return fn(event, ...args);
}

const SID = '12345678-0000-4000-8000-00000000abcd';
function sessionLine(sid: string, text: string, cwd = '/home/dev/proj'): string {
  return (
    JSON.stringify({
      type: 'user',
      sessionId: sid,
      cwd,
      uuid: `u-${sid}-${text.length}`,
      timestamp: new Date().toISOString(),
      version: '2.1.347',
      gitBranch: 'main',
      permissionMode: 'default',
      message: { role: 'user', content: text }
    }) + '\n'
  );
}

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  expect(handlers.size).toBe(0);
});

async function boot(opts: { demoMode?: 'off' | 'on' | 'auto'; withSession?: boolean } = {}) {
  const home = tempDir('ao-core-home-');
  const claude = join(home, '.claude');
  const project = join(claude, 'projects', '-home-dev-proj');
  mkdirSync(project, { recursive: true });
  if (opts.withSession !== false) writeFileSync(join(project, `${SID}.jsonl`), sessionLine(SID, 'Refactor the parser'));
  const settings = await createSettingsStore({ systemLocale: () => 'en-US', log: () => {} });
  settings.update({ demoMode: opts.demoMode ?? 'off' });
  const core: CoreHandle = await startCore({ settings, homeDir: home, env: {} });
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  cleanups.push(() => core.dispose());
  return { home, claude, project, settings, core };
}

describe('startCore', () => {
  it('loads existing sessions and serves the initial state', async () => {
    const { core, claude } = await boot();
    expect(core.configDirs()).toEqual([claude]);
    expect(core.configDirStats()).toEqual([{ path: claude, exists: true, sessionCount: 1 }]);
    const st = (await invoke('office:getInitialState')) as InitialState;
    expect(st.appVersion).toBe('9.9.9-test');
    expect(st.locale).toBe('en');
    expect(st.settings.demoMode).toBe('off');
    expect(st.agents.full?.map((a) => a.id)).toEqual([SID]);
    expect(st.agents.full?.[0]).toMatchObject({ origin: 'cli', firstPrompt: 'Refactor the parser', configDir: claude, status: 'working' });
    expect(core.registry.get(SID)?.project.name).toBe('proj');
    expect(await invoke('agents:timeline', SID)).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'prompt' })]));
  });

  it('validates IPC input and rejects untrusted senders', async () => {
    await boot();
    await expect(invokeAs(untrusted, 'settings:get')).rejects.toThrow(/untrusted sender/);
    await expect(invokeAs({ senderFrame: null }, 'settings:get')).rejects.toThrow(/untrusted sender/);
    await expect(invoke('agents:timeline', 42)).rejects.toThrow(/agentId/);
    await expect(invoke('agents:timeline', 'x'.repeat(600))).rejects.toThrow(/too long/);
    expect(await invoke('agents:timeline', 'unknown')).toEqual([]);
    await expect(invoke('agents:rename', SID, 7)).rejects.toThrow(/name/);
    await expect(invoke('agents:rename', SID, 'n'.repeat(65))).rejects.toThrow(/too long/);
    await expect(invoke('settings:update', null)).rejects.toThrow(/plain object/);
    await expect(invoke('settings:update', [1])).rejects.toThrow(/plain object/);
    await expect(invoke('settings:update', { evil: 1 })).rejects.toThrow(/unknown settings key/);
    await expect(invoke('settings:update', { nicknames: { a: 5 } })).rejects.toThrow(/nickname/);
    await expect(invoke('settings:update', { extraConfigDirs: 'nope' })).rejects.toThrow(/extraConfigDirs/);
    await expect(invoke('settings:update', { nicknames: { big: 'x'.repeat(70_000) } })).rejects.toThrow(/too large/);
  });

  it('renames the person an agent is (staff directory) and applies settings changes live', async () => {
    const { core, settings } = await boot();
    const updates: AgentsUpdate[] = [];
    const off = core.registry.onUpdate((u) => updates.push(u));
    const before = core.registry.get(SID)?.displayName;
    expect(core.registry.get(SID)?.staffId).toBeTruthy();
    await invoke('agents:rename', SID, '  Captain  ');
    // (WP12) the name is written to the bound employee, not to settings.nicknames
    expect(settings.get().nicknames[SID]).toBeUndefined();
    expect(core.registry.get(SID)?.displayName).toBe('Captain');
    const dir = (await invoke('staff:get')) as StaffDirectory;
    expect(dir.staff.find((p) => p.id === core.registry.get(SID)?.staffId)).toMatchObject({ name: 'Captain', customName: true });
    await waitFor(() => updates.some((u) => u.upserts?.some((a) => a.displayName === 'Captain')));
    await invoke('agents:rename', SID, null);
    expect(core.registry.get(SID)?.displayName).toBe(before);

    const next = (await invoke('settings:update', { locale: 'zh-CN', doneHoldSeconds: 5 })) as { locale: string };
    expect(next.locale).toBe('zh-CN');
    expect(await invoke('settings:get')).toMatchObject({ locale: 'zh-CN', doneHoldSeconds: 5 });
    // the generated name follows the locale (CJK)
    expect(core.registry.get(SID)?.displayName).toMatch(/[一-鿿]/);
    off();
  });

  it('accepts events from other modules through the sink', async () => {
    const { core } = await boot({ withSession: false });
    core.sink.emit({ type: 'session.meta', sessionStart: true, ref: { sessionId: 'hook-1' }, at: Date.now(), source: 'hook' });
    core.sink.emitMany([
      { type: 'user.prompt', text: 'Review PR', ref: { sessionId: 'hook-1' }, at: Date.now(), source: 'hook' },
      { type: 'waiting', reason: 'permission', certain: true, ref: { sessionId: 'hook-1' }, at: Date.now(), source: 'hook' }
    ]);
    expect(core.registry.get('hook-1')).toMatchObject({ origin: 'cli', status: 'waiting', lastPrompt: 'Review PR' });
  });

  it('watches added extra config dirs and forgets removed ones', async () => {
    const { core, home, claude } = await boot();
    const extra = join(home, 'other-claude');
    const p = join(extra, 'projects', '-x');
    mkdirSync(p, { recursive: true });
    const sid2 = 'aaaaaaaa-1111-4111-8111-000000000002';
    writeFileSync(join(p, `${sid2}.jsonl`), sessionLine(sid2, 'from the extra dir', '/home/dev/x'));
    await invoke('settings:update', { extraConfigDirs: [extra] });
    await waitFor(() => core.registry.get(sid2) !== undefined);
    expect(core.configDirs()).toEqual([claude, extra]);
    expect(core.configDirStats().map((d) => [d.path, d.sessionCount])).toEqual([
      [claude, 1],
      [extra, 1]
    ]);
    await invoke('settings:update', { extraConfigDirs: [] });
    await waitFor(() => core.registry.get(sid2) === undefined);
    expect(core.registry.get(SID)).toBeDefined();
  });

  it('CLAUDE_CONFIG_DIR reported later (login shell) is watched without a restart, first, extras kept', async () => {
    const { core, home, claude, settings } = await boot();
    const extra = join(home, 'extra-claude');
    mkdirSync(extra, { recursive: true });
    settings.update({ extraConfigDirs: [extra] });
    await waitFor(() => core.configDirs().includes(extra));
    const shellDir = join(home, 'work-claude');
    const p = join(shellDir, 'projects', '-w');
    mkdirSync(p, { recursive: true });
    const sid2 = 'aaaaaaaa-1111-4111-8111-000000000003';
    writeFileSync(join(p, `${sid2}.jsonl`), sessionLine(sid2, 'from the shell config dir', '/home/dev/w'));
    await core.setClaudeConfigDir!('~/work-claude');
    expect(core.configDirs()).toEqual([shellDir, claude, extra]);
    await waitFor(() => core.registry.get(sid2) !== undefined);
    expect(core.registry.get(SID)).toBeDefined();
    // the same value again changes nothing; a later settings change keeps it
    await core.setClaudeConfigDir!('~/work-claude');
    settings.update({ extraConfigDirs: [] });
    await waitFor(() => !core.configDirs().includes(extra));
    expect(core.configDirs()).toEqual([shellDir, claude]);
  });

  it('agents:acknowledge validates its argument and clears deliveries (one / all)', async () => {
    const { core } = await boot({ withSession: false });
    // (in-memory settings -> in-memory acks, first run: only turns ending after the start deliver)
    const t = Date.now() + 1000;
    for (const sid of ['ack-1', 'ack-2']) {
      core.sink.emitMany([
        { type: 'user.prompt', text: 'task', ref: { sessionId: sid }, at: t, source: 'hook' },
        { type: 'assistant.text', text: 'placeholder result', ref: { sessionId: sid }, at: t + 3000, source: 'transcript' },
        { type: 'turn.end', reason: 'stop_hook', ref: { sessionId: sid }, at: t + 4000, source: 'hook' }
      ]);
    }
    await waitFor(() => core.registry.get('ack-2')?.delivery !== undefined);
    expect(core.registry.get('ack-1')?.delivery).toMatchObject({ durationSec: 4, kind: 'note', text: 'placeholder result' });
    await expect(invoke('agents:acknowledge', 42)).rejects.toThrow(/agentId/);
    await expect(invoke('agents:acknowledge', '')).rejects.toThrow(/agentId/);
    await expect(invokeAs(untrusted, 'agents:acknowledge', 'all')).rejects.toThrow(/untrusted/);
    await expect(invoke('agents:acknowledge', 'ack-1', 'soon')).rejects.toThrow(/at must be/);
    await expect(invoke('agents:acknowledge', 'ack-1', Number.NaN)).rejects.toThrow(/at must be/);
    // (WP10) the card showed an older delivery than the current one: nothing is cleared
    const shown = core.registry.get('ack-1')!.delivery!.at;
    await invoke('agents:acknowledge', 'ack-1', shown - 1);
    expect(core.registry.get('ack-1')?.delivery).toBeDefined();
    expect(await invoke('agents:acknowledge', 'ack-1', shown)).toBeUndefined();
    expect(core.registry.get('ack-1')?.delivery).toBeUndefined();
    expect(core.registry.get('ack-2')?.delivery).toBeDefined();
    await invoke('agents:acknowledge', 'all');
    expect(core.registry.get('ack-2')?.delivery).toBeUndefined();
    expect(core.registry.stats().today.deliveries).toBe(2);
  });

  it('persists acknowledgements in acks.json next to settings.json across restarts', async () => {
    const home = tempDir('ao-core-home-');
    cleanups.push(() => rmSync(home, { recursive: true, force: true }));
    const userData = join(home, 'userData');
    const project = join(home, '.claude', 'projects', '-home-dev-proj');
    mkdirSync(project, { recursive: true });
    const file = join(project, `${SID}.jsonl`);
    const line = (rec: Record<string, unknown>, at: number): string =>
      JSON.stringify({ sessionId: SID, cwd: '/home/dev/proj', version: '2.1.347', timestamp: new Date(at).toISOString(), ...rec }) + '\n';
    const finishedTurn = (at: number, n: number): string =>
      line({ type: 'user', uuid: `u${n}`, message: { role: 'user', content: `placeholder task ${n}` } }, at - 4000) +
      line(
        { type: 'assistant', uuid: `a${n}`, message: { id: `m${n}`, role: 'assistant', model: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text: `placeholder result ${n}` }] } },
        at
      );
    const start = async () => {
      const settings = await createSettingsStore({ filePath: join(userData, 'settings.json'), systemLocale: () => 'en-US', log: () => {}, debounceMs: 5 });
      settings.update({ demoMode: 'off' });
      return startCore({ settings, homeDir: home, env: {} });
    };
    const acksPath = join(userData, 'acks.json');

    // 1st run: no acks.json -> the turn that ended before the app started counts as seen
    writeFileSync(file, finishedTurn(Date.now() - 60_000, 1));
    let core = await start();
    expect(core.registry.get(SID)?.status).toBeDefined();
    expect(core.registry.get(SID)?.delivery).toBeUndefined();
    expect(core.registry.stats().today.deliveries).toBe(1);
    await core.dispose();
    const first = JSON.parse(readFileSync(acksPath, 'utf8')) as { version: number; firstRunAt: number; acks: object };
    expect(first).toMatchObject({ version: 1, acks: {} });

    // a turn finished while the app was closed -> restored as a delivery on the next start
    appendFileSync(file, finishedTurn(Math.max(Date.now(), first.firstRunAt + 1), 2));
    core = await start();
    expect(core.registry.get(SID)?.delivery).toMatchObject({ summary: 'placeholder result 2', durationSec: 4 });
    await invoke('agents:acknowledge', SID);
    expect(core.registry.get(SID)?.delivery).toBeUndefined();
    await core.dispose();
    const second = JSON.parse(readFileSync(acksPath, 'utf8')) as { firstRunAt: number; acks: Record<string, number> };
    expect(second.firstRunAt).toBe(first.firstRunAt);
    expect(second.acks[SID]).toBeGreaterThan(0);

    // acknowledged -> not restored again
    core = await start();
    cleanups.push(() => core.dispose());
    expect(core.registry.get(SID)?.delivery).toBeUndefined();
  });

  it('(v0.3.0) an acks.json that cannot be read is recorded for the self-check and left as it is', async () => {
    clearStartupIssuesForTests();
    const home = tempDir('ao-core-home-');
    cleanups.push(() => rmSync(home, { recursive: true, force: true }));
    const userData = join(home, 'userData');
    // a folder where the file should be: it exists, reading it fails (EISDIR) on every platform
    mkdirSync(join(userData, 'acks.json'), { recursive: true });
    const settings = await createSettingsStore({ filePath: join(userData, 'settings.json'), systemLocale: () => 'en-US', log: () => {}, debounceMs: 5 });
    const core = await startCore({ settings, homeDir: home, env: {} });
    cleanups.push(() => core.dispose());
    expect(startupIssues()).toContainEqual({ step: 'acks', error: 'EISDIR' });
    await core.dispose();
    core.flushSync?.();
    expect(statSync(join(userData, 'acks.json')).isDirectory()).toBe(true);
    clearStartupIssuesForTests();
  });

  it('(WP12/WP10) staff IPC: same person after a restart, verified deliveries can be opened', async () => {
    const home = tempDir('ao-core-home-');
    cleanups.push(() => rmSync(home, { recursive: true, force: true }));
    const userData = join(home, 'userData');
    const work = join(home, 'work', 'demo-ledger');
    mkdirSync(join(work, '.git'), { recursive: true });
    const project = join(home, '.claude', 'projects', '-work-demo-ledger');
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, `${SID}.jsonl`), sessionLine(SID, 'placeholder task', work));
    const start = async () => {
      const settings = await createSettingsStore({ filePath: join(userData, 'settings.json'), systemLocale: () => 'en-US', log: () => {}, debounceMs: 5 });
      settings.update({ demoMode: 'off' });
      return startCore({ settings, homeDir: home, env: {} });
    };

    let core = await start();
    const st = (await invoke('office:getInitialState')) as InitialState;
    const staffId = core.registry.get(SID)?.staffId;
    expect(staffId).toBeTruthy();
    expect(st.staff?.departments.map((d) => d.name)).toEqual(['demo-ledger']);
    expect(st.staff?.staff.map((p) => p.id)).toEqual([staffId]);
    const name = st.staff?.staff[0]?.name;
    expect(core.registry.get(SID)?.displayName).toBe(name);

    // input validation
    await expect(invoke('staff:get', 1)).resolves.toBeDefined();
    await expect(invoke('staff:edit', 42, {})).rejects.toThrow(/staffId/);
    await expect(invoke('staff:edit', staffId, { name: 'n'.repeat(80) })).rejects.toThrow(/too long/);
    await expect(invoke('staff:edit', staffId, { evil: 1 })).rejects.toThrow(/unknown/);
    await expect(invoke('departments:edit', 'nope', { pinned: true })).rejects.toThrow(/NOT_FOUND|department/);
    await expect(invoke('departments:edit', st.staff?.departments[0]?.id, { theme: 'space' })).rejects.toThrow(/theme/);
    expect(await invoke('staff:edit', staffId, { title: 'Ledger keeper' })).toMatchObject({ id: staffId, title: 'Ledger keeper' });

    // a verified deliverable, opened through delivery:open
    const report = join(work, 'report.md');
    const t = Date.now();
    core.sink.emitMany([
      { type: 'user.prompt', text: 'placeholder', ref: { sessionId: SID }, at: t, source: 'hook' },
      { type: 'tool.start', toolUseId: 'w1', name: 'Write', input: { file_path: report }, ref: { sessionId: SID }, at: t + 10, source: 'transcript' }
    ]);
    writeFileSync(report, 'placeholder');
    core.sink.emitMany([
      { type: 'tool.end', toolUseId: 'w1', isError: false, ref: { sessionId: SID }, at: t + 20, source: 'transcript' },
      { type: 'assistant.text', text: 'Done.', ref: { sessionId: SID }, at: t + 30, source: 'transcript' },
      { type: 'turn.end', reason: 'stop_hook', ref: { sessionId: SID }, at: t + 40, source: 'hook' }
    ]);
    await waitFor(() => core.registry.get(SID)?.delivery !== undefined);
    expect(core.registry.get(SID)?.delivery).toMatchObject({ kind: 'doc', items: [{ path: report, kind: 'doc' }] });
    shellCalls.length = 0;
    await invoke('delivery:open', { agentId: SID }, report, 'open');
    await invoke('delivery:open', { agentId: SID }, report, 'reveal');
    expect(shellCalls).toEqual([`open ${report}`, `reveal ${report}`]);
    await expect(invoke('delivery:open', { agentId: SID }, join(work, 'other.md'), 'open')).rejects.toThrow(/^delivery:not-allowed/);
    await expect(invoke('delivery:open', { agentId: SID }, report, 'delete')).rejects.toThrow(/action/);
    await waitFor(() => ((core.staff?.directory().staff[0]?.recent.length ?? 0) > 0));
    await invoke('delivery:open', { staffId }, report, 'open');
    rmSync(report);
    await expect(invoke('delivery:open', { staffId }, report, 'open')).rejects.toThrow(/^delivery:not-found/);
    await core.dispose();
    const file = JSON.parse(readFileSync(join(userData, 'staff.json'), 'utf8')) as { version: number; staff: { id: string; title?: string }[] };
    expect(file.version).toBe(1);
    expect(file.staff).toEqual([expect.objectContaining({ id: staffId, title: 'Ledger keeper' })]);

    // restart: the same session is the same person
    core = await start();
    cleanups.push(() => core.dispose());
    expect(core.registry.get(SID)?.staffId).toBe(staffId);
    expect(core.registry.get(SID)?.displayName).toBe(name);
    const dir = (await invoke('staff:get')) as StaffDirectory;
    expect(dir.staff).toHaveLength(1);
    expect(dir.staff[0]).toMatchObject({ id: staffId, tasksDone: 1, title: 'Ledger keeper' });
  });

  it('(WP12) a hanging .git probe delays names, never the office: flush and demo start within the deadline', async () => {
    const releases: ((v: boolean) => void)[] = [];
    const spy = vi.spyOn(StaffStore.prototype, 'hasGitEntry').mockImplementation(() => new Promise<boolean>((r) => releases.push(r)));
    cleanups.push(() => spy.mockRestore());
    const t0 = Date.now();
    const { core } = await boot({ demoMode: 'on' });
    await waitFor(() => core.registry.list().some((a) => a.origin === 'demo'), STARTUP_SETTLE_MS + 3000);
    expect(Date.now() - t0).toBeLessThan(STARTUP_SETTLE_MS + 3000);
    expect(core.registry.get(SID)?.staffId).toBeUndefined(); // its folder is still being looked at
    // the probe answers at last: the session gets its person
    for (const r of releases.splice(0)) r(false);
    await waitFor(() => {
      for (const r of releases.splice(0)) r(false);
      return !!core.registry.get(SID)?.staffId;
    }, 5000);
  }, 15_000);

  it("shows demo agents in 'auto' mode when the office is empty", async () => {
    const { core, settings } = await boot({ demoMode: 'auto', withSession: false });
    await waitFor(() => core.registry.list().length > 0);
    expect(core.registry.list().every((a) => a.origin === 'demo')).toBe(true);
    settings.update({ demoMode: 'off' });
    expect(core.registry.list().every((a) => a.status === 'offline')).toBe(true);
  });
});

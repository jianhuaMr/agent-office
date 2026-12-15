/**
 * startCore wiring: config dir resolution, initial load, IPC handlers (validation and the
 * trusted-sender check), settings reactions, sink injection and dispose.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

type Handler = (event: unknown, ...args: unknown[]) => unknown;
const handlers = vi.hoisted(() => new Map<string, (event: unknown, ...args: unknown[]) => unknown>());

vi.mock('electron', () => ({
  app: { getVersion: () => '9.9.9-test', getLocale: () => 'en-US' },
  ipcMain: {
    handle: (ch: string, fn: Handler) => {
      if (handlers.has(ch)) throw new Error(`duplicate handler ${ch}`);
      handlers.set(ch, fn);
    },
    removeHandler: (ch: string) => handlers.delete(ch)
  }
}));

import type { InitialState } from '@shared/ipc';
import type { AgentsUpdate } from '@shared/types';
import type { CoreHandle } from '../../../src/main/contracts';
import { startCore } from '../../../src/main/core/index';
import { createSettingsStore } from '../../../src/main/core/settingsStore';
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

  it('renames agents via nicknames and applies settings changes live', async () => {
    const { core, settings } = await boot();
    const updates: AgentsUpdate[] = [];
    const off = core.registry.onUpdate((u) => updates.push(u));
    await invoke('agents:rename', SID, '  Captain  ');
    expect(settings.get().nicknames[SID]).toBe('Captain');
    expect(core.registry.get(SID)?.displayName).toBe('Captain');
    await waitFor(() => updates.some((u) => u.upserts?.some((a) => a.displayName === 'Captain')));
    await invoke('agents:rename', SID, null);
    expect(settings.get().nicknames[SID]).toBeUndefined();
    expect(core.registry.get(SID)?.displayName).not.toBe('Captain');

    const next = (await invoke('settings:update', { locale: 'zh-CN', doneHoldSeconds: 5 })) as { locale: string };
    expect(next.locale).toBe('zh-CN');
    expect(await invoke('settings:get')).toMatchObject({ locale: 'zh-CN', doneHoldSeconds: 5 });
    // the generated name follows the locale (CJK)
    expect(core.registry.get(SID)?.displayName).toMatch(/[一-鿿]/);
    off();
  });

  it('accepts events from other modules through the sink', async () => {
    const { core } = await boot({ withSession: false });
    core.sink.emit({ type: 'session.meta', origin: 'office', role: 'reviewer', displayName: 'Ada', ref: { sessionId: 'office-1' }, at: Date.now(), source: 'sdk' });
    core.sink.emitMany([
      { type: 'user.prompt', text: 'Review PR', ref: { sessionId: 'office-1' }, at: Date.now(), source: 'sdk' },
      { type: 'waiting', reason: 'permission', certain: true, ref: { sessionId: 'office-1' }, at: Date.now(), source: 'sdk' }
    ]);
    expect(core.registry.get('office-1')).toMatchObject({ origin: 'office', status: 'waiting', displayName: 'Ada' });
    expect(core.registry.get('office-1')?.capabilities.canApprove).toBe(true);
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

  it("shows demo agents in 'auto' mode when the office is empty", async () => {
    const { core, settings } = await boot({ demoMode: 'auto', withSession: false });
    await waitFor(() => core.registry.list().length > 0);
    expect(core.registry.list().every((a) => a.origin === 'demo')).toBe(true);
    settings.update({ demoMode: 'off' });
    expect(core.registry.list().every((a) => a.status === 'offline')).toBe(true);
  });
});

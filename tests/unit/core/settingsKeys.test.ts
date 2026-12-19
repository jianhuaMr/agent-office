/**
 * Every settings key the renderer can change through `settings:update` is persisted: the patch
 * passes the main process's allow-list, is applied, written to settings.json and read back after
 * a restart. The key list comes from `defaultSettings()`, so a key added to the shared `Settings`
 * type without an allow-list entry (or without a value here) fails this file.
 */
import { mkdirSync, rmSync } from 'node:fs';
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
  },
  shell: { openPath: async () => '', showItemInFolder: () => undefined }
}));

import type { DeepPartial } from '@shared/ipc';
import { defaultSettings } from '@shared/settings';
import type { Settings } from '@shared/types';
import { SETTINGS_KEYS, startCore } from '../../../src/main/core/index';
import { createSettingsStore } from '../../../src/main/core/settingsStore';
import { tempDir } from './helpers';

const trusted = { senderFrame: { url: 'file:///app/out/renderer/index.html' } };
async function invoke(ch: string, ...args: unknown[]): Promise<unknown> {
  const fn = handlers.get(ch);
  if (!fn) throw new Error(`no handler for ${ch}`);
  return fn(trusted, ...args);
}

/** One patch per top-level key, each different from the default. */
const NON_DEFAULT: { [K in keyof Settings]-?: DeepPartial<Settings>[K] } = {
  locale: 'zh-CN',
  extraConfigDirs: ['/nonexistent/agent-office-test-dir'],
  claudeExecutablePath: '/opt/test/claude',
  activeWindowMinutes: 45,
  historyHours: 48,
  doneHoldSeconds: 33,
  restingAfterMinutes: 9,
  demoMode: 'on',
  notifications: { waiting: false },
  sound: true,
  reducedMotion: true,
  widget: { rosterMax: 5 },
  hooks: { transport: 'http' },
  launchAtLogin: true,
  nicknames: { 'agent-x': 'Test name' },
  onboardingDone: true,
  board: { enabled: true },
  autoUpdate: false,
  me: { name: 'Tester', presence: false },
  dnd: { schedule: { enabled: true, start: '22:00', end: '07:00' } }
};

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function boot(file: string) {
  const home = tempDir('ao-keys-home-');
  mkdirSync(join(home, '.claude', 'projects'), { recursive: true });
  const settings = await createSettingsStore({ filePath: file, systemLocale: () => 'en-US', debounceMs: 5, log: () => {} });
  const core = await startCore({ settings, homeDir: home, env: {} });
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  return { settings, core };
}

describe('settings keys', () => {
  it('the allow-list covers exactly the keys of the shared Settings type', () => {
    const keys = Object.keys(defaultSettings()).sort();
    expect([...SETTINGS_KEYS].sort()).toEqual(keys);
    // the fixture above names every key too (the type forces it; this keeps runtime honest)
    expect(Object.keys(NON_DEFAULT).sort()).toEqual(keys);
  });

  it.each(Object.keys(NON_DEFAULT) as (keyof Settings)[])('%s set through settings:update survives a restart', async (key) => {
    const dir = tempDir('ao-keys-');
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, 'settings.json');

    const first = await boot(file);
    const before = first.settings.get()[key];
    const patch = { [key]: NON_DEFAULT[key] } as DeepPartial<Settings>;
    const next = (await invoke('settings:update', patch)) as Settings;
    expect(next[key]).not.toEqual(before);
    await first.settings.flush();
    await first.core.dispose();

    const second = await boot(file);
    expect(second.settings.get()[key]).toEqual(next[key]);
    await second.core.dispose();
  });
});

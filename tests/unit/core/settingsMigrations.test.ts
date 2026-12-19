/**
 * settings.json schema version + one-time migrations: demo mode 'auto' (the old default) becomes
 * 'off' exactly once, an explicit 'on' is kept, the dispatch settings are dropped, and the file
 * stays readable by releases that do not know `schemaVersion` (they ignore unknown keys) — checked
 * against the 0.2.1 sanitizer itself (./settings021.ts).
 */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultSettings, sanitizeSettings } from '@shared/settings';
import { createSettingsStore } from '../../../src/main/core/settingsStore';
import {
  migrateSettings,
  schemaVersionOf,
  SETTINGS_MIGRATIONS,
  SETTINGS_SCHEMA_KEY,
  SETTINGS_SCHEMA_VERSION,
  type SettingsMigration
} from '../../../src/main/core/settingsMigrations';
import { tempDir } from './helpers';
import * as v021 from './settings021';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function settingsFile(content?: unknown): string {
  const d = tempDir('ao-migrate-');
  dirs.push(d);
  const file = join(d, 'settings.json');
  if (content !== undefined) writeFileSync(file, JSON.stringify(content, null, 2));
  return file;
}
const logs: string[] = [];
const open = (file: string) => createSettingsStore({ filePath: file, systemLocale: () => 'en-US', debounceMs: 5, log: (m) => logs.push(m) });
const onDisk = (file: string): Record<string, unknown> => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;

/** a settings.json as 0.2.1 writes it (no schemaVersion), demo mode at its old default */
const V021_FILE = {
  ...defaultSettings(),
  dispatch: { model: 'opus', permissionMode: 'acceptEdits', recentCwds: ['/work/demo-finance'], roleId: 'reviewer' },
  demoMode: 'auto',
  // 0.2.1 wrote every key, its notification defaults included
  notifications: { waiting: true, finished: true },
  locale: 'zh-CN',
  hooks: { enabled: false, port: 47821, token: 'TOKEN_from_disk_0123456789', transport: 'auto' },
  onboardingDone: true
};

describe('settings migrations (pure)', () => {
  it('demo mode is off by default', () => {
    expect(defaultSettings().demoMode).toBe('off');
  });

  it('reads the schema version, 0 when absent or invalid', () => {
    expect(schemaVersionOf({})).toBe(0);
    expect(schemaVersionOf({ [SETTINGS_SCHEMA_KEY]: 1 })).toBe(1);
    for (const bad of [-1, 1.5, '1', null, Number.NaN]) expect(schemaVersionOf({ [SETTINGS_SCHEMA_KEY]: bad })).toBe(0);
    expect(schemaVersionOf(null)).toBe(0);
    expect(schemaVersionOf([1])).toBe(0);
  });

  it("turns a stored 'auto' into 'off' and keeps 'on' / 'off'", () => {
    expect(migrateSettings({ demoMode: 'auto' })).toMatchObject({ value: { demoMode: 'off' }, from: 0, version: SETTINGS_SCHEMA_VERSION });
    expect(migrateSettings({ demoMode: 'on' }).value).toEqual({ demoMode: 'on' });
    expect(migrateSettings({ demoMode: 'off' }).value).toEqual({ demoMode: 'off' });
  });

  it('runs a migration only for files older than it', () => {
    const r = migrateSettings({ demoMode: 'auto', [SETTINGS_SCHEMA_KEY]: 1 });
    expect(r.applied.map((m) => m.to)).toEqual([2]);
    expect((r.value as { demoMode: string }).demoMode).toBe('auto');
    expect(migrateSettings({ demoMode: 'auto', [SETTINGS_SCHEMA_KEY]: 2 }).applied).toEqual([]);
  });

  it('drops the dispatch settings and nothing else', () => {
    const raw = { demoMode: 'on', sound: true, dispatch: { model: 'opus' }, [SETTINGS_SCHEMA_KEY]: 1 };
    expect(migrateSettings(raw).value).toEqual({ demoMode: 'on', sound: true, [SETTINGS_SCHEMA_KEY]: 1 });
    const none = { demoMode: 'on', [SETTINGS_SCHEMA_KEY]: 1 };
    expect(migrateSettings(none).value).toBe(none);
  });

  it('applies migrations in version order and never lowers a newer file version', () => {
    const order: number[] = [];
    const table: SettingsMigration[] = [3, 1, 2].map((to) => ({
      to,
      what: `m${to}`,
      apply: (raw) => {
        order.push(to);
        return { ...raw, [`m${to}`]: true };
      }
    }));
    expect(migrateSettings({ [SETTINGS_SCHEMA_KEY]: 1 }, table)).toMatchObject({ from: 1, version: 3, value: { m2: true, m3: true } });
    expect(order).toEqual([2, 3]);
    expect(migrateSettings({ [SETTINGS_SCHEMA_KEY]: 9 }, table)).toMatchObject({ from: 9, version: 9, applied: [] });
  });

  it('the table is ordered by version and the current version is its last entry', () => {
    const tos = SETTINGS_MIGRATIONS.map((m) => m.to);
    expect(tos).toEqual([...tos].sort((a, b) => a - b));
    expect(new Set(tos).size).toBe(tos.length);
    expect(SETTINGS_SCHEMA_VERSION).toBe(tos.at(-1));
  });
});

describe('settings store migration', () => {
  it("migrates a 0.2.1 file once: 'auto' -> 'off', dispatch dropped, written back with the schema version", async () => {
    const file = settingsFile(V021_FILE);
    logs.length = 0;
    const s1 = await open(file);
    expect(s1.get().demoMode).toBe('off');
    expect('dispatch' in s1.get()).toBe(false);
    // other values and the token are kept
    expect(s1.get()).toMatchObject({ locale: 'zh-CN', onboardingDone: true, hooks: { token: 'TOKEN_from_disk_0123456789' } });
    expect(logs.some((l) => new RegExp(`migrated settings to schema ${SETTINGS_SCHEMA_VERSION}`).test(l))).toBe(true);
    await s1.flush();
    expect(onDisk(file)).toMatchObject({ demoMode: 'off', [SETTINGS_SCHEMA_KEY]: SETTINGS_SCHEMA_VERSION });
    expect('dispatch' in onDisk(file)).toBe(false);
    // the schema version is a property of the file, not a setting
    expect(SETTINGS_SCHEMA_KEY in s1.get()).toBe(false);

    // the user then chooses 'auto' on purpose: it is not migrated again
    s1.update({ demoMode: 'auto' });
    await s1.flush();
    const s2 = await open(file);
    expect(s2.get().demoMode).toBe('auto');
  });

  it("keeps an explicit 'on'", async () => {
    const file = settingsFile({ ...V021_FILE, demoMode: 'on' });
    const s = await open(file);
    expect(s.get().demoMode).toBe('on');
    await s.flush();
    expect(onDisk(file)).toMatchObject({ demoMode: 'on', [SETTINGS_SCHEMA_KEY]: SETTINGS_SCHEMA_VERSION });
  });

  it('a new install starts with demo mode off and the current schema version', async () => {
    const file = settingsFile();
    const s = await open(file);
    expect(s.get().demoMode).toBe('off');
    await s.flush();
    expect(onDisk(file)).toMatchObject({ demoMode: 'off', [SETTINGS_SCHEMA_KEY]: SETTINGS_SCHEMA_VERSION });
  });

  it('(v0.3.0) "finished a turn" notifications: off for a new install, a stored choice is kept, no migration', async () => {
    // the file cannot tell a chosen `true` from 0.2.1's default `true` (it writes every key), so
    // only the default for a missing key changes
    expect(defaultSettings().notifications).toEqual({ waiting: true, finished: false });
    const fresh = await open(settingsFile());
    expect(fresh.get().notifications.finished).toBe(false);
    const old = await open(settingsFile(V021_FILE));
    expect(old.get().notifications).toEqual({ waiting: true, finished: true });
    const chosenOff = await open(settingsFile({ ...V021_FILE, notifications: { waiting: false, finished: false } }));
    expect(chosenOff.get().notifications).toEqual({ waiting: false, finished: false });
    // a file without the key (hand-edited, or any older writer) gets the new default
    const { notifications: _n, ...noKey } = V021_FILE;
    const missing = await open(settingsFile(noKey));
    expect(missing.get().notifications).toEqual({ waiting: true, finished: false });
    expect(SETTINGS_MIGRATIONS.some((m) => /notif/i.test(m.what))).toBe(false);
  });

  it('a file from a newer release is not migrated and keeps its version', async () => {
    const file = settingsFile({ ...V021_FILE, [SETTINGS_SCHEMA_KEY]: SETTINGS_SCHEMA_VERSION + 5 });
    const s = await open(file);
    expect(s.get().demoMode).toBe('auto');
    s.update({ sound: true });
    await s.flush();
    expect(onDisk(file)[SETTINGS_SCHEMA_KEY]).toBe(SETTINGS_SCHEMA_VERSION + 5);
  });

  it('the written file reads back through the plain sanitizer, schemaVersion ignored', async () => {
    const file = settingsFile(V021_FILE);
    const s = await open(file);
    await s.flush();
    const text = readFileSync(file, 'utf8');
    const again = sanitizeSettings(JSON.parse(text));
    expect(again).toEqual(s.get());
    expect(SETTINGS_SCHEMA_KEY in again).toBe(false);
  });

  it('downgrade: 0.2.1 loads the written file (its own sanitizer), dispatch back at its defaults', async () => {
    const file = settingsFile(V021_FILE);
    const s = await open(file);
    s.update({ sound: true, widget: { enabled: true } });
    await s.flush();
    const text = readFileSync(file, 'utf8');
    expect('dispatch' in JSON.parse(text)).toBe(false);
    // 0.2.1 loads with `sanitizeSettings(JSON.parse(text))`: unknown keys dropped, missing ones defaulted
    const asOld = v021.sanitizeSettings(JSON.parse(text));
    const oldDefaults = v021.defaultSettings();
    expect(Object.keys(asOld).sort()).toEqual(Object.keys(oldDefaults).sort());
    expect(asOld.dispatch).toEqual(oldDefaults.dispatch);
    expect(SETTINGS_SCHEMA_KEY in asOld).toBe(false);
    // everything 0.2.1 knows keeps the value this version wrote
    const now = s.get() as unknown as Record<string, unknown>;
    for (const k of Object.keys(oldDefaults).filter((x) => x !== 'dispatch')) expect(asOld[k], k).toEqual(now[k]);
    // and 0.2.1 writes back what it loaded; this version reads that again without loss
    const back = await open(settingsFile(asOld));
    expect(back.get()).toEqual(s.get());
  });
});

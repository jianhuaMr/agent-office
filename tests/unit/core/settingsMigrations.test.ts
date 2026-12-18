/**
 * settings.json schema version + one-time migrations: demo mode 'auto' (the old default) becomes
 * 'off' exactly once, an explicit 'on' is kept, and the file stays readable by releases that do
 * not know `schemaVersion` (they ignore unknown keys).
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
  demoMode: 'auto',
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
    expect(r.applied).toEqual([]);
    expect((r.value as { demoMode: string }).demoMode).toBe('auto');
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
  it("migrates a 0.2.1 file once: 'auto' -> 'off', written back with the schema version", async () => {
    const file = settingsFile(V021_FILE);
    logs.length = 0;
    const s1 = await open(file);
    expect(s1.get().demoMode).toBe('off');
    // other values and the token are kept
    expect(s1.get()).toMatchObject({ locale: 'zh-CN', onboardingDone: true, hooks: { token: 'TOKEN_from_disk_0123456789' } });
    expect(logs.some((l) => /migrated settings to schema 1/.test(l))).toBe(true);
    await s1.flush();
    expect(onDisk(file)).toMatchObject({ demoMode: 'off', [SETTINGS_SCHEMA_KEY]: SETTINGS_SCHEMA_VERSION });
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

  it('a file from a newer release is not migrated and keeps its version', async () => {
    const file = settingsFile({ ...V021_FILE, [SETTINGS_SCHEMA_KEY]: SETTINGS_SCHEMA_VERSION + 5 });
    const s = await open(file);
    expect(s.get().demoMode).toBe('auto');
    s.update({ sound: true });
    await s.flush();
    expect(onDisk(file)[SETTINGS_SCHEMA_KEY]).toBe(SETTINGS_SCHEMA_VERSION + 5);
  });

  it('the written file reads back through the plain sanitizer (what 0.2.1 runs), schemaVersion ignored', async () => {
    const file = settingsFile(V021_FILE);
    const s = await open(file);
    await s.flush();
    const text = readFileSync(file, 'utf8');
    // 0.2.1 loads with `sanitizeSettings(JSON.parse(text))`: unknown keys are dropped
    const asOld = sanitizeSettings(JSON.parse(text));
    expect(asOld).toEqual(s.get());
    expect(SETTINGS_SCHEMA_KEY in asOld).toBe(false);
  });
});

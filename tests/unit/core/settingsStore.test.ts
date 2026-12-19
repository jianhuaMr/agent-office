import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultSettings } from '@shared/settings';
import { createSettingsStore, generateHookToken, resolveLocale } from '../../../src/main/core/settingsStore';
import { SETTINGS_SCHEMA_KEY, SETTINGS_SCHEMA_VERSION } from '../../../src/main/core/settingsMigrations';
import { tempDir, waitFor } from './helpers';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function dir(): string {
  const d = tempDir('ao-settings-');
  dirs.push(d);
  return d;
}
const noLog = (): void => {};

describe('settingsStore', () => {
  it('generates a url-safe hook token', () => {
    const a = generateHookToken();
    const b = generateHookToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(a).not.toBe(b);
  });

  it('resolves the UI locale', () => {
    expect(resolveLocale('auto', 'zh-CN')).toBe('zh-CN');
    expect(resolveLocale('auto', 'zh-TW')).toBe('zh-CN');
    expect(resolveLocale('auto', 'en-US')).toBe('en');
    expect(resolveLocale('auto', 'de')).toBe('en');
    expect(resolveLocale('en', 'zh-CN')).toBe('en');
    expect(resolveLocale('zh-CN', 'en-US')).toBe('zh-CN');
  });

  it('round-trips through settings.json and persists the generated token', async () => {
    const d = dir();
    const file = join(d, 'settings.json');
    const s1 = await createSettingsStore({ filePath: file, systemLocale: () => 'en-US', debounceMs: 10, log: noLog });
    const token = s1.get().hooks.token;
    expect(token).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(s1.filePath).toBe(file);
    // the generated token is written even without updates
    await waitFor(() => existsSync(file));
    s1.update({ locale: 'zh-CN', doneHoldSeconds: 42, nicknames: { abc: 'Boss' } });
    await s1.flush();
    const onDisk = JSON.parse(readFileSync(file, 'utf8'));
    expect(onDisk).toMatchObject({ locale: 'zh-CN', doneHoldSeconds: 42, nicknames: { abc: 'Boss' }, hooks: { token } });

    const s2 = await createSettingsStore({ dir: d, systemLocale: () => 'en-US', log: noLog });
    expect(s2.get()).toEqual(s1.get());
    expect(s2.locale()).toBe('zh-CN');
    // no temp files left behind
    expect(readdirSync(d)).toEqual(['settings.json']);
  });

  it('debounces writes and notifies listeners with (next, prev)', async () => {
    const d = dir();
    const file = join(d, 'settings.json');
    const s = await createSettingsStore({ filePath: file, systemLocale: () => 'en', debounceMs: 80, log: noLog });
    await s.flush();
    const calls: [number, number][] = [];
    const off = s.onChange((next, prev) => calls.push([next.doneHoldSeconds, prev.doneHoldSeconds]));
    s.update({ doneHoldSeconds: 30 });
    s.update({ doneHoldSeconds: 31 });
    s.update({ doneHoldSeconds: 31 }); // no change -> no notification
    s.update({ doneHoldSeconds: 32 });
    expect(calls).toEqual([
      [30, defaultSettings().doneHoldSeconds],
      [31, 30],
      [32, 31]
    ]);
    expect(JSON.parse(readFileSync(file, 'utf8')).doneHoldSeconds).toBe(defaultSettings().doneHoldSeconds);
    await waitFor(() => JSON.parse(readFileSync(file, 'utf8')).doneHoldSeconds === 32, 2000);
    off();
    s.update({ doneHoldSeconds: 33 });
    expect(calls).toHaveLength(3);
    await s.flush();
  });

  it('sanitizes patches (invalid values ignored, token never emptied)', async () => {
    const s = await createSettingsStore({ systemLocale: () => 'en', log: noLog });
    const token = s.get().hooks.token;
    s.update({ doneHoldSeconds: -5, historyHours: 'x' as never, hooks: { token: '' }, locale: 'xx' as never });
    expect(s.get().doneHoldSeconds).toBe(1); // clamped
    expect(s.get().historyHours).toBe(defaultSettings().historyHours);
    expect(s.get().hooks.token.length).toBeGreaterThan(0);
    expect([token, s.get().hooks.token].every((t) => t.length === 24)).toBe(true);
    expect(s.get().locale).toBe('auto');
  });

  it('moves a corrupt file aside and starts from defaults', async () => {
    const d = dir();
    const file = join(d, 'settings.json');
    writeFileSync(file, '{ not json');
    const logs: string[] = [];
    const s = await createSettingsStore({ filePath: file, systemLocale: () => 'zh-CN', debounceMs: 5, log: (m) => logs.push(m) });
    expect(s.get()).toEqual({ ...defaultSettings(), hooks: { ...defaultSettings().hooks, token: s.get().hooks.token } });
    expect(s.locale()).toBe('zh-CN');
    expect(logs.some((l) => l.includes('corrupt'))).toBe(true);
    await waitFor(() => existsSync(file));
    await s.flush();
    expect(readdirSync(d).some((f) => f.startsWith('settings.json.corrupt-'))).toBe(true);
    expect(JSON.parse(readFileSync(file, 'utf8')).hooks.token).toBe(s.get().hooks.token);
  });

  it('keeps unknown/partial files usable (merged over defaults)', async () => {
    const d = dir();
    const file = join(d, 'settings.json');
    writeFileSync(file, JSON.stringify({ demoMode: 'off', hooks: { token: 'tok-from-disk' }, bogus: 1 }));
    const s = await createSettingsStore({ filePath: file, systemLocale: () => 'en', log: noLog });
    expect(s.get().demoMode).toBe('off');
    expect(s.get().hooks.token).toBe('tok-from-disk');
    expect(s.get().doneHoldSeconds).toBe(defaultSettings().doneHoldSeconds);
    expect((s.get() as unknown as Record<string, unknown>).bogus).toBeUndefined();
  });

  it('works in memory without a file path', async () => {
    const s = await createSettingsStore({ systemLocale: () => 'en-GB', log: noLog });
    expect(s.filePath).toBe('');
    s.update({ demoMode: 'on' });
    await s.flush();
    expect(s.get().demoMode).toBe('on');
    expect(s.locale()).toBe('en');
  });
});

describe('settingsStore.flushSync (system shutdown)', () => {
  it('writes pending changes before returning, atomically, and only when something is pending', async () => {
    const d = dir();
    const file = join(d, 'settings.json');
    const s = await createSettingsStore({ filePath: file, systemLocale: () => 'en', debounceMs: 60_000, log: noLog });
    await s.flush(); // the generated token
    const before = readFileSync(file, 'utf8');
    s.flushSync?.();
    expect(readFileSync(file, 'utf8')).toBe(before); // nothing pending: untouched
    s.update({ doneHoldSeconds: 77 });
    expect(JSON.parse(readFileSync(file, 'utf8')).doneHoldSeconds).not.toBe(77); // still debounced
    s.flushSync?.();
    expect(JSON.parse(readFileSync(file, 'utf8')).doneHoldSeconds).toBe(77);
    expect(readdirSync(d)).toEqual(['settings.json']);
  });

  it('writes the same snapshot as the normal write (schemaVersion included), so migrations never run twice', async () => {
    const d = dir();
    const file = join(d, 'settings.json');
    const s = await createSettingsStore({ filePath: file, systemLocale: () => 'en', debounceMs: 60_000, log: noLog });
    s.update({ demoMode: 'auto' }); // chosen after the migration that turned the old default 'auto' into 'off'
    s.flushSync?.();
    const viaSync = readFileSync(file, 'utf8');
    expect(JSON.parse(viaSync)[SETTINGS_SCHEMA_KEY]).toBe(SETTINGS_SCHEMA_VERSION);
    expect(JSON.parse(viaSync).demoMode).toBe('auto');
    // byte-identical to what the debounced async write produces for the same state
    s.update({ demoMode: 'off' });
    await s.flush();
    s.update({ demoMode: 'auto' });
    await s.flush();
    expect(readFileSync(file, 'utf8')).toBe(viaSync);
    // the next launch reads it as current: the user's 'auto' survives
    s.update({ doneHoldSeconds: 42 });
    s.flushSync?.();
    const migrations: string[] = [];
    const again = await createSettingsStore({ filePath: file, systemLocale: () => 'en', log: (l) => migrations.push(l) });
    expect(again.get().demoMode).toBe('auto');
    expect(again.get().doneHoldSeconds).toBe(42);
    expect(migrations.filter((l) => /migrated/.test(l))).toEqual([]);
  });
});

describe('settingsStore: startup problems (v0.3.0)', () => {
  it('a corrupt or unreadable settings.json is reported (defaults are used)', async () => {
    const d = dir();
    writeFileSync(join(d, 'settings.json'), '{ not json');
    const issues: unknown[] = [];
    const s = await createSettingsStore({ dir: d, systemLocale: () => 'en', log: noLog, onLoadIssue: (e) => issues.push(e) });
    expect(s.get().locale).toBe(defaultSettings().locale);
    expect(issues).toEqual(['corrupt']);

    const d2 = dir();
    mkdirSync(join(d2, 'settings.json')); // a folder where the file should be: EISDIR
    const issues2: unknown[] = [];
    await createSettingsStore({ dir: d2, systemLocale: () => 'en', log: noLog, retryDelaysMs: [], onLoadIssue: (e) => issues2.push(e) });
    expect((issues2[0] as { code?: string }).code).toBe('EISDIR');
  });

  it('a settings.json that exists but cannot be read is never written over; the token stays unknown', async () => {
    const d = dir();
    const file = join(d, 'settings.json');
    const original = JSON.stringify({ locale: 'zh-CN', sound: true, hooks: { enabled: true, token: 'the-real-token-of-the-hooks' } });
    writeFileSync(file, original);
    let reads = 0;
    const busy = async (): Promise<string> => {
      reads++;
      throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    };
    const issues: unknown[] = [];
    const s = await createSettingsStore({
      filePath: file,
      systemLocale: () => 'en',
      debounceMs: 1,
      log: noLog,
      readFile: busy,
      retryDelaysMs: [1, 1, 1],
      generateToken: () => 'a-made-up-token-000000',
      onLoadIssue: (e) => issues.push(e)
    });
    expect(reads).toBe(4); // tried again before giving up
    expect((issues[0] as { code?: string }).code).toBe('EBUSY');
    expect(s.unreadable).toBe(true);
    expect(s.filePath).toBe(file); // the other stores next to it still find their folder
    expect(s.get().locale).toBe(defaultSettings().locale);
    // no token is made up: the hooks status must not judge the installed entries by it
    expect(s.get().hooks.token).toBe('');
    s.update({ sound: true, doneHoldSeconds: 42 });
    expect(s.get().hooks.token).toBe('');
    expect(s.get().doneHoldSeconds).toBe(42); // works in memory for this run
    await new Promise((r) => setTimeout(r, 30));
    await s.flush();
    s.flushSync?.();
    expect(readFileSync(file, 'utf8')).toBe(original);
    expect(readdirSync(d)).toEqual(['settings.json']);
  });

  it('a read that fails once and then works loads the file as usual', async () => {
    const d = dir();
    const file = join(d, 'settings.json');
    writeFileSync(file, JSON.stringify({ doneHoldSeconds: 42, hooks: { token: 'the-real-token-of-the-hooks' } }));
    let reads = 0;
    const flaky = async (p: string): Promise<string> => {
      if (reads++ === 0) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
      return readFileSync(p, 'utf8');
    };
    const issues: unknown[] = [];
    const s = await createSettingsStore({ filePath: file, systemLocale: () => 'en', log: noLog, readFile: flaky, retryDelaysMs: [1], onLoadIssue: (e) => issues.push(e) });
    expect(issues).toEqual([]);
    expect(s.unreadable).toBe(false);
    expect(s.get().doneHoldSeconds).toBe(42);
    expect(s.get().hooks.token).toBe('the-real-token-of-the-hooks');
  });

  it('a missing file is the first run, not a problem', async () => {
    const issues: unknown[] = [];
    await createSettingsStore({ dir: dir(), systemLocale: () => 'en', log: noLog, onLoadIssue: (e) => issues.push(e) });
    expect(issues).toEqual([]);
  });

  it('inMemory: never touches the disk, even with a path given', async () => {
    const d = dir();
    const s = await createSettingsStore({ inMemory: true, filePath: join(d, 'settings.json'), systemLocale: () => 'en', debounceMs: 1, log: noLog });
    expect(s.filePath).toBe('');
    s.update({ sound: true });
    await s.flush();
    s.flushSync?.();
    expect(readdirSync(d)).toEqual([]);
    expect(s.get().sound).toBe(true);
  });
});

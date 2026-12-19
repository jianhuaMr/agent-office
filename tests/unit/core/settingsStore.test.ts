import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultSettings } from '@shared/settings';
import { createSettingsStore, generateHookToken, resolveLocale } from '../../../src/main/core/settingsStore';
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

  it('a settings.json that exists but cannot be read is never written over; the token stays unknown', async () => {
    const d = dir();
    const file = join(d, 'settings.json');
    const original = JSON.stringify({ locale: 'zh-CN', sound: true, hooks: { enabled: true, token: 'the-real-token-of-the-hooks' } });
    writeFileSync(file, original);
    for (const code of ['EBUSY', 'EPERM', 'EACCES']) {
      let reads = 0;
      const busy = async (): Promise<string> => {
        reads++;
        throw Object.assign(new Error(`${code}: resource busy or locked`), { code });
      };
      const logs: string[] = [];
      const s = await createSettingsStore({
        filePath: file,
        systemLocale: () => 'en',
        debounceMs: 1,
        log: (m) => logs.push(m),
        readFile: busy,
        retryDelaysMs: [1, 1, 1],
        generateToken: () => 'a-made-up-token-000000'
      });
      expect(reads).toBe(4); // tried again before giving up
      expect(logs.some((l) => l.includes(code))).toBe(true);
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
      expect(readFileSync(file, 'utf8')).toBe(original);
      expect(readdirSync(d)).toEqual(['settings.json']);
    }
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
    const s = await createSettingsStore({ filePath: file, systemLocale: () => 'en', log: noLog, readFile: flaky, retryDelaysMs: [1] });
    expect(reads).toBe(2);
    expect(s.unreadable).toBe(false);
    expect(s.get().doneHoldSeconds).toBe(42);
    expect(s.get().hooks.token).toBe('the-real-token-of-the-hooks');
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

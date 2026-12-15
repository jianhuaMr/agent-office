import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  HooksInstaller,
  OFFICE_HOOK_EVENTS,
  allowedUrlPattern,
  applyInstall,
  applyUninstall,
  buildHookUrl,
  inspectHooks,
  isOurHookUrl
} from '../../../src/main/linkage/hooks/installer';

const TOKEN = 'tok_ABCdef123-xyz';

let dir: string;
let port: number;
let installer: HooksInstaller;
const settingsFile = (): string => join(dir, 'settings.json');
const read = (): Record<string, any> => JSON.parse(readFileSync(settingsFile(), 'utf8')) as Record<string, any>;
const backups = (): string[] => readdirSync(dir).filter((n) => n.startsWith('settings.json.agent-office.bak.'));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ao-installer-'));
  port = 47821;
  let tick = 0;
  installer = new HooksInstaller({
    configDir: () => dir,
    url: () => buildHookUrl(port, TOKEN),
    token: () => TOKEN,
    now: () => new Date(Date.UTC(2026, 11, 15, 1, 2, 3, tick++)),
    log: () => {}
  });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const USER_SETTINGS = {
  model: 'opus',
  permissions: { allow: ['Bash(npm test)'], deny: [] },
  hooks: {
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo pre', timeout: 5 }] }],
    Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }],
    PostToolUse: [{ matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'prettier --write' }] }]
  },
  statusLine: { type: 'command', command: 'echo hi' },
  zzzLast: true
};

describe('pure helpers', () => {
  it('recognizes our URLs on any port, only with our token', () => {
    expect(isOurHookUrl(`http://127.0.0.1:1234/hooks/${TOKEN}`, TOKEN)).toBe(true);
    expect(isOurHookUrl(`http://localhost:47821/hooks/${TOKEN}`, TOKEN)).toBe(true);
    expect(isOurHookUrl(`http://127.0.0.1:47821/hooks/other`, TOKEN)).toBe(false);
    expect(isOurHookUrl(`http://example.com:47821/hooks/${TOKEN}`, TOKEN)).toBe(false);
    expect(isOurHookUrl(`http://127.0.0.1:47821/hooks/${TOKEN}/x`, TOKEN)).toBe(false);
    expect(isOurHookUrl('not a url', TOKEN)).toBe(false);
    expect(isOurHookUrl(42, TOKEN)).toBe(false);
  });

  it('writes the matcher only for tool events', () => {
    const out = applyInstall({}, buildHookUrl(port, TOKEN), TOKEN) as { hooks: Record<string, any[]> };
    for (const ev of OFFICE_HOOK_EVENTS) {
      expect(out.hooks[ev]).toHaveLength(1);
      const group = out.hooks[ev]![0];
      expect(group.hooks).toEqual([{ type: 'http', url: `http://127.0.0.1:47821/hooks/${TOKEN}`, timeout: 2 }]);
      if (['PreToolUse', 'PostToolUse', 'PostToolUseFailure'].includes(ev)) expect(group.matcher).toBe('*');
      else expect('matcher' in group).toBe(false);
    }
  });

  it('install is a pure function (input untouched) and uninstall reverts it exactly', () => {
    const input = structuredClone(USER_SETTINGS);
    const installed = applyInstall(input, buildHookUrl(port, TOKEN), TOKEN);
    expect(input).toEqual(USER_SETTINGS);
    expect(applyUninstall(installed, TOKEN)).toEqual(USER_SETTINGS);
  });

  it('inspect reports exact/present events and ports', () => {
    const s = applyInstall({}, buildHookUrl(5000, TOKEN), TOKEN);
    const info = inspectHooks(s, buildHookUrl(port, TOKEN), TOKEN);
    expect(info.exact).toEqual([]);
    expect(info.present).toHaveLength(OFFICE_HOOK_EVENTS.length);
    expect(info.ports).toEqual([5000]);
  });
});

describe('HooksInstaller on a temp config dir', () => {
  it('creates settings.json when missing (no backup) and reports installed', async () => {
    const preview = await installer.preview();
    expect(preview.creates).toBe(true);
    expect(preview.before).toBe('');
    expect(existsSync(settingsFile())).toBe(false); // preview never writes

    const res = await installer.install();
    expect(res.changed).toBe(true);
    expect(res.backupPath).toBeUndefined();
    const text = readFileSync(settingsFile(), 'utf8');
    expect(text).toBe(preview.after);
    expect(text.endsWith('}\n')).toBe(true);
    expect(text).toContain('\n  "hooks": {\n    "SessionStart": [');
    expect(Object.keys(read().hooks)).toEqual([...OFFICE_HOOK_EVENTS]);
    expect(backups()).toEqual([]);

    const st = await installer.status();
    expect(st).toMatchObject({ installed: true, partial: false, settingsPath: settingsFile(), ports: [47821] });
  });

  it('creates the config dir itself when needed', async () => {
    rmSync(dir, { recursive: true, force: true });
    await installer.install();
    expect(read().hooks.Stop).toHaveLength(1);
  });

  it('preserves unrelated settings, hooks and key order; backs up first', async () => {
    const original = JSON.stringify(USER_SETTINGS, null, 4); // user formatting differs
    writeFileSync(settingsFile(), original);
    const res = await installer.install();
    expect(res.changed).toBe(true);
    expect(res.backupPath).toBeDefined();
    expect(readFileSync(res.backupPath!, 'utf8')).toBe(original);
    expect(backups()).toHaveLength(1);
    expect(backups()[0]).toMatch(/^settings\.json\.agent-office\.bak\.\d{8}T\d{9}Z$/);

    const s = read();
    expect(Object.keys(s)).toEqual(['model', 'permissions', 'hooks', 'statusLine', 'zzzLast']);
    expect(s.permissions).toEqual(USER_SETTINGS.permissions);
    expect(s.statusLine).toEqual(USER_SETTINGS.statusLine);
    // user hooks kept first, ours appended
    expect(s.hooks.PreToolUse[0]).toEqual(USER_SETTINGS.hooks.PreToolUse[0]);
    expect(s.hooks.PreToolUse[1].hooks[0].type).toBe('http');
    expect(s.hooks.Stop[0]).toEqual(USER_SETTINGS.hooks.Stop[0]);
    expect(s.hooks.PostToolUse[0]).toEqual(USER_SETTINGS.hooks.PostToolUse[0]);
    expect(Object.keys(s.hooks).slice(0, 3)).toEqual(['PreToolUse', 'Stop', 'PostToolUse']);
  });

  it('is idempotent: a second install changes nothing and makes no backup', async () => {
    writeFileSync(settingsFile(), JSON.stringify(USER_SETTINGS, null, 2) + '\n');
    await installer.install();
    const after1 = readFileSync(settingsFile(), 'utf8');
    const res2 = await installer.install();
    expect(res2.changed).toBe(false);
    expect(readFileSync(settingsFile(), 'utf8')).toBe(after1);
    expect(backups()).toHaveLength(1);
    // exactly one entry of ours per event
    const s = read();
    for (const ev of OFFICE_HOOK_EVENTS) {
      const ours = (s.hooks[ev] as any[]).flatMap((g) => g.hooks).filter((h: any) => isOurHookUrl(h.url, TOKEN));
      expect(ours).toHaveLength(1);
    }
  });

  it('handles a port change by updating our entries in place', async () => {
    writeFileSync(settingsFile(), JSON.stringify(USER_SETTINGS, null, 2) + '\n');
    await installer.install();
    port = 47825;
    expect((await installer.status())).toMatchObject({ installed: false, partial: true, ports: [47821] });
    const res = await installer.install();
    expect(res.changed).toBe(true);
    const s = read();
    expect(s.hooks.PreToolUse).toHaveLength(2);
    expect(s.hooks.PreToolUse[1].hooks[0].url).toBe(`http://127.0.0.1:47825/hooks/${TOKEN}`);
    const all = JSON.stringify(s);
    expect(all).not.toContain('47821');
    expect(await installer.status()).toMatchObject({ installed: true, partial: false, ports: [47825] });
  });

  it('repairs a hand-edited entry of ours (merged into a user group)', async () => {
    writeFileSync(
      settingsFile(),
      JSON.stringify({
        hooks: {
          Stop: [{ hooks: [{ type: 'command', command: 'say done' }, { type: 'http', url: `http://127.0.0.1:1/hooks/${TOKEN}` }] }]
        }
      })
    );
    await installer.install();
    const s = read();
    expect(s.hooks.Stop).toEqual([
      { hooks: [{ type: 'command', command: 'say done' }] },
      { hooks: [{ type: 'http', url: `http://127.0.0.1:47821/hooks/${TOKEN}`, timeout: 2 }] }
    ]);
  });

  it('uninstall removes only ours and cleans up what became empty', async () => {
    writeFileSync(settingsFile(), JSON.stringify(USER_SETTINGS, null, 2) + '\n');
    await installer.install();
    const res = await installer.uninstall();
    expect(res.changed).toBe(true);
    expect(read()).toEqual(USER_SETTINGS);
    expect(await installer.status()).toMatchObject({ installed: false, partial: false });
  });

  it('uninstall deletes the hooks object when only ours were there, keeps untouched empties', async () => {
    writeFileSync(settingsFile(), JSON.stringify({ theme: 'dark' }));
    await installer.install();
    await installer.uninstall();
    expect(read()).toEqual({ theme: 'dark' });

    // an empty list for an event we never use is left alone
    writeFileSync(settingsFile(), JSON.stringify({ hooks: { Setup: [] } }));
    await installer.install();
    await installer.uninstall();
    expect(read()).toEqual({ hooks: { Setup: [] } });

    // a list that only became empty through our removal is dropped (same meaning as absent)
    writeFileSync(settingsFile(), JSON.stringify({ hooks: { Stop: [] }, x: 1 }));
    await installer.install();
    await installer.uninstall();
    expect(read()).toEqual({ x: 1 });
  });

  it('uninstall without settings.json or without our hooks writes nothing', async () => {
    expect((await installer.uninstall()).changed).toBe(false);
    expect(existsSync(settingsFile())).toBe(false);
    const text = JSON.stringify(USER_SETTINGS, null, 4);
    writeFileSync(settingsFile(), text);
    expect((await installer.uninstall()).changed).toBe(false);
    expect(readFileSync(settingsFile(), 'utf8')).toBe(text);
    expect(backups()).toEqual([]);
  });

  it('refuses invalid JSON without writing or backing up', async () => {
    const broken = '{ "model": "opus", // comment\n }';
    writeFileSync(settingsFile(), broken);
    await expect(installer.preview()).rejects.toThrow(/^SETTINGS_INVALID: settings\.json is not valid JSON/);
    await expect(installer.install()).rejects.toThrow(/SETTINGS_INVALID/);
    await expect(installer.uninstall()).rejects.toThrow(/SETTINGS_INVALID/);
    expect(readFileSync(settingsFile(), 'utf8')).toBe(broken);
    expect(backups()).toEqual([]);
    const st = await installer.status();
    expect(st.installed).toBe(false);
    expect(st.error).toMatch(/SETTINGS_INVALID/);
  });

  it('refuses non-object roots and malformed hooks', async () => {
    writeFileSync(settingsFile(), '[1,2]');
    await expect(installer.install()).rejects.toThrow(/must contain a JSON object/);
    writeFileSync(settingsFile(), '{"hooks": []}');
    await expect(installer.install()).rejects.toThrow(/"hooks" in settings.json is not an object/);
    writeFileSync(settingsFile(), '{"hooks": {"Stop": {}}}');
    await expect(installer.install()).rejects.toThrow(/"hooks.Stop" .* not an array/);
    expect(backups()).toEqual([]);
  });

  it('treats an empty file as {} and tolerates a BOM', async () => {
    writeFileSync(settingsFile(), '');
    await installer.install();
    expect(Object.keys(read())).toEqual(['hooks']);
    writeFileSync(settingsFile(), '﻿{"a":1}');
    await installer.install();
    expect(read().a).toBe(1);
  });

  it('adds our pattern to an existing allowedHttpHookUrls list and removes it on uninstall', async () => {
    writeFileSync(settingsFile(), JSON.stringify({ allowedHttpHookUrls: ['https://hooks.example.com/*'] }));
    await installer.install();
    expect(read().allowedHttpHookUrls).toEqual(['https://hooks.example.com/*', allowedUrlPattern(TOKEN)]);
    await installer.install(); // idempotent
    expect(read().allowedHttpHookUrls).toEqual(['https://hooks.example.com/*', allowedUrlPattern(TOKEN)]);
    await installer.uninstall();
    expect(read()).toEqual({ allowedHttpHookUrls: ['https://hooks.example.com/*'] });
  });

  it('keeps an empty allowedHttpHookUrls list (it means "no http hooks") and never creates one', async () => {
    writeFileSync(settingsFile(), JSON.stringify({ allowedHttpHookUrls: [] }));
    await installer.install();
    expect(read().allowedHttpHookUrls).toEqual([allowedUrlPattern(TOKEN)]);
    await installer.uninstall();
    expect(read()).toEqual({ allowedHttpHookUrls: [] });

    rmSync(settingsFile());
    await installer.install();
    expect('allowedHttpHookUrls' in read()).toBe(false);
  });

  it('only reports partial when some events are missing', async () => {
    const s = applyInstall({}, buildHookUrl(port, TOKEN), TOKEN) as { hooks: Record<string, unknown> };
    delete s.hooks.PreCompact;
    writeFileSync(settingsFile(), JSON.stringify(s));
    expect(await installer.status()).toMatchObject({ installed: false, partial: true });
    await installer.install();
    expect(await installer.status()).toMatchObject({ installed: true, partial: false });
  });

  it('keeps at most 10 backups', async () => {
    writeFileSync(settingsFile(), '{}');
    for (let i = 0; i < 14; i++) {
      await installer.install();
      await installer.uninstall();
    }
    expect(backups().length).toBe(10);
  });

  it('serializes concurrent operations', async () => {
    writeFileSync(settingsFile(), JSON.stringify(USER_SETTINGS));
    await Promise.all([installer.install(), installer.install(), installer.uninstall(), installer.install()]);
    expect(await installer.status()).toMatchObject({ installed: true });
  });

  it('never leaves temp files behind', async () => {
    mkdirSync(dir, { recursive: true });
    await installer.install();
    await installer.uninstall();
    expect(readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });
});

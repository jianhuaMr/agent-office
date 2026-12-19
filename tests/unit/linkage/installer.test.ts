import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync, mkdirSync, lstatSync, readlinkSync, symlinkSync, promises as fsPromises } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HookTransport } from '../../../src/shared/types';
import {
  HooksInstaller,
  type HookTarget,
  BASE_HOOK_EVENTS,
  OFFICE_HOOK_EVENTS,
  allowedUrlPattern,
  applyRemoveAll,
  applyRepair,
  isAnyOfOurHooks,
  ourCommandInfo,
  hookEventsFor,
  applyInstall,
  applyUninstall,
  buildHookCommand,
  buildHookUrl,
  chooseHookPort,
  detectJsonStyle,
  hooksVersionError,
  inspectHooks,
  isOurHookUrl,
  ourCommandPort,
  renameReplacing,
  resolveHookTransport,
  stringifySettings
} from '../../../src/main/linkage/hooks/installer';

const TOKEN = 'tok_ABCdef123-xyz';
const TOOL_EVENTS: readonly string[] = ['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest', 'PermissionDenied'];

let dir: string;
let port: number;
let transport: HookTransport;
let installer: HooksInstaller;
const http = (p: number = port): HookTarget => ({ transport: 'http', port: p, token: TOKEN });
const cmd = (p: number = port): HookTarget => ({ transport: 'command', port: p, token: TOKEN });
const settingsFile = (): string => join(dir, 'settings.json');
const read = (): Record<string, any> => JSON.parse(readFileSync(settingsFile(), 'utf8').replace(/^\uFEFF/, '')) as Record<string, any>;
const backups = (): string[] => readdirSync(dir).filter((n) => n.startsWith('settings.json.agent-office.bak.'));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ao-installer-'));
  port = 47821;
  transport = 'http';
  let tick = 0;
  installer = new HooksInstaller({
    configDir: () => dir,
    port: () => port,
    token: () => TOKEN,
    transport: () => transport,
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

  it('writes the matcher only for tool events; never PermissionRequest over http', () => {
    const out = applyInstall({}, http()) as { hooks: Record<string, any[]> };
    expect(Object.keys(out.hooks)).toEqual(OFFICE_HOOK_EVENTS.filter((e) => e !== 'PermissionRequest'));
    expect(hookEventsFor('http')).toEqual(Object.keys(out.hooks));
    for (const ev of hookEventsFor('http')) {
      expect(out.hooks[ev]).toHaveLength(1);
      const group = out.hooks[ev]![0];
      expect(group.hooks).toEqual([{ type: 'http', url: `http://127.0.0.1:47821/hooks/${TOKEN}`, timeout: 2 }]);
      if (TOOL_EVENTS.includes(ev)) expect(group.matcher).toBe('*');
      else expect('matcher' in group).toBe(false);
    }
  });

  it('install is a pure function (input untouched) and uninstall reverts it exactly', () => {
    const input = structuredClone(USER_SETTINGS);
    const installed = applyInstall(input, http());
    expect(input).toEqual(USER_SETTINGS);
    expect(applyUninstall(installed, TOKEN)).toEqual(USER_SETTINGS);
  });

  it('inspect reports exact/present events and ports', () => {
    const s = applyInstall({}, http(5000));
    const info = inspectHooks(s, port, TOKEN);
    expect(info.exact).toEqual([]);
    expect(info.present).toHaveLength(hookEventsFor('http').length);
    expect(info.ports).toEqual([5000]);
    expect(info.transports).toEqual(['http']);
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
    expect(Object.keys(read().hooks)).toEqual([...hookEventsFor('http')]);
    expect(backups()).toEqual([]);

    const st = await installer.status();
    expect(st).toMatchObject({ installed: true, updateAvailable: false, partial: false, settingsPath: settingsFile(), ports: [47821] });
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
    for (const ev of hookEventsFor('http')) {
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
    expect(readFileSync(settingsFile(), 'utf8').startsWith('\uFEFF')).toBe(true); // BOM kept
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
    const s = applyInstall({}, http()) as { hooks: Record<string, unknown> };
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

/* ------------------------------- WP5b: command transport ------------------------------- */

const COMMAND = (p: number): string =>
  `curl -s --noproxy '*' --connect-timeout 1 -m 2 -X POST -H 'Content-Type: application/json' --data-binary @- 'http://127.0.0.1:${p}/hooks/${TOKEN}' >/dev/null 2>&1 || true`;
/** the command 0.2.x wrote (no connect timeout): still ours */
const COMMAND_V02 = (p: number): string =>
  `curl -s --noproxy '*' -m 2 -X POST -H 'Content-Type: application/json' --data-binary @- 'http://127.0.0.1:${p}/hooks/${TOKEN}' >/dev/null 2>&1 || true`;
const ourHandlers = (s: Record<string, any>, ev: string): any[] =>
  ((s.hooks?.[ev] ?? []) as any[]).flatMap((g) => g.hooks).filter((h: any) => isOurHookUrl(h.url, TOKEN) || ourCommandPort(h.command, TOKEN) !== null);

describe('command transport (pure)', () => {
  it('builds the exact async command entry for every event', () => {
    expect(buildHookCommand(47821, TOKEN)).toBe(COMMAND(47821));
    const out = applyInstall({}, cmd()) as { hooks: Record<string, any[]> };
    expect(Object.keys(out.hooks)).toEqual([...OFFICE_HOOK_EVENTS]);
    for (const ev of OFFICE_HOOK_EVENTS) {
      expect(out.hooks[ev]).toHaveLength(1);
      const group = out.hooks[ev]![0];
      expect(group.hooks).toEqual([{ type: 'command', command: COMMAND(47821), async: true, timeout: 5 }]);
      if (TOOL_EVENTS.includes(ev)) expect(group.matcher).toBe('*');
      else expect('matcher' in group).toBe(false);
    }
  });

  it('recognizes only the exact shape with our token, on any port', () => {
    expect(ourCommandPort(COMMAND(1234), TOKEN)).toBe(1234);
    expect(ourCommandPort(COMMAND(1234), 'another_token_123456')).toBeNull();
    expect(ourCommandPort(COMMAND(1234).replace(' || true', ''), TOKEN)).toBeNull();
    expect(ourCommandPort(COMMAND(1234).replace('-m 2', '-m 9'), TOKEN)).toBeNull();
    expect(ourCommandPort(COMMAND(1234).replace(':1234/', ':12x4/'), TOKEN)).toBeNull();
    expect(ourCommandPort(`curl -d @- http://127.0.0.1:1234/hooks/${TOKEN}`, TOKEN)).toBeNull();
    expect(ourCommandPort(42, TOKEN)).toBeNull();
  });

  it('refuses unsafe tokens and ports before building anything (shell injection guard)', () => {
    const bad: Array<[number, string]> = [
      [47821, 'short_token'], // < 16
      [47821, "x'; rm -rf ~; echo '1234567890"],
      [47821, '$(touch /tmp/pwned)abcdefgh'],
      [47821, 'a'.repeat(65)],
      [80, TOKEN],
      [70000, TOKEN],
      [47821.5, TOKEN],
      [Number.NaN, TOKEN]
    ];
    for (const [p, tok] of bad) {
      expect(() => buildHookCommand(p, tok)).toThrow(/^HOOKS_TARGET_INVALID/);
      expect(() => applyInstall({}, { transport: 'command', port: p, token: tok })).toThrow(/^HOOKS_TARGET_INVALID/);
      expect(() => applyInstall({}, { transport: 'http', port: p, token: tok })).toThrow(/^HOOKS_TARGET_INVALID/);
    }
  });

  it('install is pure, idempotent, and uninstall reverts it exactly', () => {
    const input = structuredClone(USER_SETTINGS);
    const installed = applyInstall(input, cmd());
    expect(input).toEqual(USER_SETTINGS);
    expect(applyInstall(installed, cmd())).toEqual(installed);
    expect(applyUninstall(installed, TOKEN)).toEqual(USER_SETTINGS);
    // the user's own command hooks are never taken for ours
    expect(installed.hooks).toMatchObject({ PreToolUse: [USER_SETTINGS.hooks.PreToolUse[0], { matcher: '*' }] });
  });

  it('migrates http → command → http in place, leaving the user entries alone', () => {
    const viaHttp = applyInstall({ ...structuredClone(USER_SETTINGS), allowedHttpHookUrls: ['https://x.example/*'] }, http());
    expect((viaHttp.allowedHttpHookUrls as string[]).includes(allowedUrlPattern(TOKEN))).toBe(true);
    const viaCmd = applyInstall(viaHttp, cmd(47830)) as Record<string, any>;
    for (const ev of OFFICE_HOOK_EVENTS) {
      expect(ourHandlers(viaCmd, ev)).toEqual([{ type: 'command', command: COMMAND(47830), async: true, timeout: 5 }]);
    }
    expect(JSON.stringify(viaCmd)).not.toContain('"type":"http"');
    expect(viaCmd.allowedHttpHookUrls).toEqual(['https://x.example/*']);
    expect(viaCmd.hooks.PreToolUse[0]).toEqual(USER_SETTINGS.hooks.PreToolUse[0]);
    expect(viaCmd.hooks.Stop[0]).toEqual(USER_SETTINGS.hooks.Stop[0]);
    // same position as the http entries had
    expect(viaCmd.hooks.PreToolUse).toHaveLength(2);
    expect(inspectHooks(viaCmd, 47830, TOKEN)).toMatchObject({ transports: ['command'], ports: [47830] });

    const back = applyInstall(viaCmd, http()) as Record<string, any>;
    expect(back).toEqual(viaHttp);
    expect(applyUninstall(back, TOKEN)).toEqual({ ...USER_SETTINGS, allowedHttpHookUrls: ['https://x.example/*'] });
  });

  it('resolves auto: command where Claude Code can run it (curl / Git Bash), otherwise http; explicit choices win', () => {
    expect(resolveHookTransport('auto', 'linux', true)).toBe('command');
    expect(resolveHookTransport('auto', 'darwin', true)).toBe('command');
    expect(resolveHookTransport('auto', 'linux', false)).toBe('http');
    expect(resolveHookTransport('auto', 'win32', true)).toBe('command'); // Git Bash found
    expect(resolveHookTransport('auto', 'win32', false)).toBe('http');
    expect(resolveHookTransport('auto', 'freebsd', true)).toBe('http');
    expect(resolveHookTransport('http', 'linux', true)).toBe('http');
    expect(resolveHookTransport('command', 'win32', false)).toBe('command');
  });

  it('gates on Claude Code >= 2.1.75; unknown versions pass', () => {
    expect(hooksVersionError('2.1.74 (Claude Code)')).toBe('CLI_TOO_OLD:2.1.75');
    expect(hooksVersionError('2.1.63')).toBe('CLI_TOO_OLD:2.1.75');
    expect(hooksVersionError('v1.9.999')).toBe('CLI_TOO_OLD:2.1.75');
    expect(hooksVersionError('2.0.100')).toBe('CLI_TOO_OLD:2.1.75');
    expect(hooksVersionError('2.1.75')).toBeUndefined();
    expect(hooksVersionError('2.1.347 (Claude Code)')).toBeUndefined();
    expect(hooksVersionError('3.0.0')).toBeUndefined();
    expect(hooksVersionError(undefined)).toBeUndefined();
    expect(hooksVersionError('scripted E2E SDK (no Claude Code process)')).toBeUndefined();
    expect(hooksVersionError('2.1')).toBeUndefined();
  });
});

describe('HooksInstaller: command transport and file style', () => {
  it('installs command hooks, reports the transport, migrates from http in one write', async () => {
    const original = JSON.stringify(USER_SETTINGS, null, 2) + '\n';
    writeFileSync(settingsFile(), original);
    await installer.install();
    expect(await installer.status()).toMatchObject({ installed: true, partial: false, transport: 'http', ports: [47821] });

    transport = 'command';
    const preview = await installer.preview();
    expect(preview.transport).toBe('command');
    expect(preview.after).toContain('"async": true');
    expect(preview.after).not.toContain('"type": "http"');
    const res = await installer.install();
    expect(res.changed).toBe(true);
    expect(readFileSync(settingsFile(), 'utf8')).toBe(preview.after);
    expect(backups()).toHaveLength(2);
    expect(await installer.status()).toMatchObject({ installed: true, transport: 'command', ports: [47821] });
    expect((await installer.install()).changed).toBe(false); // idempotent

    await installer.uninstall();
    expect(readFileSync(settingsFile(), 'utf8')).toBe(original);
  });

  it('reports mixed transports as partial', async () => {
    const s = applyInstall({}, http()) as { hooks: Record<string, any[]> };
    s.hooks.Stop = (applyInstall({}, cmd()) as { hooks: Record<string, any[]> }).hooks.Stop!;
    writeFileSync(settingsFile(), JSON.stringify(s));
    const st = await installer.status();
    expect(st).toMatchObject({ installed: false, partial: true });
    expect(st.transport).toBeUndefined();
  });

  it('never writes when the target is unsafe', async () => {
    writeFileSync(settingsFile(), '{}');
    port = 80;
    await expect(installer.preview()).rejects.toThrow(/HOOKS_TARGET_INVALID/);
    await expect(installer.install()).rejects.toThrow(/HOOKS_TARGET_INVALID/);
    expect(readFileSync(settingsFile(), 'utf8')).toBe('{}');
    expect(backups()).toEqual([]);
  });

  it.each([
    ['4 spaces', JSON.stringify(USER_SETTINGS, null, 4) + '\n', '\n    "hooks": {'],
    ['tabs', JSON.stringify(USER_SETTINGS, null, '\t') + '\n', '\n\t"hooks": {'],
    ['no final newline', JSON.stringify(USER_SETTINGS, null, 2), '\n  "hooks": {'],
    ['CRLF', (JSON.stringify(USER_SETTINGS, null, 2) + '\n').replace(/\n/g, '\r\n'), '\r\n  "hooks": {'],
    ['BOM', '﻿' + JSON.stringify(USER_SETTINGS, null, 2) + '\n', '\n  "hooks": {']
  ])('keeps the file style (%s) and restores it byte for byte', async (_name, original, marker) => {
    writeFileSync(settingsFile(), original);
    for (const t of ['http', 'command'] as const) {
      transport = t;
      await installer.install();
      const text = readFileSync(settingsFile(), 'utf8');
      expect(text).toContain(marker);
      expect(text.endsWith('\n')).toBe(original.endsWith('\n'));
      expect(text.startsWith('﻿')).toBe(original.startsWith('﻿'));
      expect(text.includes('\r\n')).toBe(original.includes('\r\n'));
      expect(text.replace(/\r\n/g, '').includes('\n')).toBe(!original.includes('\r\n'));
    }
    await installer.uninstall();
    expect(readFileSync(settingsFile(), 'utf8')).toBe(original);
  });

  it('detects the style of the first indented line; defaults for new or flat files', () => {
    expect(detectJsonStyle('')).toEqual({ indent: '  ', eol: '\n', finalNewline: true, bom: false });
    expect(detectJsonStyle('{"a":1}')).toMatchObject({ indent: '  ', finalNewline: false });
    expect(detectJsonStyle('{\n   "a": {\n\t"b": 1}}\n')).toMatchObject({ indent: '   ', finalNewline: true });
    expect(detectJsonStyle('{\n\t"a": 1\n}')).toMatchObject({ indent: '\t', finalNewline: false });
    expect(stringifySettings({ a: [1] }, detectJsonStyle('{\r\n    "x": 0\r\n}'))).toBe('{\r\n    "a": [\r\n        1\r\n    ]\r\n}');
  });
});

describe('renameReplacing (Windows: a scanner may hold the file for a moment)', () => {
  const busy = (code: string) => Object.assign(new Error(`${code}: busy`), { code });

  it('retries EPERM / EACCES / EBUSY on win32, then succeeds', async () => {
    const real = fsPromises.rename.bind(fsPromises);
    let calls = 0;
    const spy = vi.spyOn(fsPromises, 'rename').mockImplementation(async (a, b) => {
      calls++;
      if (calls === 1) throw busy('EPERM');
      if (calls === 2) throw busy('EBUSY');
      return real(a, b);
    });
    writeFileSync(join(dir, 'a.tmp'), 'new');
    writeFileSync(join(dir, 'a.json'), 'old');
    await renameReplacing(join(dir, 'a.tmp'), join(dir, 'a.json'), 'win32');
    expect(calls).toBe(3);
    expect(readFileSync(join(dir, 'a.json'), 'utf8')).toBe('new');
    spy.mockRestore();
  });

  it('fails at once elsewhere and for other errors', async () => {
    let calls = 0;
    vi.spyOn(fsPromises, 'rename').mockImplementation(async () => {
      calls++;
      throw busy(calls === 1 ? 'EPERM' : 'ENOENT');
    });
    await expect(renameReplacing('/x', '/y', 'linux')).rejects.toThrow(/EPERM/);
    expect(calls).toBe(1);
    await expect(renameReplacing('/x', '/y', 'win32')).rejects.toThrow(/ENOENT/);
    expect(calls).toBe(2);
  });
});

describe('chooseHookPort', () => {
  it('the port the installed hooks use wins over the settings port (a moved port is never saved)', () => {
    expect(chooseHookPort([47822], 47821)).toBe(47822);
    expect(chooseHookPort([0, 47823, 47821], 47821)).toBe(47823);
    expect(chooseHookPort([], 47821)).toBe(47821);
    expect(chooseHookPort([70000, -1, 1.5], 47821)).toBe(47821);
  });
});

describe('entries left in another config dir (primary dir moved to a login-shell CLAUDE_CONFIG_DIR)', () => {
  let home: string;
  let work: string;
  const homeFile = (): string => join(home, 'settings.json');
  const make = (others: () => string[] = () => [home]): { before: HooksInstaller; after: HooksInstaller } => {
    const base = { port: () => port, token: () => TOKEN, transport: () => transport, log: () => {} };
    return {
      // what an earlier run wrote into: ~/.claude
      before: new HooksInstaller({ ...base, configDir: () => home }),
      // primary is now the login-shell dir; ~/.claude is "other"
      after: new HooksInstaller({ ...base, configDir: () => work, otherConfigDirs: others })
    };
  };
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'ao-installer-home-'));
    work = mkdtempSync(join(tmpdir(), 'ao-installer-work-'));
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  });

  it('status finds our entries there (partial, their port); uninstall restores that file exactly and keeps the rest', async () => {
    // the user's own file, in its own style (tabs, CRLF, no final newline)
    const original = JSON.stringify(USER_SETTINGS, null, '\t').replace(/\n/g, '\r\n');
    writeFileSync(homeFile(), original);
    const { before, after } = make();
    port = 47830;
    await before.install();
    port = 47821;
    expect(readFileSync(homeFile(), 'utf8')).not.toBe(original);

    const st = await after.status();
    expect(st).toMatchObject({ installed: false, partial: true, settingsPath: join(work, 'settings.json'), ports: [47830] });
    expect(st.elsewhere).toEqual([homeFile()]);

    const res = await after.uninstall();
    expect(res.changed).toBe(true);
    expect(readFileSync(homeFile(), 'utf8')).toBe(original); // byte for byte
    expect(existsSync(join(work, 'settings.json'))).toBe(false); // nothing created in the primary dir
    expect(readdirSync(home).filter((n) => n.startsWith('settings.json.agent-office.bak.')).length).toBeGreaterThan(0);
    expect(await after.status()).toMatchObject({ installed: false, partial: false, ports: [], elsewhere: [] });
  });

  it('install writes only the primary file; uninstall then removes ours from both', async () => {
    writeFileSync(homeFile(), JSON.stringify({ theme: 'dark' }, null, 2) + '\n');
    const { before, after } = make();
    await before.install();
    const homeWithOurs = readFileSync(homeFile(), 'utf8');
    await after.install();
    expect(readFileSync(homeFile(), 'utf8')).toBe(homeWithOurs); // install never touches the other dir
    const st = await after.status();
    expect(st).toMatchObject({ installed: true, partial: false, ports: [47821] });
    expect(st.elsewhere).toEqual([homeFile()]);
    await after.uninstall();
    expect(JSON.parse(readFileSync(homeFile(), 'utf8'))).toEqual({ theme: 'dark' });
    expect(JSON.parse(readFileSync(join(work, 'settings.json'), 'utf8'))).toEqual({});
  });

  it('only entries with our token count as installed; an earlier token\'s entries are leftovers the complete removal deletes', async () => {
    const leftover = { type: 'http', url: 'http://127.0.0.1:47821/hooks/an-earlier-token-123' };
    const notOurs = [
      { type: 'http', url: 'http://127.0.0.1:47821/hooks/short' }, // not a token we would make
      { type: 'http', url: 'http://example.com:47821/hooks/an-earlier-token-123' },
      { type: 'http', url: 'http://127.0.0.1:47821/hooks/an-earlier-token-123/x' },
      { type: 'command', command: 'curl http://127.0.0.1:47821/hooks/an-earlier-token-123' }
    ];
    const foreign = { hooks: { Stop: [{ hooks: [leftover, ...notOurs] }] } };
    writeFileSync(homeFile(), JSON.stringify(foreign));
    const { after } = make(() => [home, work]);
    expect(await after.status()).toMatchObject({ installed: false, partial: false, elsewhere: [], leftovers: 1 });
    expect((await after.uninstall()).changed).toBe(true);
    expect(JSON.parse(readFileSync(homeFile(), 'utf8'))).toEqual({ hooks: { Stop: [{ hooks: notOurs }] } });
    expect(await after.status()).toMatchObject({ leftovers: 0 });
    // an invalid other file does not block anything and is not rewritten
    writeFileSync(homeFile(), '{ not json');
    expect(await after.status()).toMatchObject({ partial: false, elsewhere: [] });
    await expect(after.uninstall()).resolves.toMatchObject({ changed: false });
    expect(readFileSync(homeFile(), 'utf8')).toBe('{ not json');
  });
});

describe('backups in the app\'s data folder; a linked settings.json stays a link (v0.3.0)', () => {
  let userData: string;
  let withBackupDir: HooksInstaller;
  beforeEach(() => {
    userData = mkdtempSync(join(tmpdir(), 'ao-userdata-'));
    let tick = 0;
    withBackupDir = new HooksInstaller({
      configDir: () => dir,
      port: () => port,
      token: () => TOKEN,
      transport: () => transport,
      backupDir: () => join(userData, 'hooks-backups'),
      now: () => new Date(Date.UTC(2026, 11, 15, 1, 2, 3, tick++)),
      log: () => {}
    });
  });
  afterEach(() => {
    rmSync(userData, { recursive: true, force: true });
  });
  const ourBackups = (): string[] => readdirSync(join(userData, 'hooks-backups')).filter((n) => n.startsWith('settings.json.agent-office.bak.'));

  it('backs up into the backup folder, adds nothing next to the user\'s file, keeps 10 there and leaves older backups alone', async () => {
    const original = JSON.stringify(USER_SETTINGS, null, 2);
    writeFileSync(settingsFile(), original);
    const older = 'settings.json.agent-office.bak.20261201T000000000Z';
    writeFileSync(join(dir, older), '{"made":"by an earlier version"}');
    const res = await withBackupDir.install();
    expect(res.backupPath).toBe(join(userData, 'hooks-backups', ourBackups()[0]!));
    expect(readFileSync(res.backupPath!, 'utf8')).toBe(original);
    expect(readdirSync(dir).sort()).toEqual(['settings.json', older]);
    for (let i = 0; i < 12; i++) {
      await withBackupDir.uninstall();
      await withBackupDir.install();
    }
    expect(ourBackups()).toHaveLength(10);
    expect(readdirSync(dir).sort()).toEqual(['settings.json', older]); // the earlier version's backup is still there
  });

  it('two backups in the same millisecond do not overwrite each other', async () => {
    const fixed = new HooksInstaller({
      configDir: () => dir,
      port: () => port,
      token: () => TOKEN,
      transport: () => transport,
      backupDir: () => join(userData, 'hooks-backups'),
      now: () => new Date(Date.UTC(2026, 11, 15, 1, 2, 3, 0)),
      log: () => {}
    });
    writeFileSync(settingsFile(), JSON.stringify(USER_SETTINGS));
    await fixed.install();
    await fixed.uninstall();
    expect(ourBackups().sort()).toEqual(['settings.json.agent-office.bak.20261215T010203000Z', 'settings.json.agent-office.bak.20261215T010203000Z-2']);
  });

  it('a settings.json that is a symbolic link stays a link; the file it points to is updated', async (ctx) => {
    const dotfiles = mkdtempSync(join(tmpdir(), 'ao-dotfiles-'));
    try {
      const real = join(dotfiles, 'claude-settings.json');
      const original = JSON.stringify(USER_SETTINGS, null, 2);
      writeFileSync(real, original);
      try {
        symlinkSync(real, settingsFile());
      } catch (err) {
        // Windows without the privilege to create symbolic links (no Developer Mode)
        if (process.platform === 'win32' && (err as NodeJS.ErrnoException).code === 'EPERM') ctx.skip();
        throw err;
      }
      await withBackupDir.install();
      expect(lstatSync(settingsFile()).isSymbolicLink()).toBe(true);
      expect(readlinkSync(settingsFile())).toBe(real);
      expect(JSON.parse(readFileSync(real, 'utf8')).hooks.SessionStart).toBeDefined();
      expect(readdirSync(dotfiles)).toEqual(['claude-settings.json']); // no temp file left
      expect(readFileSync(join(userData, 'hooks-backups', ourBackups()[0]!), 'utf8')).toBe(original);
      expect(await withBackupDir.status()).toMatchObject({ installed: true });
      await withBackupDir.uninstall();
      expect(lstatSync(settingsFile()).isSymbolicLink()).toBe(true);
      expect(readFileSync(real, 'utf8')).toBe(original);

      // a link to a file that does not exist: refused, nothing created
      rmSync(real);
      await expect(withBackupDir.install()).rejects.toThrow(/HOOKS_SETTINGS_LINK_BROKEN/);
      expect(existsSync(real)).toBe(false);
      expect(lstatSync(settingsFile()).isSymbolicLink()).toBe(true);
    } finally {
      rmSync(dotfiles, { recursive: true, force: true });
    }
  });
});

describe('status without a token (the office\'s own settings could not be read this run)', () => {
  const unknown = (): HooksInstaller =>
    new HooksInstaller({ configDir: () => dir, port: () => port, token: () => '', transport: () => transport, log: () => {} });

  it('entries of our shape are neither "installed" nor "leftovers": present, with the reason', async () => {
    await installer.install(); // the current install, whose token the office cannot read now
    const st = await unknown().status();
    expect(st).toMatchObject({ installed: false, partial: true, leftovers: 0, ports: [] });
    expect(st.error).toMatch(/^HOOKS_TOKEN_UNKNOWN:/);
    // the same file with the token known: installed, nothing left over
    expect(await installer.status()).toMatchObject({ installed: true, leftovers: 0 });
  });

  it('without any entry of our shape, "not installed" is certain', async () => {
    writeFileSync(settingsFile(), JSON.stringify(USER_SETTINGS));
    const st = await unknown().status();
    expect(st).toMatchObject({ installed: false, partial: false, leftovers: 0 });
    expect(st.error).toBeUndefined();
  });

  it('never installs with a token it does not have', async () => {
    writeFileSync(settingsFile(), JSON.stringify(USER_SETTINGS));
    await expect(unknown().install()).rejects.toThrow(/HOOKS_TOKEN_MISSING/);
    expect(read()).toEqual(USER_SETTINGS);
  });
});

/** Lines of `before` that a line diff (longest common subsequence) reports as removed. */
function removedLines(before: string, after: string): string[] {
  const a = before.split(/\r?\n/);
  const b = after.split(/\r?\n/);
  const L: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) L[i]![j] = a[i] === b[j] ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length) {
    if (j < b.length && a[i] === b[j]) {
      i++;
      j++;
    } else if (j < b.length && L[i]![j + 1]! >= L[i + 1]![j]!) j++;
    else out.push(a[i++] as string);
  }
  return out;
}

describe('settings.json edited in place (only our entries change)', () => {
  // hand-written: tabs and spaces mixed, blank lines, inline arrays, escapes, CRLF, no final newline
  const ODD =
    '{\r\n\t"model":"opus" ,\r\n\r\n\t"permissions": { "allow": ["Bash(npm test)", "Read(~/x\\u00e9)"], "deny": [] },\r\n' +
    '\t"hooks": {\r\n\t\t"Stop": [ { "hooks": [ { "type": "command", "command": "say \\"done\\"" } ] } ],\r\n\r\n' +
    '\t\t"PreToolUse": [\r\n\t\t\t{"matcher": "Bash", "hooks": [{"type": "command", "command": "echo pre"}]}\r\n\t\t]\r\n\t},\r\n' +
    '\t"zzz": [1,2,  3]\r\n}';

  it('install only adds lines; uninstall gives the original bytes back (http and command)', async () => {
    for (const t of ['http', 'command'] as const) {
      transport = t;
      writeFileSync(settingsFile(), ODD);
      const preview = await installer.preview();
      expect(preview.before).toBe(ODD);
      await installer.install();
      const installed = readFileSync(settingsFile(), 'utf8');
      expect(installed).toBe(preview.after);
      // the preview diff: only the two lines that gain something at their end change (the inline
      // Stop array gets our group appended, the last PreToolUse group a ","); all else is added
      expect(removedLines(ODD, installed).map((l) => l.trim())).toEqual([
        '"Stop": [ { "hooks": [ { "type": "command", "command": "say \\"done\\"" } ] } ],',
        '{"matcher": "Bash", "hooks": [{"type": "command", "command": "echo pre"}]}'
      ]);
      expect(installed).toContain('\r\n\t"zzz": [1,2,  3]\r\n}');
      expect(read().hooks.Stop[0]).toEqual({ hooks: [{ type: 'command', command: 'say "done"' }] });
      await installer.uninstall();
      expect(readFileSync(settingsFile(), 'utf8')).toBe(ODD);
    }
  });

  it('a port change rewrites only the port inside our entries', async () => {
    writeFileSync(settingsFile(), ODD);
    await installer.install();
    const first = readFileSync(settingsFile(), 'utf8');
    port = 47900;
    await installer.install();
    const second = readFileSync(settingsFile(), 'utf8');
    expect(second).toBe(first.replaceAll(':47821/', ':47900/'));
  });
});

describe('update from the 0.2.x event set (never applied by itself)', () => {
  /** settings.json as 0.2.x left it: our entries for the 11 base events only, commands in the 0.2.x shape */
  const v02 = (target: HookTarget): Record<string, any> => {
    const s = applyInstall(structuredClone(USER_SETTINGS), target) as Record<string, any>;
    for (const ev of OFFICE_HOOK_EVENTS) if (!(BASE_HOOK_EVENTS as readonly string[]).includes(ev)) delete s.hooks[ev];
    const current = buildHookCommand(target.port, TOKEN);
    for (const groups of Object.values(s.hooks) as any[])
      for (const g of groups) for (const h of g.hooks ?? []) if (h.command === current) h.command = buildHookCommand(target.port, TOKEN, 1);
    return s;
  };

  for (const t of ['http', 'command'] as const) {
    it(`${t}: installed with an update available; the preview shows every changed line; status() never writes`, async () => {
      transport = t;
      const text = JSON.stringify(v02(t === 'http' ? http() : cmd()), null, 2) + '\n';
      if (t === 'command') expect(text).toContain(JSON.stringify(buildHookCommand(port, TOKEN, 1)));
      writeFileSync(settingsFile(), text);
      const st = await installer.status();
      expect(st).toMatchObject({ installed: true, updateAvailable: true, partial: false, transport: t });
      expect(readFileSync(settingsFile(), 'utf8')).toBe(text); // a status check is read-only
      expect(backups()).toEqual([]);

      const preview = await installer.preview();
      if (t === 'http') expect(removedLines(text, preview.after)).toEqual([]); // additions only
      else {
        // the 11 command lines are rewritten to the shape with a connect timeout (the update text says so)
        const removed = removedLines(text, preview.after);
        expect(removed).toHaveLength(BASE_HOOK_EVENTS.length);
        for (const line of removed) expect(line).toContain(JSON.stringify(buildHookCommand(port, TOKEN, 1)));
        expect(preview.after).not.toContain(JSON.stringify(buildHookCommand(port, TOKEN, 1)));
      }
      const added = Object.keys(JSON.parse(preview.after).hooks).filter((e) => !(e in JSON.parse(text).hooks));
      expect(added).toEqual(t === 'http' ? ['StopFailure', 'PermissionDenied'] : ['StopFailure', 'PermissionDenied', 'PermissionRequest']);

      await installer.install();
      expect(readFileSync(settingsFile(), 'utf8')).toBe(preview.after);
      expect(await installer.status()).toMatchObject({ installed: true, updateAvailable: false, partial: false });
      await installer.uninstall();
      expect(readFileSync(settingsFile(), 'utf8')).toBe(JSON.stringify(USER_SETTINGS, null, 2) + '\n');
    });
  }

  it('switching command → http removes our PermissionRequest entry (http hooks are synchronous)', () => {
    const viaCmd = applyInstall(structuredClone(USER_SETTINGS), cmd()) as Record<string, any>;
    expect(viaCmd.hooks.PermissionRequest).toHaveLength(1);
    const viaHttp = applyInstall(viaCmd, http()) as Record<string, any>;
    expect('PermissionRequest' in viaHttp.hooks).toBe(false);
    // a user's own PermissionRequest hook stays
    const own = { matcher: 'Bash', hooks: [{ type: 'command', command: 'my-approver' }] };
    viaCmd.hooks.PermissionRequest.unshift(own);
    expect((applyInstall(viaCmd, http()) as Record<string, any>).hooks.PermissionRequest).toEqual([own]);
  });
});

describe('port repair (the hook server had to move)', () => {
  it('applyRepair changes only the port of our entries: no event added, no transport switched', () => {
    const v02http = applyInstall(structuredClone(USER_SETTINGS), http(47821)) as Record<string, any>;
    delete v02http.hooks.StopFailure; // an older set stays an older set
    const foreign = { type: 'http', url: 'http://127.0.0.1:47821/hooks/someone_elses_token_1', timeout: 9 };
    v02http.hooks.Stop[0].hooks.push(foreign);
    const out = applyRepair(v02http, 47900, TOKEN) as Record<string, any>;
    expect(JSON.stringify(out)).toBe(JSON.stringify(v02http).replaceAll(`:47821/hooks/${TOKEN}`, `:47900/hooks/${TOKEN}`));
    expect(out.hooks.StopFailure).toBeUndefined();
    expect(out.hooks.Stop[0].hooks).toContainEqual(foreign);
    const viaCmd = applyInstall({}, cmd(47821));
    expect(applyRepair(viaCmd, 47900, TOKEN)).toEqual(applyInstall({}, cmd(47900)));
    expect(() => applyRepair(viaCmd, 80, TOKEN)).toThrow(/HOOKS_TARGET_INVALID/);
  });

  it('repair(): preview first, then the same text; only the port changes; never creates the file', async () => {
    expect((await installer.repair()).changed).toBe(false);
    expect(existsSync(settingsFile())).toBe(false);
    writeFileSync(settingsFile(), '{\n    "model": "opus",\n    "env": {"A": "1"}\n}\n');
    await installer.install();
    const installed = readFileSync(settingsFile(), 'utf8');
    port = 47822; // the server moved
    expect(await installer.status()).toMatchObject({ installed: false, partial: true, ports: [47821] });
    const preview = await installer.preview('repair');
    expect(preview).toMatchObject({ action: 'repair', before: installed, creates: false, transport: 'http' });
    expect(preview.after).toBe(installed.replaceAll(':47821/', ':47822/'));
    expect(readFileSync(settingsFile(), 'utf8')).toBe(installed); // a preview never writes
    const res = await installer.repair();
    expect(res.changed).toBe(true);
    expect(res.backupPath).toBeDefined();
    expect(readFileSync(settingsFile(), 'utf8')).toBe(preview.after);
    expect(await installer.status()).toMatchObject({ installed: true, partial: false, ports: [47822] });
    expect((await installer.repair()).changed).toBe(false); // idempotent
  });
});

describe('the 0.2.x command shape', () => {
  /** settings.json as 0.2.x wrote it with the command transport */
  const v02 = (p = 47821): Record<string, any> => {
    const s = applyInstall(structuredClone(USER_SETTINGS), cmd(p)) as Record<string, any>;
    for (const ev of OFFICE_HOOK_EVENTS) {
      if (!(BASE_HOOK_EVENTS as readonly string[]).includes(ev)) delete s.hooks[ev];
      else for (const g of s.hooks[ev]) for (const h of g.hooks) if (h.async) h.command = COMMAND_V02(p);
    }
    return s;
  };

  it('is recognized as ours (port, status), updated to the current shape only by an install', async () => {
    expect(ourCommandInfo(COMMAND_V02(47999), TOKEN)).toEqual({ port: 47999, format: 1 });
    expect(ourCommandInfo(COMMAND(47999), TOKEN)).toEqual({ port: 47999, format: 0 });
    expect(ourCommandInfo(COMMAND_V02(47999).replace(" --noproxy '*'", ''), TOKEN)).toEqual({ port: 47999, format: 2 });
    transport = 'command';
    const text = JSON.stringify(v02(), null, 2) + '\n';
    writeFileSync(settingsFile(), text);
    expect(await installer.status()).toMatchObject({ installed: true, updateAvailable: true, transport: 'command', ports: [47821] });
    await installer.install();
    const after = read();
    for (const ev of OFFICE_HOOK_EVENTS) expect(after.hooks[ev].flatMap((g: any) => g.hooks).filter((h: any) => h.async)).toEqual([{ type: 'command', command: COMMAND(47821), async: true, timeout: 5 }]);
    expect(await installer.status()).toMatchObject({ installed: true, updateAvailable: false });
  });

  it('a repair keeps the shape and changes only the port; uninstall removes it', () => {
    const s = v02();
    const repaired = applyRepair(s, 47900, TOKEN);
    expect(JSON.stringify(repaired)).toBe(JSON.stringify(s).replaceAll(':47821/', ':47900/'));
    expect(applyUninstall(s, TOKEN)).toEqual(USER_SETTINGS);
  });
});

describe('complete removal ("彻底移除"): every entry we ever wrote, nothing else', () => {
  const OLD_TOKEN = 'Old-token_from_a_reset_42';
  const v01 = (t: string, p: number): string =>
    `curl -s -m 2 -X POST -H 'Content-Type: application/json' --data-binary @- 'http://127.0.0.1:${p}/hooks/${t}' >/dev/null 2>&1 || true`;
  const v02 = (t: string, p: number): string =>
    `curl -s --noproxy '*' -m 2 -X POST -H 'Content-Type: application/json' --data-binary @- 'http://127.0.0.1:${p}/hooks/${t}' >/dev/null 2>&1 || true`;

  it('recognizes our shapes with any token, and nothing that merely looks similar', () => {
    for (const h of [
      { type: 'http', url: `http://127.0.0.1:47821/hooks/${OLD_TOKEN}` },
      { type: 'http', url: `http://localhost:5000/hooks/${TOKEN}`, timeout: 9, extra: true },
      { type: 'http', url: `http://127.0.0.1:1024/hooks/${OLD_TOKEN}` },
      { type: 'http', url: `http://127.0.0.1:65535/hooks/${OLD_TOKEN}` },
      { type: 'command', command: buildHookCommand(47830, OLD_TOKEN), async: true },
      { type: 'command', command: v02(OLD_TOKEN, 47821) },
      { type: 'command', command: v01(TOKEN, 1234) }
    ]) {
      expect(isAnyOfOurHooks(h)).toBe(true);
    }
    for (const h of [
      { type: 'http', url: 'http://127.0.0.1:47821/hooks/tooshort' },
      { type: 'http', url: `http://10.0.0.1:47821/hooks/${OLD_TOKEN}` },
      { type: 'http', url: `http://127.0.0.1:47821/api/hooks/${OLD_TOKEN}` },
      // (v0.3.0) look-alikes of another local tool: only the exact shape we write is ours
      { type: 'http', url: `https://127.0.0.1:47821/hooks/${OLD_TOKEN}` },
      { type: 'http', url: `http://127.0.0.1/hooks/${OLD_TOKEN}` },
      { type: 'http', url: `http://localhost:80/hooks/${OLD_TOKEN}` },
      { type: 'http', url: `http://127.0.0.1:1023/hooks/${OLD_TOKEN}` },
      { type: 'http', url: `http://127.0.0.1:65536/hooks/${OLD_TOKEN}` },
      { type: 'http', url: `http://127.0.0.1:047821/hooks/${OLD_TOKEN}` },
      { type: 'http', url: `http://127.0.0.1:47821/hooks/${OLD_TOKEN}/` },
      { type: 'http', url: `http://127.0.0.1:47821/hooks/${OLD_TOKEN}?x=1` },
      { type: 'http', url: `http://127.0.0.1:47821/hooks/${OLD_TOKEN}#a` },
      { type: 'http', url: `http://127.0.0.1:47821/hooks/./${OLD_TOKEN}` },
      { type: 'http', url: `http://user@127.0.0.1:47821/hooks/${OLD_TOKEN}` },
      { type: 'http', url: `HTTP://LOCALHOST:47821/hooks/${OLD_TOKEN}` },
      { type: 'command', command: `${v02(OLD_TOKEN, 47821)}; rm -rf ~` },
      { type: 'command', command: v02('bad token with spaces', 47821) },
      { type: 'command', command: `curl -X POST http://127.0.0.1:47821/hooks/${OLD_TOKEN}` },
      { type: 'http' },
      'http://127.0.0.1:47821/hooks/' + OLD_TOKEN,
      null
    ]) {
      expect(isAnyOfOurHooks(h)).toBe(false);
    }
  });

  it('the complete removal keeps a look-alike hook of another local tool', async () => {
    const lookAlikes = [
      { type: 'http', url: `https://127.0.0.1:47821/hooks/${OLD_TOKEN}` },
      { type: 'http', url: `http://localhost:80/hooks/${OLD_TOKEN}` },
      { type: 'http', url: `http://127.0.0.1:47821/hooks/${OLD_TOKEN}?from=other-tool` }
    ];
    const ours = { type: 'http', url: `http://127.0.0.1:47821/hooks/${OLD_TOKEN}` };
    writeFileSync(settingsFile(), JSON.stringify({ hooks: { Stop: [{ hooks: [...lookAlikes, ours] }] } }));
    expect(await installer.status()).toMatchObject({ leftovers: 1 });
    expect((await installer.uninstall()).changed).toBe(true);
    expect(read()).toEqual({ hooks: { Stop: [{ hooks: lookAlikes }] } });
  });

  // hand-formatted user file holding: their own hooks (also in our groups and events), entries of
  // ours with the current token, an earlier token and every command shape, and allowlist entries
  const userHooks = `{ "type": "command", "command": "say \\"done\\"" }`;
  const FILE = [
    '\uFEFF{',
    '    "model" : "opus",   "env": {"A":"1"},',
    '',
    '    // not JSON: replaced below',
    '    "allowedHttpHookUrls": ["https://hooks.example.com/*", "http://127.0.0.1:*/hooks/' + OLD_TOKEN + '"],',
    '    "hooks": {',
    `        "Stop": [ { "hooks": [ ${userHooks}, { "type": "http", "url": "http://127.0.0.1:47821/hooks/${TOKEN}", "timeout": 2 } ] },`,
    `                  {"hooks":[{"type":"command","command":${JSON.stringify(v02(OLD_TOKEN, 47821))},"async":true,"timeout":5}]} ],`,
    `        "PreToolUse": [{"matcher":"*","hooks":[{"type":"command","command":${JSON.stringify(v01(OLD_TOKEN, 47821))},"async":true}]}],`,
    `        "Notification": [`,
    `            {"hooks": [{"type": "http", "url": "http://localhost:47821/hooks/${OLD_TOKEN}"}]},`,
    `            {"matcher": "", "hooks": [{"type": "command", "command": "notify-send hi"}]}`,
    '        ]',
    '    },',
    '    "zzz": [1,2,  3]',
    '}'
  ]
    .join('\r\n')
    .replace('    // not JSON: replaced below\r\n', '');
  const EXPECTED = [
    '\uFEFF{',
    '    "model" : "opus",   "env": {"A":"1"},',
    '',
    '    "allowedHttpHookUrls": ["https://hooks.example.com/*"],',
    '    "hooks": {',
    `        "Stop": [ { "hooks": [ ${userHooks} ] } ],`,
    `        "Notification": [`,
    `            {"matcher": "", "hooks": [{"type": "command", "command": "notify-send hi"}]}`,
    '        ]',
    '    },',
    '    "zzz": [1,2,  3]',
    '}'
  ].join('\r\n');

  it('applyRemoveAll keeps the user content; the file edit keeps every other byte', async () => {
    const parsed = JSON.parse(FILE.slice(1));
    expect(applyRemoveAll(parsed)).toEqual(JSON.parse(EXPECTED.slice(1)));
    writeFileSync(settingsFile(), FILE);
    expect(await installer.status()).toMatchObject({ partial: true, leftovers: 3 });
    const preview = await installer.previewRemove();
    expect(preview).toMatchObject({ action: 'remove', before: FILE, after: EXPECTED, creates: false });
    expect(readFileSync(settingsFile(), 'utf8')).toBe(FILE); // preview never writes
    const res = await installer.uninstall();
    expect(res.changed).toBe(true);
    expect(readFileSync(settingsFile(), 'utf8')).toBe(EXPECTED);
    expect(readFileSync(res.backupPath as string, 'utf8')).toBe(FILE);
    expect(await installer.status()).toMatchObject({ installed: false, partial: false, leftovers: 0 });
    expect((await installer.uninstall()).changed).toBe(false); // nothing left: no write, no backup
    expect(backups()).toHaveLength(1);
  });

  it('install then complete removal gives back the exact bytes of an unusual file', async () => {
    // (an event array that is empty before the install cannot be told apart from one we emptied:
    // it is removed with our entry, as uninstall always did; hence a user group here)
    const odd = '{"a":[1, 2 ,3],\n\t\t"hooks" :{ "Stop":[ {"hooks": [ {"type":"command","command":"x"} ]} ] } ,"z": "\\u00e9"}';
    for (const t of ['http', 'command'] as const) {
      transport = t;
      writeFileSync(settingsFile(), odd);
      await installer.install();
      expect(readFileSync(settingsFile(), 'utf8')).not.toBe(odd);
      await installer.uninstall();
      expect(readFileSync(settingsFile(), 'utf8')).toBe(odd);
    }
  });

  it('the documented exceptions: a "hooks" object or an event array that was empty before the install goes too', async () => {
    // after an install neither can be told apart from one we created or emptied; a file without a
    // "hooks" key (the usual case) must come back without one, so the empty object is removed
    // (README: precise mode, 安全措施)
    for (const [original, restored] of [
      ['{\n  "hooks": {},\n  "x": 1\n}\n', '{\n  "x": 1\n}\n'],
      ['{\n  "hooks": { "Stop": [] },\n  "x": 1\n}\n', '{\n  "x": 1\n}\n'],
      ['{\n  "x": 1\n}\n', '{\n  "x": 1\n}\n']
    ] as const) {
      for (const t of ['http', 'command'] as const) {
        transport = t;
        writeFileSync(settingsFile(), original);
        await installer.install();
        await installer.uninstall();
        expect(readFileSync(settingsFile(), 'utf8')).toBe(restored);
      }
    }
    const readme = readFileSync(join(__dirname, '../../../README.md'), 'utf8');
    expect(readme).toContain('安装前就为空的 `"hooks": {}`');
  });

  it('covers the other settings files too, in one preview, each left byte for byte otherwise', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ao-installer-home-'));
    try {
      const homeOriginal = '{\n  "theme": "dark"\n}\n';
      const homeWithOurs = `{\n  "theme": "dark",\n  "hooks": {"Stop": [{"hooks": [{"type": "command", "command": ${JSON.stringify(v02(OLD_TOKEN, 47821))}, "async": true, "timeout": 5}]}]}\n}\n`;
      writeFileSync(join(home, 'settings.json'), homeWithOurs);
      const two = new HooksInstaller({ configDir: () => dir, otherConfigDirs: () => [home], port: () => port, token: () => TOKEN, transport: () => 'command', log: () => {} });
      writeFileSync(settingsFile(), FILE);
      const preview = await two.previewRemove();
      expect(preview.after).toBe(EXPECTED);
      expect(preview.others).toEqual([{ settingsPath: join(home, 'settings.json'), before: homeWithOurs, after: homeOriginal }]);
      await two.uninstall();
      expect(readFileSync(join(home, 'settings.json'), 'utf8')).toBe(homeOriginal);
      expect(readFileSync(settingsFile(), 'utf8')).toBe(EXPECTED);
      expect((await two.previewRemove()).others).toBeUndefined();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('without any settings file: an empty preview, nothing created', async () => {
    expect(await installer.previewRemove()).toMatchObject({ before: '', after: '', action: 'remove' });
    expect((await installer.uninstall()).changed).toBe(false);
    expect(existsSync(settingsFile())).toBe(false);
  });
});

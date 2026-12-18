import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import {
  ClaudeLocator,
  commonClaudeLocations,
  defaultRun,
  loginShellProbe,
  mergePathLists,
  newestNodeVersionDir,
  parseShellEnv,
  parseCmdShimTarget,
  parseShellPath,
  parseVersion,
  sdkLaunchOptions,
  type LocatorFs,
  type RunCommand,
  type RunResult,
  type SpawnFn
} from '../../../src/main/linkage/claudeLocator';

/** In-memory file system: `files` maps path → head text; `links` maps path → realpath. */
function fakeFs(files: Record<string, string>, links: Record<string, string> = {}): LocatorFs & { probes: string[] } {
  const probes: string[] = [];
  return {
    probes,
    async isFile(p) {
      probes.push(p);
      const real = links[p] ?? p;
      return Object.hasOwn(files, real);
    },
    async realpath(p) {
      const real = links[p] ?? p;
      if (!Object.hasOwn(files, real)) throw new Error(`ENOENT: ${p}`);
      return real;
    },
    async readHead(p, bytes) {
      return (files[links[p] ?? p] ?? '').slice(0, bytes);
    }
  };
}

interface RunCall {
  command: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
}

function fakeRun(handler: (command: string, args: string[]) => Partial<RunResult> | undefined): RunCommand & {
  calls: RunCall[];
} {
  const calls: RunCall[] = [];
  const fn = (async (command: string, args: string[], opts: { timeoutMs: number; env?: NodeJS.ProcessEnv }) => {
    calls.push({ command, args, ...(opts.env ? { env: opts.env } : {}) });
    const r = handler(command, args);
    return { code: 0, stdout: '', stderr: '', ...r };
  }) as RunCommand & { calls: RunCall[] };
  fn.calls = calls;
  return fn;
}

/** Login shell prints our marker PATH; `claude --version` answers; npm prefix fails. */
function posixRun(opts: { loginPath?: string; version?: string; npmPrefix?: string } = {}) {
  return fakeRun((command, args) => {
    if (args[0] === '-ilc') {
      return opts.loginPath === undefined
        ? { code: 1, stdout: '' }
        : { stdout: `motd noise\n__AO_PATH_START__${opts.loginPath}__AO_PATH_END__` };
    }
    if (command === 'npm') return opts.npmPrefix ? { stdout: `${opts.npmPrefix}\n` } : { code: 1 };
    if (args.includes('--version')) return { stdout: `${opts.version ?? '2.1.0'} (Claude Code)\n` };
    return { code: 1 };
  });
}

const HOME = '/home/u';
const NATIVE = '\x7fELF\x02\x01\x01';

describe('pure helpers', () => {
  it('parseVersion picks the first semver token', () => {
    expect(parseVersion('2.1.347 (Claude Code)')).toBe('2.1.347');
    expect(parseVersion('claude v1.0.0-beta.2\n')).toBe('1.0.0-beta.2');
    expect(parseVersion('no version here')).toBeUndefined();
  });

  it('parseShellPath reads the value between the last markers', () => {
    expect(parseShellPath('welcome!\n__AO_PATH_START__/a:/b__AO_PATH_END__')).toBe('/a:/b');
    expect(parseShellPath('__AO_PATH_START__x__AO_PATH_END__ __AO_PATH_START__/y__AO_PATH_END__')).toBe('/y');
    expect(parseShellPath('__AO_PATH_START____AO_PATH_END__')).toBeUndefined();
    expect(parseShellPath('__AO_PATH_START__/a')).toBeUndefined();
    expect(parseShellPath('')).toBeUndefined();
  });

  it('mergePathLists keeps order, drops duplicates and empty entries', () => {
    expect(mergePathLists('/login:/usr/bin', '/usr/bin::/own', ':')).toBe('/login:/usr/bin:/own');
    expect(mergePathLists(undefined, 'C:\\a;C:\\b', ';')).toBe('C:\\a;C:\\b');
  });

  it('parseCmdShimTarget finds the npm shim target and skips node.exe', () => {
    const shim = [
      '@ECHO off',
      'SETLOCAL',
      'IF EXIST "%dp0%\\node.exe" (',
      '  SET "_prog=%dp0%\\node.exe"',
      ') ELSE (',
      '  SET "_prog=node"',
      ')',
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*'
    ].join('\r\n');
    expect(parseCmdShimTarget(shim)).toBe('node_modules\\@anthropic-ai\\claude-code\\cli.js');
    expect(parseCmdShimTarget('@"%~dp0\\bin\\claude.exe" %*')).toBe('bin\\claude.exe');
    expect(parseCmdShimTarget('@echo hello')).toBeUndefined();
  });
});

describe('ClaudeLocator (posix)', () => {
  it('finds claude on the login-shell PATH and reports a native launch + version', async () => {
    const run = posixRun({ loginPath: '/opt/tools/bin:/usr/bin', version: '2.1.347' });
    const fs = fakeFs({ '/opt/tools/bin/claude': NATIVE });
    const loc = new ClaudeLocator({ platform: 'linux', env: { PATH: '/usr/bin', SHELL: '/bin/zsh' }, homeDir: HOME, fs, run });
    const info = await loc.locate();
    expect(info).toEqual({
      found: true,
      path: '/opt/tools/bin/claude',
      source: 'path',
      version: '2.1.347',
      launch: { kind: 'native', path: '/opt/tools/bin/claude' }
    });
    const shellCall = run.calls.find((c) => c.args[0] === '-ilc');
    expect(shellCall?.command).toBe('/bin/zsh');
    expect(shellCall?.env?.TERM).toBe('dumb');
    // version probe gets the merged PATH (login first)
    const versionCall = run.calls.find((c) => c.args.includes('--version'));
    expect(versionCall?.command).toBe('/opt/tools/bin/claude');
    expect(versionCall?.env?.PATH).toBe('/opt/tools/bin:/usr/bin');
  });

  it('falls back to the process PATH when the login shell fails', async () => {
    const run = posixRun();
    const fs = fakeFs({ '/own/bin/claude': NATIVE });
    const loc = new ClaudeLocator({ platform: 'darwin', env: { PATH: '/own/bin' }, homeDir: HOME, fs, run });
    expect((await loc.locate()).path).toBe('/own/bin/claude');
    expect(run.calls[0]?.command).toBe('/bin/zsh'); // darwin default shell
    expect(await loc.childEnv({ FOO: '1' })).toEqual({ FOO: '1', PATH: '/own/bin' });
  });

  it('uses the settings override first, expanding ~', async () => {
    const fs = fakeFs({ [`${HOME}/bin/my-claude`]: NATIVE, '/usr/bin/claude': NATIVE });
    const loc = new ClaudeLocator({
      platform: 'linux',
      env: { PATH: '/usr/bin' },
      homeDir: HOME,
      fs,
      run: posixRun(),
      overridePath: () => '  ~/bin/my-claude  '
    });
    const info = await loc.locate();
    expect(info.source).toBe('settings');
    expect(info.path).toBe(`${HOME}/bin/my-claude`);
  });

  it('reports an invalid override instead of silently searching elsewhere', async () => {
    const fs = fakeFs({ '/usr/bin/claude': NATIVE });
    const loc = new ClaudeLocator({
      platform: 'linux',
      env: { PATH: '/usr/bin' },
      homeDir: HOME,
      fs,
      run: posixRun(),
      overridePath: () => '/nope/claude'
    });
    const info = await loc.locate();
    expect(info.found).toBe(false);
    expect(info.path).toBe('/nope/claude');
    expect(info.source).toBe('settings');
    expect(info.error).toMatch(/does not exist/);
  });

  it('checks common install locations when PATH has nothing', async () => {
    const fs = fakeFs({ [`${HOME}/.claude/local/claude`]: NATIVE });
    const loc = new ClaudeLocator({ platform: 'linux', env: { PATH: '/usr/bin' }, homeDir: HOME, fs, run: posixRun() });
    const info = await loc.locate();
    expect(info.source).toBe('common');
    expect(info.path).toBe(`${HOME}/.claude/local/claude`);
  });

  it('checks the npm global prefix (env and `npm config get prefix`)', async () => {
    const fs = fakeFs({ '/srv/npm/bin/claude': NATIVE });
    const run = posixRun({ npmPrefix: '/srv/npm' });
    const loc = new ClaudeLocator({ platform: 'linux', env: { PATH: '/usr/bin' }, homeDir: HOME, fs, run });
    const info = await loc.locate();
    expect(info.source).toBe('npm-prefix');
    expect(info.path).toBe('/srv/npm/bin/claude');

    const fs2 = fakeFs({ '/env/prefix/bin/claude': NATIVE });
    const loc2 = new ClaudeLocator({
      platform: 'linux',
      env: { PATH: '/usr/bin', npm_config_prefix: '/env/prefix' },
      homeDir: HOME,
      fs: fs2,
      run: posixRun()
    });
    expect((await loc2.locate()).path).toBe('/env/prefix/bin/claude');
  });

  it('uses the SDK-bundled CLI as a last resort, then reports not found', async () => {
    const fs = fakeFs({ '/sdk/claude': NATIVE });
    const loc = new ClaudeLocator({
      platform: 'linux',
      env: { PATH: '' },
      homeDir: HOME,
      fs,
      run: posixRun(),
      sdkBundledCli: () => '/sdk/claude'
    });
    expect((await loc.locate()).source).toBe('sdk-bundled');

    const none = new ClaudeLocator({ platform: 'linux', env: { PATH: '' }, homeDir: HOME, fs: fakeFs({}), run: posixRun() });
    const info = await none.locate();
    expect(info.found).toBe(false);
    expect(info.error).toMatch(/not found/);
  });

  it('runs an npm cli.js symlink through an absolute node binary', async () => {
    const script = '/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js';
    const fs = fakeFs(
      { [script]: '#!/usr/bin/env node\nimport x', '/usr/local/bin/node': NATIVE },
      { '/usr/local/bin/claude': script }
    );
    const run = posixRun({ version: '1.0.98' });
    const loc = new ClaudeLocator({ platform: 'darwin', env: { PATH: '/usr/local/bin' }, homeDir: HOME, fs, run });
    const info = await loc.locate();
    expect(info.path).toBe('/usr/local/bin/claude');
    expect(info.launch).toEqual({ kind: 'node', script, runtime: '/usr/local/bin/node', runtimeIsElectron: false });
    expect(info.version).toBe('1.0.98');
    const versionCall = run.calls.find((c) => c.args.includes('--version'));
    expect(versionCall?.command).toBe('/usr/local/bin/node');
    expect(versionCall?.args).toEqual([script, '--version']);
  });

  it('treats an extension-less `#!/usr/bin/env node` script as a node launch', async () => {
    const fs = fakeFs({ '/x/claude': '#!/usr/bin/env node\n', '/x/node': NATIVE });
    const loc = new ClaudeLocator({ platform: 'linux', env: { PATH: '/x' }, homeDir: HOME, fs, run: posixRun() });
    expect(await loc.resolveLaunch('/x/claude')).toEqual({
      kind: 'node',
      script: '/x/claude',
      runtime: '/x/node',
      runtimeIsElectron: false
    });
  });

  it('treats shell-script launchers as native', async () => {
    const fs = fakeFs({ '/x/claude': '#!/bin/sh\nexec "$HOME/.claude/local/node_modules/.bin/claude" "$@"\n' });
    const loc = new ClaudeLocator({ platform: 'linux', env: { PATH: '/x' }, homeDir: HOME, fs, run: posixRun() });
    expect(await loc.resolveLaunch('/x/claude')).toEqual({ kind: 'native', path: '/x/claude' });
  });

  it('falls back to Electron-as-node when no node binary exists, and fails without it', async () => {
    const script = '/lib/cli.js';
    const fs = fakeFs({ [script]: '' });
    const withElectron = new ClaudeLocator({
      platform: 'linux',
      env: { PATH: '/nothing' },
      homeDir: HOME,
      fs,
      run: posixRun(),
      electronExecPath: '/opt/AgentOffice/agent-office'
    });
    expect(await withElectron.resolveLaunch(script)).toEqual({
      kind: 'node',
      script,
      runtime: '/opt/AgentOffice/agent-office',
      runtimeIsElectron: true
    });
    const without = new ClaudeLocator({ platform: 'linux', env: { PATH: '/nothing' }, homeDir: HOME, fs, run: posixRun() });
    await expect(without.resolveLaunch(script)).rejects.toThrow(/needs Node\.js/);
  });

  it('passes ELECTRON_RUN_AS_NODE to the version probe when Electron is the runtime', async () => {
    const script = '/lib/cli.js';
    const run = posixRun({ version: '3.0.0' });
    const loc = new ClaudeLocator({
      platform: 'linux',
      env: { PATH: '/nothing' },
      homeDir: HOME,
      fs: fakeFs({ [script]: '' }),
      run,
      overridePath: () => script,
      electronExecPath: '/e/electron'
    });
    const info = await loc.locate();
    expect(info.version).toBe('3.0.0');
    const call = run.calls.find((c) => c.args.includes('--version'));
    expect(call?.command).toBe('/e/electron');
    expect(call?.env?.ELECTRON_RUN_AS_NODE).toBe('1');
  });

  it('caches the probe; invalidate/refresh probe again (the login shell runs once per launch)', async () => {
    const files: Record<string, string> = {};
    const fs = fakeFs(files);
    const run = posixRun({ loginPath: '/a' });
    const loc = new ClaudeLocator({ platform: 'linux', env: { PATH: '/a' }, homeDir: HOME, fs, run });
    expect((await loc.locate()).found).toBe(false);
    files['/a/claude'] = NATIVE;
    expect((await loc.locate()).found).toBe(false); // cached
    loc.invalidate();
    expect((await loc.locate()).found).toBe(true);
    const shellCalls = run.calls.filter((c) => c.args[0] === '-ilc').length;
    expect(shellCalls).toBe(1); // login-shell PATH kept by invalidate()
    delete files['/a/claude'];
    expect((await loc.refresh()).found).toBe(false); // the files are looked at again…
    // …but the user's rc files are not run again
    expect(run.calls.filter((c) => c.args[0] === '-ilc').length).toBe(1);
  });

  it('never rejects even if the injected runner throws', async () => {
    const run = (async () => {
      throw new Error('boom');
    }) as RunCommand;
    const loc = new ClaudeLocator({ platform: 'linux', env: { PATH: '/a' }, homeDir: HOME, fs: fakeFs({ '/a/claude': NATIVE }), run });
    const info = await loc.locate();
    expect(info.found).toBe(false);
    expect(info.error).toBe('boom');
  });
});

describe('ClaudeLocator (win32)', () => {
  const winEnv = (extra: Record<string, string> = {}) => ({
    Path: 'C:\\Windows\\System32;C:\\Users\\u\\AppData\\Roaming\\npm',
    PATHEXT: '.COM;.EXE;.BAT;.CMD;.VBS;.JS',
    APPDATA: 'C:\\Users\\u\\AppData\\Roaming',
    USERPROFILE: 'C:\\Users\\u',
    ...extra
  });
  const winRun = () =>
    fakeRun((command, args) => {
      if (command === 'cmd.exe') return { code: 1 };
      if (args.includes('--version')) return { stdout: '2.0.5 (Claude Code)\r\n' };
      return { code: 1 };
    });

  it('finds claude.exe on PATH (case-insensitive env, PATHEXT order) without a login shell', async () => {
    const fs = fakeFs({ 'C:\\Users\\u\\AppData\\Roaming\\npm\\claude.exe': 'MZ' });
    const run = winRun();
    const loc = new ClaudeLocator({ platform: 'win32', env: winEnv(), homeDir: 'C:\\Users\\u', fs, run });
    const info = await loc.locate();
    expect(info.path).toBe('C:\\Users\\u\\AppData\\Roaming\\npm\\claude.exe');
    expect(info.launch).toEqual({ kind: 'native', path: 'C:\\Users\\u\\AppData\\Roaming\\npm\\claude.exe' });
    expect(info.version).toBe('2.0.5');
    expect(run.calls.some((c) => c.args[0] === '-ilc')).toBe(false);
    // only executable extensions are probed (.vbs / .js skipped)
    expect(fs.probes.some((p) => /claude\.(vbs|js)$/i.test(p))).toBe(false);
    // childEnv leaves PATH alone on Windows
    expect(await loc.childEnv({ X: '1' })).toEqual({ X: '1' });
  });

  it('parses the npm claude.cmd shim and runs cli.js with the shim-local node.exe', async () => {
    const npm = 'C:\\Users\\u\\AppData\\Roaming\\npm';
    const shim = `@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n`;
    const cli = `${npm}\\node_modules\\@anthropic-ai\\claude-code\\cli.js`;
    const fs = fakeFs({ [`${npm}\\claude.cmd`]: shim, [cli]: '', [`${npm}\\node.exe`]: 'MZ' });
    const loc = new ClaudeLocator({ platform: 'win32', env: winEnv(), homeDir: 'C:\\Users\\u', fs, run: winRun() });
    const info = await loc.locate();
    expect(info.path).toBe(`${npm}\\claude.cmd`);
    expect(info.launch).toEqual({ kind: 'node', script: cli, runtime: `${npm}\\node.exe`, runtimeIsElectron: false });
  });

  it('uses node.exe from PATH when the shim directory has none; native target for .exe shims', async () => {
    const npm = 'C:\\Users\\u\\AppData\\Roaming\\npm';
    const cli = `${npm}\\node_modules\\@anthropic-ai\\claude-code\\cli.js`;
    const fs = fakeFs({
      [`${npm}\\claude.cmd`]: `"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*`,
      [cli]: '',
      'C:\\Program Files\\nodejs\\node.exe': 'MZ',
      'C:\\tools\\claude.cmd': '@"%~dp0\\bin\\claude.exe" %*',
      'C:\\tools\\bin\\claude.exe': 'MZ'
    });
    const loc = new ClaudeLocator({
      platform: 'win32',
      env: winEnv({ Path: `C:\\Program Files\\nodejs;${npm}` }),
      homeDir: 'C:\\Users\\u',
      fs,
      run: winRun()
    });
    expect(await loc.resolveLaunch(`${npm}\\claude.cmd`)).toEqual({
      kind: 'node',
      script: cli,
      runtime: 'C:\\Program Files\\nodejs\\node.exe',
      runtimeIsElectron: false
    });
    expect(await loc.resolveLaunch('C:\\tools\\claude.cmd')).toEqual({ kind: 'native', path: 'C:\\tools\\bin\\claude.exe' });
  });

  it('rejects shims it cannot follow and unknown file types', async () => {
    const fs = fakeFs({
      'C:\\x\\claude.cmd': '@echo off\r\nsomething else',
      'C:\\x\\broken.cmd': '"%dp0%\\missing\\cli.js" %*',
      'C:\\x\\claude.ps1': ''
    });
    const loc = new ClaudeLocator({ platform: 'win32', env: winEnv(), homeDir: 'C:\\Users\\u', fs, run: winRun() });
    await expect(loc.resolveLaunch('C:\\x\\claude.cmd')).rejects.toThrow(/could not find its target/);
    await expect(loc.resolveLaunch('C:\\x\\broken.cmd')).rejects.toThrow(/missing file/);
    await expect(loc.resolveLaunch('C:\\x\\claude.ps1')).rejects.toThrow(/Unsupported/);
  });

  it('checks the native installer location and asks npm via cmd.exe', async () => {
    const fs = fakeFs({ 'C:\\Users\\u\\.local\\bin\\claude.exe': 'MZ' });
    const loc = new ClaudeLocator({ platform: 'win32', env: winEnv({ Path: 'C:\\Windows' }), homeDir: 'C:\\Users\\u', fs, run: winRun() });
    const info = await loc.locate();
    expect(info.source).toBe('common');
    expect(info.path).toBe('C:\\Users\\u\\.local\\bin\\claude.exe');

    const run = fakeRun((command) => (command === 'cmd.exe' ? { stdout: 'D:\\npm-global\r\n' } : { code: 1 }));
    const fs2 = fakeFs({ 'D:\\npm-global\\claude.cmd': '"%dp0%\\node_modules\\x\\cli.js" %*', 'D:\\npm-global\\node_modules\\x\\cli.js': '', 'D:\\npm-global\\node.exe': 'MZ' });
    const loc2 = new ClaudeLocator({ platform: 'win32', env: winEnv({ Path: 'C:\\Windows' }), homeDir: 'C:\\Users\\u', fs: fs2, run });
    const info2 = await loc2.locate();
    expect(info2.source).toBe('npm-prefix');
    expect(run.calls.find((c) => c.command === 'cmd.exe')?.args).toEqual(['/d', '/s', '/c', 'npm config get prefix']);
  });
});

describe('ClaudeLocator.findGitBash (win32, mirrors Claude Code)', () => {
  const PF = 'C:\\Program Files';
  const PF86 = 'C:\\Program Files (x86)';
  const LOCAL = 'C:\\Users\\u\\AppData\\Local';
  const env = (extra: Record<string, string> = {}) => ({
    Path: 'C:\\Windows\\System32',
    ProgramFiles: PF,
    'ProgramFiles(x86)': PF86,
    LOCALAPPDATA: LOCAL,
    ...extra
  });
  const find = (files: Record<string, string>, e: Record<string, string> = env()) =>
    new ClaudeLocator({ platform: 'win32', env: e, homeDir: 'C:\\Users\\u', fs: fakeFs(files), run: fakeRun(() => ({ code: 1 })) }).findGitBash();

  it('1. CLAUDE_CODE_GIT_BASH_PATH wins when that file exists (env names are case-insensitive)', async () => {
    const custom = 'D:\\tools\\git\\bin\\bash.exe';
    const files = { [custom]: 'MZ', [`${PF}\\Git\\bin\\bash.exe`]: 'MZ' };
    expect(await find(files, env({ CLAUDE_CODE_GIT_BASH_PATH: custom }))).toBe(custom);
    expect(await find(files, env({ claude_code_git_bash_path: custom }))).toBe(custom);
    // set but missing → falls through to the next steps
    expect(await find(files, env({ CLAUDE_CODE_GIT_BASH_PATH: 'D:\\nope\\bash.exe' }))).toBe(`${PF}\\Git\\bin\\bash.exe`);
  });

  it('2. git.exe on PATH: Git\\cmd\\git.exe → Git\\bin\\bash.exe, Git\\bin\\git.exe → its sibling bash.exe', async () => {
    const viaCmd = {
      'E:\\PortableGit\\cmd\\git.exe': 'MZ',
      'E:\\PortableGit\\bin\\bash.exe': 'MZ',
      [`${PF}\\Git\\bin\\bash.exe`]: 'MZ'
    };
    expect(await find(viaCmd, env({ Path: 'C:\\Windows\\System32;E:\\PortableGit\\cmd' }))).toBe('E:\\PortableGit\\bin\\bash.exe');
    const viaBin = { 'E:\\G\\bin\\git.exe': 'MZ', 'E:\\G\\bin\\bash.exe': 'MZ' };
    expect(await find(viaBin, env({ Path: 'E:\\G\\bin' }))).toBe('E:\\G\\bin\\bash.exe');
    // git.exe without a bash.exe where Claude Code looks → default locations
    const noBash = { 'E:\\mingit\\cmd\\git.exe': 'MZ', [`${LOCAL}\\Programs\\Git\\bin\\bash.exe`]: 'MZ' };
    expect(await find(noBash, env({ Path: 'E:\\mingit\\cmd' }))).toBe(`${LOCAL}\\Programs\\Git\\bin\\bash.exe`);
  });

  it('3. default locations in order: %ProgramFiles%, %ProgramFiles(x86)%, %LOCALAPPDATA%\\Programs', async () => {
    const all = {
      [`${PF}\\Git\\bin\\bash.exe`]: 'MZ',
      [`${PF86}\\Git\\bin\\bash.exe`]: 'MZ',
      [`${LOCAL}\\Programs\\Git\\bin\\bash.exe`]: 'MZ'
    };
    expect(await find(all)).toBe(`${PF}\\Git\\bin\\bash.exe`);
    const { [`${PF}\\Git\\bin\\bash.exe`]: _pf, ...rest } = all;
    expect(await find(rest)).toBe(`${PF86}\\Git\\bin\\bash.exe`);
    expect(await find({ [`${LOCAL}\\Programs\\Git\\bin\\bash.exe`]: 'MZ' })).toBe(`${LOCAL}\\Programs\\Git\\bin\\bash.exe`);
    // usr\\bin\\bash.exe alone is not where Claude Code looks
    expect(await find({ [`${PF}\\Git\\usr\\bin\\bash.exe`]: 'MZ' })).toBeUndefined();
  });

  it('none found → undefined (auto then uses http); other platforms never look', async () => {
    expect(await find({})).toBeUndefined();
    expect(await find({}, { Path: '' })).toBeUndefined(); // no ProgramFiles / LOCALAPPDATA at all
    const fs = fakeFs({ '/usr/bin/bash': '' });
    const loc = new ClaudeLocator({ platform: 'linux', env: { PATH: '/usr/bin', CLAUDE_CODE_GIT_BASH_PATH: '/usr/bin/bash' }, homeDir: HOME, fs, run: fakeRun(() => ({ code: 1 })) });
    expect(await loc.findGitBash()).toBeUndefined();
    expect(fs.probes).toEqual([]);
  });
});

class FakeChild extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed = false;
  exitCode: number | null = null;
  kill() {
    this.killed = true;
    return true;
  }
}

describe('sdkLaunchOptions', () => {
  it('native: only pathToClaudeCodeExecutable', () => {
    expect(sdkLaunchOptions({ kind: 'native', path: '/bin/claude' })).toEqual({ pathToClaudeCodeExecutable: '/bin/claude' });
  });

  it('node: custom spawner runs the script with the absolute runtime and normalises args', () => {
    const calls: Array<{ cmd: string; args: readonly string[]; opts: Record<string, unknown> }> = [];
    const child = new FakeChild();
    const spawn = vi.fn((cmd: string, args: readonly string[], opts: Record<string, unknown>) => {
      calls.push({ cmd, args, opts });
      return child;
    }) as unknown as SpawnFn;
    const stderr: string[] = [];
    const launch = { kind: 'node' as const, script: '/lib/cli.js', runtime: '/usr/bin/node', runtimeIsElectron: false };
    const opts = sdkLaunchOptions(launch, { spawn, onStderr: (c) => stderr.push(c) });
    expect(opts.pathToClaudeCodeExecutable).toBe('/lib/cli.js');
    expect(opts.executable).toBe('node');
    const signal = new AbortController().signal;

    // SDK form for *.js entries: command 'node', args [script, ...]
    const proc = opts.spawnClaudeCodeProcess!({
      command: 'node',
      args: ['/lib/cli.js', '--output-format', 'stream-json'],
      cwd: '/work',
      env: { PATH: '/usr/bin' },
      signal
    });
    expect(proc).toBe(child);
    expect(calls[0]?.cmd).toBe('/usr/bin/node');
    expect(calls[0]?.args).toEqual(['/lib/cli.js', '--output-format', 'stream-json']);
    expect(calls[0]?.opts).toMatchObject({ cwd: '/work', env: { PATH: '/usr/bin' }, stdio: ['pipe', 'pipe', 'pipe'], signal, windowsHide: true });

    // SDK form for extension-less scripts: command = script, args = cli args only
    opts.spawnClaudeCodeProcess!({ command: '/lib/cli.js', args: ['--verbose'], env: {}, signal });
    expect(calls[1]?.args).toEqual(['/lib/cli.js', '--verbose']);
    expect(calls[1]?.opts.cwd).toBeUndefined();

    child.stderr.write('warning: something\n');
    expect(stderr.join('')).toContain('warning: something');
  });

  it('node via Electron: adds ELECTRON_RUN_AS_NODE to the child env', () => {
    let env: Record<string, unknown> | undefined;
    const spawn = ((_: string, __: readonly string[], opts: { env: Record<string, unknown> }) => {
      env = opts.env;
      return new FakeChild();
    }) as unknown as SpawnFn;
    const opts = sdkLaunchOptions({ kind: 'node', script: '/s.js', runtime: '/app/electron', runtimeIsElectron: true }, { spawn });
    opts.spawnClaudeCodeProcess!({ command: 'node', args: ['/s.js'], env: { A: '1' }, signal: new AbortController().signal });
    expect(env).toEqual({ A: '1', ELECTRON_RUN_AS_NODE: '1' });
  });
});

describe('login-shell probe (macOS GUI launch: launchd PATH, no shell exports)', () => {
  it('POSIX shells: one builtin printf of PATH and CLAUDE_CONFIG_DIR between markers', () => {
    for (const sh of ['/bin/zsh', '/bin/bash', '/bin/sh', '/opt/homebrew/bin/bash', '-zsh']) {
      const p = loginShellProbe(sh);
      expect(p?.args[0], sh).toBe('-ilc');
      expect(p?.args[1]).toContain('"$PATH"');
      expect(p?.args[1]).toContain('"${CLAUDE_CONFIG_DIR-}"'); // no error under `set -u`
    }
  });

  it('fish: PATH is a list and ${…} is a syntax error, so fish gets its own command', () => {
    const p = loginShellProbe('/opt/homebrew/bin/fish');
    expect(p?.args.slice(0, 3)).toEqual(['-i', '-l', '-c']);
    expect(p?.args[3]).toContain('(string join : $PATH)');
    expect(p?.args[3]).toContain('"$CLAUDE_CONFIG_DIR"');
    expect(p?.args[3]).not.toContain('${');
  });

  it('an unknown shell is not run: the static locations are used', async () => {
    expect(loginShellProbe('/opt/homebrew/bin/nu')).toBeUndefined();
    expect(loginShellProbe('/bin/tcsh')).toBeUndefined();
    expect(loginShellProbe('')).toBeUndefined();
    const run = posixRun({ loginPath: '/never' });
    const fs = fakeFs({ '/Users/u/.local/bin/claude': NATIVE });
    const loc = new ClaudeLocator({ platform: 'darwin', env: { PATH: '/usr/bin:/bin', SHELL: '/opt/homebrew/bin/nu' }, homeDir: '/Users/u', fs, run });
    const info = await loc.locate();
    expect(info).toMatchObject({ found: true, path: '/Users/u/.local/bin/claude', source: 'common' });
    expect(run.calls.some((c) => c.command.endsWith('/nu'))).toBe(false);
    expect(await loc.shellEnv()).toEqual({});
  });

  it('parseShellEnv ignores banners and reads both values; an empty value is absent', () => {
    const out = 'Last login: …\nwelcome\n__AO_PATH_START__/opt/homebrew/bin:/usr/bin__AO_PATH_END____AO_CCD_START__/Users/u/.claude-work__AO_CCD_END__';
    expect(parseShellEnv(out)).toEqual({ PATH: '/opt/homebrew/bin:/usr/bin', CLAUDE_CONFIG_DIR: '/Users/u/.claude-work' });
    expect(parseShellEnv('__AO_PATH_START__/a__AO_PATH_END____AO_CCD_START____AO_CCD_END__')).toEqual({ PATH: '/a' });
    expect(parseShellEnv('prompt> ')).toEqual({});
  });

  it('shellEnv runs the probe once, with TERM=dumb and the 8 s default timeout, and reports CLAUDE_CONFIG_DIR', async () => {
    const timeouts: number[] = [];
    const run: RunCommand = async (command, args, opts) => {
      timeouts.push(opts.timeoutMs);
      if (args[0] === '-ilc') return { code: 0, stdout: '__AO_PATH_START__/x/bin__AO_PATH_END____AO_CCD_START__~/cc__AO_CCD_END__', stderr: '' };
      return { code: 1, stdout: '', stderr: '' };
    };
    const loc = new ClaudeLocator({ platform: 'darwin', env: { PATH: '/usr/bin', SHELL: '/bin/zsh' }, homeDir: '/Users/u', fs: fakeFs({}), run });
    expect(await loc.shellEnv()).toEqual({ PATH: '/x/bin', CLAUDE_CONFIG_DIR: '~/cc' });
    await loc.locate();
    await loc.refresh();
    expect(await loc.searchPath()).toBe('/x/bin:/usr/bin');
    expect(timeouts[0]).toBe(8000);
  });
});

describe('static install locations (the login shell gave nothing)', () => {
  it('the native installer comes first: an older local install never shadows it', async () => {
    expect(commonClaudeLocations('linux', '/home/u', {}).slice(0, 2)).toEqual(['/home/u/.local/bin/claude', '/home/u/.claude/local/claude']);
    const run = posixRun({ version: '2.1.80' });
    const fs = fakeFs({ '/Users/u/.claude/local/claude': NATIVE, '/Users/u/.local/bin/claude': NATIVE });
    const loc = new ClaudeLocator({ platform: 'darwin', env: { PATH: '/usr/bin:/bin' }, homeDir: '/Users/u', fs, run });
    expect((await loc.locate()).path).toBe('/Users/u/.local/bin/claude');
  });

  it('macOS: Homebrew on both architectures and the version managers; Linux / Windows lists unchanged apart from the order', () => {
    const mac = commonClaudeLocations('darwin', '/Users/u', {}, 'v22.11.0');
    for (const p of [
      '/opt/homebrew/bin/claude',
      '/usr/local/bin/claude',
      '/Users/u/.nvm/versions/node/v22.11.0/bin/claude',
      '/Users/u/.volta/bin/claude',
      '/Users/u/Library/Application Support/fnm/aliases/default/bin/claude',
      '/Users/u/.local/share/fnm/aliases/default/bin/claude',
      '/Users/u/.asdf/shims/claude',
      '/Users/u/.local/share/mise/shims/claude',
      '/Users/u/Library/pnpm/claude',
      '/Users/u/.yarn/bin/claude'
    ]) {
      expect(mac, p).toContain(p);
    }
    expect(commonClaudeLocations('linux', '/home/u', {})).toEqual([
      '/home/u/.local/bin/claude',
      '/home/u/.claude/local/claude',
      '/opt/homebrew/bin/claude',
      '/usr/local/bin/claude',
      '/usr/bin/claude',
      '/home/u/.npm-global/bin/claude',
      '/home/u/.bun/bin/claude'
    ]);
    expect(commonClaudeLocations('win32', 'C:\\Users\\u', { USERPROFILE: 'C:\\Users\\u', APPDATA: 'C:\\Users\\u\\AppData\\Roaming' })).toHaveLength(4);
  });

  it('nvm: the newest Node version folder', async () => {
    expect(newestNodeVersionDir(['v18.20.4', 'v22.2.0', 'v22.11.0', 'system', '.cache'])).toBe('v22.11.0');
    expect(newestNodeVersionDir([])).toBeUndefined();
    const cli = '/Users/u/.nvm/versions/node/v22.11.0/bin/claude';
    const fs: LocatorFs = {
      ...fakeFs({ [cli]: '#!/bin/sh\nexec node "$0.js" "$@"\n', '/Users/u/.nvm/versions/node/v22.11.0/bin/node': NATIVE }),
      readdir: async (p) => (p === '/Users/u/.nvm/versions/node' ? ['v18.20.4', 'v22.11.0'] : [])
    };
    const run = posixRun();
    const loc = new ClaudeLocator({ platform: 'darwin', env: { PATH: '/usr/bin:/bin' }, homeDir: '/Users/u', fs, run });
    expect(await loc.locate()).toMatchObject({ found: true, path: cli, source: 'common' });
    // `node` sits next to it: that folder leads the PATH of the processes we start
    const versionCall = run.calls.find((c) => c.args.includes('--version'));
    expect(versionCall?.env?.PATH?.split(':')[0]).toBe('/Users/u/.nvm/versions/node/v22.11.0/bin');
    expect((await loc.childEnv({})).PATH?.split(':')[0]).toBe('/Users/u/.nvm/versions/node/v22.11.0/bin');
  });
});

describe('cached CLI after a self-update', () => {
  it('a version file that was replaced or deleted is probed again', async () => {
    const files: Record<string, string> = { '/Users/u/.local/share/claude/versions/2.1.80': NATIVE };
    const links: Record<string, string> = { '/Users/u/.local/bin/claude': '/Users/u/.local/share/claude/versions/2.1.80' };
    const fs = fakeFs(files, links);
    let version = '2.1.80';
    const run = fakeRun((_c, args) => (args.includes('--version') ? { stdout: `${version} (Claude Code)` } : { code: 1 }));
    const loc = new ClaudeLocator({ platform: 'darwin', env: { PATH: '/usr/bin' }, homeDir: '/Users/u', fs, run });
    expect(await loc.locate()).toMatchObject({ version: '2.1.80', launch: { kind: 'native', path: '/Users/u/.local/share/claude/versions/2.1.80' } });
    // the installer switches the link to a new version and deletes the old file
    files['/Users/u/.local/share/claude/versions/2.1.90'] = NATIVE;
    links['/Users/u/.local/bin/claude'] = '/Users/u/.local/share/claude/versions/2.1.90';
    delete files['/Users/u/.local/share/claude/versions/2.1.80'];
    version = '2.1.90';
    expect(await loc.locate()).toMatchObject({ version: '2.1.90', launch: { kind: 'native', path: '/Users/u/.local/share/claude/versions/2.1.90' } });
    // switched but the old file kept: probed again too
    files['/Users/u/.local/share/claude/versions/2.2.0'] = NATIVE;
    links['/Users/u/.local/bin/claude'] = '/Users/u/.local/share/claude/versions/2.2.0';
    version = '2.2.0';
    expect((await loc.locate()).version).toBe('2.2.0');
    // unchanged: the cache is used (no new --version run)
    const n = run.calls.length;
    await loc.locate();
    expect(run.calls.length).toBe(n);
  });
});

describe('defaultRun (real processes)', () => {
  const node = process.execPath;

  it('closes stdin: a program that asks something does not wait', async () => {
    const t = Date.now();
    const r = await defaultRun(node, ['-e', "let d='';process.stdin.on('data',(c)=>d+=c).on('end',()=>process.stdout.write('got:'+d))"], { timeoutMs: 5000 });
    expect(r.stdout).toBe('got:');
    expect(Date.now() - t).toBeLessThan(3000);
  });

  it('on timeout it resolves at once, even when a child process keeps the output open', async () => {
    const t = Date.now();
    const script =
      "require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{stdio:'inherit'});process.stdout.write('early');setTimeout(()=>{},30000)";
    const r = await defaultRun(node, ['-e', script], { timeoutMs: 500 });
    expect(r.timedOut).toBe(true);
    expect(r.stdout).toBe('early');
    expect(Date.now() - t).toBeLessThan(3000);
  });

  it('reports a missing program and a non-zero exit without throwing', async () => {
    expect((await defaultRun('/nonexistent/claude', ['--version'], { timeoutMs: 2000 })).code).toBeNull();
    const r = await defaultRun(node, ['-e', "process.stdout.write('out');process.stderr.write('err');process.exitCode=3"], { timeoutMs: 5000 });
    expect(r).toMatchObject({ code: 3, stdout: 'out', stderr: 'err' });
  });
});

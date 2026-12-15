/**
 * Finds the user's Claude Code CLI and works out how the Agent SDK must launch it.
 *
 * Search order: settings override → PATH (process PATH merged with the login-shell PATH,
 * because GUI apps on macOS/Linux do not inherit it) → common install locations → npm
 * global prefix → (dev only) the SDK's own platform package.
 *
 * How the result is handed to the SDK (see `sdkLaunchOptions`):
 *   - native binary (macOS/Linux `claude`, Windows `claude.exe`, shell-script launchers):
 *       `pathToClaudeCodeExecutable: <path>` — the SDK spawns it directly.
 *   - JavaScript entry (npm `cli.js` reached through a symlink, a `#!/usr/bin/env node`
 *     script, or a Windows `claude.cmd` npm shim whose target we parse):
 *       `pathToClaudeCodeExecutable: <script>`, `executable: 'node'` and a
 *       `spawnClaudeCodeProcess` that runs the script with an absolute Node binary
 *       (falling back to Electron itself with ELECTRON_RUN_AS_NODE=1).
 *
 * No Electron imports: every process/file-system access is injectable for tests.
 */
import { spawn as nodeSpawn, execFile } from 'node:child_process';
import type { SpawnOptions as SdkSpawnOptions, SpawnedProcess } from '@anthropic-ai/claude-agent-sdk';
import { promises as fsp } from 'node:fs';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';

export type CliSource = 'settings' | 'path' | 'common' | 'npm-prefix' | 'sdk-bundled';

export type CliLaunch =
  | { kind: 'native'; path: string }
  | { kind: 'node'; script: string; runtime: string; runtimeIsElectron: boolean };

export interface ClaudeCliInfo {
  found: boolean;
  /** path as found (symlink / shim / override); also set when an override is invalid */
  path?: string;
  source?: CliSource;
  version?: string;
  launch?: CliLaunch;
  error?: string;
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  error?: string;
  timedOut?: boolean;
}

export type RunCommand = (
  command: string,
  args: string[],
  opts: { timeoutMs: number; env?: NodeJS.ProcessEnv }
) => Promise<RunResult>;

export interface LocatorFs {
  /** exists and is a regular file (following symlinks) */
  isFile(p: string): Promise<boolean>;
  realpath(p: string): Promise<string>;
  /** first `bytes` bytes as latin1/utf8 text ('' on error) */
  readHead(p: string, bytes: number): Promise<string>;
}

export interface LocatorDeps {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  fs?: LocatorFs;
  run?: RunCommand;
  /** settings override (`settings.claudeExecutablePath`) */
  overridePath?: () => string | undefined;
  /** dev only: the SDK's bundled platform CLI, if present */
  sdkBundledCli?: () => string | undefined;
  /** Electron binary that can execute JS with ELECTRON_RUN_AS_NODE=1 (fallback runtime) */
  electronExecPath?: string;
  /** login-shell PATH probe timeout (ms), default 3000 */
  shellTimeoutMs?: number;
  /** `claude --version` timeout (ms), default 5000 */
  versionTimeoutMs?: number;
}

const JS_EXT = /\.(?:c|m)?js$/i;
const PATH_MARK_START = '__AO_PATH_START__';
const PATH_MARK_END = '__AO_PATH_END__';

export const defaultLocatorFs: LocatorFs = {
  async isFile(p) {
    try {
      return (await fsp.stat(p)).isFile();
    } catch {
      return false;
    }
  },
  realpath: (p) => fsp.realpath(p),
  async readHead(p, bytes) {
    let fh: fsp.FileHandle | undefined;
    try {
      fh = await fsp.open(p, 'r');
      const buf = Buffer.alloc(bytes);
      const { bytesRead } = await fh.read(buf, 0, bytes, 0);
      return buf.subarray(0, bytesRead).toString('utf8');
    } catch {
      return '';
    } finally {
      await fh?.close().catch(() => undefined);
    }
  }
};

/** execFile wrapper that never rejects and never uses a shell. */
export const defaultRun: RunCommand = (command, args, opts) =>
  new Promise((resolve) => {
    try {
      execFile(
        command,
        args,
        {
          timeout: opts.timeoutMs,
          killSignal: 'SIGKILL',
          maxBuffer: 1024 * 1024,
          windowsHide: true,
          encoding: 'utf8',
          ...(opts.env ? { env: opts.env } : {})
        },
        (err, stdout, stderr) => {
          const e = err as (NodeJS.ErrnoException & { killed?: boolean; code?: unknown }) | null;
          resolve({
            code: e ? (typeof e.code === 'number' ? e.code : null) : 0,
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? ''),
            ...(e ? { error: e.message } : {}),
            ...(e?.killed ? { timedOut: true } : {})
          });
        }
      );
    } catch (err) {
      resolve({ code: null, stdout: '', stderr: '', error: err instanceof Error ? err.message : String(err) });
    }
  });

/** First semver-looking token of `claude --version` output ("2.1.347 (Claude Code)", "v1.2.3"). */
export function parseVersion(output: string): string | undefined {
  return /(?:^|[^\d.])(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]*[0-9A-Za-z])?)/.exec(output)?.[1];
}

/** Extracts the PATH printed between our markers by `$SHELL -ilc`. */
export function parseShellPath(output: string): string | undefined {
  const start = output.lastIndexOf(PATH_MARK_START);
  if (start < 0) return undefined;
  const from = start + PATH_MARK_START.length;
  const end = output.indexOf(PATH_MARK_END, from);
  if (end < 0) return undefined;
  const value = output.slice(from, end).trim();
  return value || undefined;
}

/** `a` entries first, then entries of `b` not already present (empty entries dropped). */
export function mergePathLists(a: string | undefined, b: string | undefined, delimiter: string): string {
  const out: string[] = [];
  for (const list of [a, b]) {
    for (const entry of (list ?? '').split(delimiter)) {
      if (entry && !out.includes(entry)) out.push(entry);
    }
  }
  return out.join(delimiter);
}

/**
 * Target script of an npm `.cmd` shim, e.g.
 *   ... "%_prog%"  "%dp0%\node_modules\@anthropic-ai\claude-code\cli.js" %*
 * Returns the path relative to the shim's directory (backslashes), or undefined.
 */
export function parseCmdShimTarget(text: string): string | undefined {
  const re = /"%~?dp0%?\\?([^"%]+?\.(?:c|m)?js|[^"%]+?\.exe)"/gi;
  let found: string | undefined;
  for (const m of text.matchAll(re)) {
    const rel = m[1];
    if (!rel || /(^|\\)node\.exe$/i.test(rel)) continue;
    found = rel;
  }
  return found;
}

function envGet(env: NodeJS.ProcessEnv, name: string, platform: NodeJS.Platform): string | undefined {
  if (platform !== 'win32') return env[name];
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
  return key ? env[key] : undefined;
}

export class ClaudeLocator {
  private readonly platform: NodeJS.Platform;
  private readonly env: NodeJS.ProcessEnv;
  private readonly home: string;
  private readonly fs: LocatorFs;
  private readonly run: RunCommand;
  private readonly p: typeof posix;
  private readonly delimiter: string;
  private cached: Promise<ClaudeCliInfo> | null = null;
  private pathPromise: Promise<string> | null = null;

  constructor(private readonly deps: LocatorDeps = {}) {
    this.platform = deps.platform ?? process.platform;
    this.env = deps.env ?? process.env;
    this.home = deps.homeDir ?? homedir();
    this.fs = deps.fs ?? defaultLocatorFs;
    this.run = deps.run ?? defaultRun;
    this.p = this.platform === 'win32' ? win32 : posix;
    this.delimiter = this.platform === 'win32' ? ';' : ':';
  }

  /** Cached probe result. */
  locate(): Promise<ClaudeCliInfo> {
    this.cached ??= this.probe().catch((err: unknown) => ({
      found: false,
      error: err instanceof Error ? err.message : String(err)
    }));
    return this.cached;
  }

  /** Forget the cache (the login-shell PATH is re-read too) and probe again. */
  refresh(): Promise<ClaudeCliInfo> {
    this.invalidate(true);
    return this.locate();
  }

  invalidate(includeShellPath = false): void {
    this.cached = null;
    if (includeShellPath) this.pathPromise = null;
  }

  /**
   * PATH to search and to hand to child processes: the login-shell PATH (macOS/Linux)
   * followed by the process PATH. Never rejects.
   */
  searchPath(): Promise<string> {
    this.pathPromise ??= this.computeSearchPath();
    return this.pathPromise;
  }

  /** Environment for processes we spawn (augmented PATH on macOS/Linux). */
  async childEnv(base: NodeJS.ProcessEnv = this.env): Promise<NodeJS.ProcessEnv> {
    if (this.platform === 'win32') return { ...base };
    return { ...base, PATH: await this.searchPath() };
  }

  private async computeSearchPath(): Promise<string> {
    const own = envGet(this.env, 'PATH', this.platform);
    if (this.platform === 'win32') return own ?? '';
    const shell = this.env.SHELL || (this.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
    let login: string | undefined;
    try {
      const res = await this.run(shell, ['-ilc', `printf '${PATH_MARK_START}%s${PATH_MARK_END}' "$PATH"`], {
        timeoutMs: this.deps.shellTimeoutMs ?? 3000,
        env: { ...this.env, TERM: 'dumb' }
      });
      login = parseShellPath(res.stdout);
    } catch {
      login = undefined;
    }
    return mergePathLists(login, own, ':');
  }

  private expandHome(p: string): string {
    if (p === '~') return this.home;
    if (p.startsWith('~/') || p.startsWith('~\\')) return this.p.join(this.home, p.slice(2));
    return p;
  }

  private executableNames(): string[] {
    if (this.platform !== 'win32') return ['claude'];
    const pathext = (envGet(this.env, 'PATHEXT', this.platform) ?? '.COM;.EXE;.BAT;.CMD')
      .split(';')
      .map((e) => e.trim().toLowerCase())
      .filter((e) => e === '.exe' || e === '.cmd' || e === '.bat' || e === '.com');
    const exts = pathext.length > 0 ? pathext : ['.exe', '.cmd'];
    return [...new Set(exts)].map((e) => `claude${e}`);
  }

  /**
   * Git Bash, found the way Claude Code finds it on Windows (Claude Code runs command hooks through
   * it, and Git for Windows ships curl). In order:
   *   1. CLAUDE_CODE_GIT_BASH_PATH, if that file exists;
   *   2. `git.exe` on PATH → `<git>\..\..\bin\bash.exe`: `…\Git\cmd\git.exe` gives
   *      `…\Git\bin\bash.exe`, `…\Git\bin\git.exe` its sibling `bash.exe` (it must exist);
   *   3. `%ProgramFiles%`, `%ProgramFiles(x86)%`, `%LOCALAPPDATA%\Programs` + `\Git\bin\bash.exe`.
   * Undefined when none exists, and on every other platform. Never rejects.
   */
  async findGitBash(): Promise<string | undefined> {
    if (this.platform !== 'win32') return undefined;
    try {
      const fromEnv = envGet(this.env, 'CLAUDE_CODE_GIT_BASH_PATH', this.platform)?.trim();
      if (fromEnv && (await this.fs.isFile(fromEnv))) return fromEnv;
      const git = await this.findOnPath(['git.exe']);
      if (git) {
        const bash = this.p.join(this.p.dirname(this.p.dirname(git)), 'bin', 'bash.exe');
        if (await this.fs.isFile(bash)) return bash;
      }
      const roots = [
        envGet(this.env, 'ProgramFiles', this.platform),
        envGet(this.env, 'ProgramFiles(x86)', this.platform),
        ((local) => (local ? this.p.join(local, 'Programs') : undefined))(envGet(this.env, 'LOCALAPPDATA', this.platform))
      ];
      for (const root of roots) {
        if (!root) continue;
        const bash = this.p.join(root, 'Git', 'bin', 'bash.exe');
        if (await this.fs.isFile(bash)) return bash;
      }
    } catch {
      /* unreadable: treat as not found */
    }
    return undefined;
  }

  private async findOnPath(names: string[]): Promise<string | undefined> {
    const dirs = (await this.searchPath()).split(this.delimiter).filter(Boolean);
    for (const dir of dirs) {
      for (const name of names) {
        const candidate = this.p.join(dir, name);
        if (await this.fs.isFile(candidate)) return candidate;
      }
    }
    return undefined;
  }

  private commonLocations(): string[] {
    const j = this.p.join;
    if (this.platform === 'win32') {
      const appData = envGet(this.env, 'APPDATA', this.platform) ?? j(this.home, 'AppData', 'Roaming');
      const profile = envGet(this.env, 'USERPROFILE', this.platform) ?? this.home;
      return [
        j(profile, '.local', 'bin', 'claude.exe'),
        j(appData, 'npm', 'claude.cmd'),
        j(profile, '.claude', 'local', 'claude.exe'),
        j(profile, '.claude', 'local', 'claude.cmd')
      ];
    }
    return [
      j(this.home, '.claude', 'local', 'claude'),
      j(this.home, '.local', 'bin', 'claude'),
      '/opt/homebrew/bin/claude',
      '/usr/local/bin/claude',
      '/usr/bin/claude',
      j(this.home, '.npm-global', 'bin', 'claude'),
      j(this.home, '.bun', 'bin', 'claude')
    ];
  }

  private async npmPrefixCandidates(): Promise<string[]> {
    const prefixes: string[] = [];
    const fromEnv = envGet(this.env, 'npm_config_prefix', this.platform);
    if (fromEnv) prefixes.push(fromEnv);
    const res =
      this.platform === 'win32'
        ? await this.run('cmd.exe', ['/d', '/s', '/c', 'npm config get prefix'], { timeoutMs: 5000 })
        : await this.run('npm', ['config', 'get', 'prefix'], { timeoutMs: 5000, env: await this.childEnv() });
    const out = res.code === 0 ? res.stdout.trim().split(/\r?\n/).pop()?.trim() : undefined;
    if (out && this.p.isAbsolute(out)) prefixes.push(out);
    return [...new Set(prefixes)].map((prefix) =>
      this.platform === 'win32' ? this.p.join(prefix, 'claude.cmd') : this.p.join(prefix, 'bin', 'claude')
    );
  }

  private async probe(): Promise<ClaudeCliInfo> {
    const override = this.deps.overridePath?.()?.trim();
    if (override) {
      const path = this.expandHome(override);
      if (!(await this.fs.isFile(path))) {
        return {
          found: false,
          path,
          source: 'settings',
          error: `The Claude Code executable configured in settings does not exist: ${path}`
        };
      }
      return this.describe(path, 'settings');
    }

    const onPath = await this.findOnPath(this.executableNames());
    if (onPath) return this.describe(onPath, 'path');

    for (const candidate of this.commonLocations()) {
      if (await this.fs.isFile(candidate)) return this.describe(candidate, 'common');
    }

    for (const candidate of await this.npmPrefixCandidates()) {
      if (await this.fs.isFile(candidate)) return this.describe(candidate, 'npm-prefix');
    }

    const bundled = this.deps.sdkBundledCli?.();
    if (bundled && (await this.fs.isFile(bundled))) return this.describe(bundled, 'sdk-bundled');

    return { found: false, error: 'Claude Code CLI (claude) was not found on PATH or in the usual install locations.' };
  }

  private async describe(path: string, source: CliSource): Promise<ClaudeCliInfo> {
    let launch: CliLaunch;
    try {
      launch = await this.resolveLaunch(path);
    } catch (err) {
      return { found: false, path, source, error: err instanceof Error ? err.message : String(err) };
    }
    const version = await this.version(launch);
    return { found: true, path, source, launch, ...(version ? { version } : {}) };
  }

  /** Decides how the SDK must start the CLI found at `path`. */
  async resolveLaunch(path: string): Promise<CliLaunch> {
    let real = path;
    try {
      real = await this.fs.realpath(path);
    } catch {
      real = path;
    }

    if (this.platform === 'win32') {
      const ext = this.p.extname(real).toLowerCase();
      if (ext === '.exe' || ext === '.com') return { kind: 'native', path: real };
      if (JS_EXT.test(real)) return this.nodeLaunch(real, this.p.dirname(real));
      if (ext === '.cmd' || ext === '.bat') {
        const rel = parseCmdShimTarget(await this.fs.readHead(real, 16 * 1024));
        if (!rel) throw new Error(`Unsupported launcher script (could not find its target): ${real}`);
        const target = this.p.resolve(this.p.dirname(real), rel);
        if (!(await this.fs.isFile(target))) throw new Error(`The launcher ${real} points to a missing file: ${target}`);
        if (/\.exe$/i.test(target)) return { kind: 'native', path: target };
        return this.nodeLaunch(target, this.p.dirname(real));
      }
      throw new Error(`Unsupported Claude Code executable type: ${real}`);
    }

    if (JS_EXT.test(real)) return this.nodeLaunch(real);
    const head = await this.fs.readHead(real, 256);
    if (head.startsWith('#!')) {
      const nl = head.indexOf('\n');
      const shebang = nl >= 0 ? head.slice(0, nl) : head;
      if (/\bnode\b/.test(shebang)) return this.nodeLaunch(real);
    }
    return { kind: 'native', path: real };
  }

  private async nodeLaunch(script: string, shimDir?: string): Promise<CliLaunch> {
    if (this.platform === 'win32' && shimDir) {
      const local = this.p.join(shimDir, 'node.exe');
      if (await this.fs.isFile(local)) return { kind: 'node', script, runtime: local, runtimeIsElectron: false };
    }
    const node = await this.findOnPath(this.platform === 'win32' ? ['node.exe'] : ['node']);
    if (node) return { kind: 'node', script, runtime: node, runtimeIsElectron: false };
    if (this.deps.electronExecPath) {
      return { kind: 'node', script, runtime: this.deps.electronExecPath, runtimeIsElectron: true };
    }
    throw new Error(`Claude Code at ${script} needs Node.js, which was not found on PATH.`);
  }

  private async version(launch: CliLaunch): Promise<string | undefined> {
    const timeoutMs = this.deps.versionTimeoutMs ?? 5000;
    const env = await this.childEnv();
    const res =
      launch.kind === 'native'
        ? await this.run(launch.path, ['--version'], { timeoutMs, env })
        : await this.run(launch.runtime, [launch.script, '--version'], {
            timeoutMs,
            env: launch.runtimeIsElectron ? { ...env, ELECTRON_RUN_AS_NODE: '1' } : env
          });
    return parseVersion(res.stdout) ?? parseVersion(res.stderr);
  }
}

/** The subset of SDK `Options` that tells it how to start Claude Code. */
export interface CliLaunchOptions {
  pathToClaudeCodeExecutable?: string;
  executable?: 'node';
  spawnClaudeCodeProcess?: (o: SdkSpawnOptions) => SpawnedProcess;
}

export type SpawnFn = typeof nodeSpawn;

/**
 * SDK options for a resolved launch. `onStderr` receives the child's stderr when we spawn
 * it ourselves (the SDK's own `stderr` option only covers its built-in spawn).
 */
export function sdkLaunchOptions(
  launch: CliLaunch,
  opts: { spawn?: SpawnFn; onStderr?: (chunk: string) => void } = {}
): CliLaunchOptions {
  if (launch.kind === 'native') return { pathToClaudeCodeExecutable: launch.path };
  const spawnFn = opts.spawn ?? nodeSpawn;
  return {
    pathToClaudeCodeExecutable: launch.script,
    executable: 'node',
    spawnClaudeCodeProcess: (o) => {
      // The SDK passes `command: 'node', args: [script, ...cliArgs]` for *.js entries and
      // `command: script, args: cliArgs` for extension-less scripts: normalise both.
      const args = o.command === launch.script ? [launch.script, ...o.args] : o.args;
      const env = launch.runtimeIsElectron ? { ...o.env, ELECTRON_RUN_AS_NODE: '1' } : o.env;
      const child = spawnFn(launch.runtime, args, {
        ...(o.cwd ? { cwd: o.cwd } : {}),
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        signal: o.signal,
        windowsHide: true
      });
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk: string) => opts.onStderr?.(chunk));
      return child as SpawnedProcess;
    }
  };
}

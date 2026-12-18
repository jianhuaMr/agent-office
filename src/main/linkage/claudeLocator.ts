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
import { spawn as nodeSpawn } from 'node:child_process';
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
  /** entry names of a directory ([] on error); optional (version-manager folders) */
  readdir?(p: string): Promise<string[]>;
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
  /** login-shell probe timeout (ms), default 8000 (it never blocks the UI: it runs once, in the background) */
  shellTimeoutMs?: number;
  /** `claude --version` timeout (ms), default 5000 */
  versionTimeoutMs?: number;
}

const JS_EXT = /\.(?:c|m)?js$/i;
const PATH_MARK_START = '__AO_PATH_START__';
const PATH_MARK_END = '__AO_PATH_END__';
const CCD_MARK_START = '__AO_CCD_START__';
const CCD_MARK_END = '__AO_CCD_END__';

/** shells whose `-i -l -c` and `printf '%s' "$PATH"` / `${VAR-}` we know (POSIX family) */
const POSIX_SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'oksh', 'yash']);

/**
 * How to ask the user's login shell for its PATH and CLAUDE_CONFIG_DIR, or undefined for a shell
 * we do not know (then only the static locations are used: a wrong syntax would lose both).
 * POSIX shells: one builtin printf, `${CLAUDE_CONFIG_DIR-}` (no error under `set -u`).
 * fish: PATH is a list (`"$PATH"` would join it with spaces), and `${…}` is a syntax error.
 */
export function loginShellProbe(shell: string): { args: string[] } | undefined {
  const name = posix.basename(shell.trim()).replace(/^-/, '');
  if (POSIX_SHELLS.has(name)) {
    return {
      args: [
        '-ilc',
        `printf '${PATH_MARK_START}%s${PATH_MARK_END}${CCD_MARK_START}%s${CCD_MARK_END}' "$PATH" "\${CLAUDE_CONFIG_DIR-}"`
      ]
    };
  }
  if (name === 'fish') {
    return {
      args: [
        '-i',
        '-l',
        '-c',
        `printf '${PATH_MARK_START}%s${PATH_MARK_END}' (string join : $PATH); printf '${CCD_MARK_START}%s${CCD_MARK_END}' "$CLAUDE_CONFIG_DIR"`
      ]
    };
  }
  return undefined;
}

/** What the login shell reported (each value only when it printed one). */
export interface ShellEnv {
  PATH?: string;
  CLAUDE_CONFIG_DIR?: string;
}

export const defaultLocatorFs: LocatorFs = {
  async isFile(p) {
    try {
      return (await fsp.stat(p)).isFile();
    } catch {
      return false;
    }
  },
  realpath: (p) => fsp.realpath(p),
  async readdir(p) {
    try {
      return await fsp.readdir(p);
    } catch {
      return [];
    }
  },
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

/**
 * Runs a program (never through a shell) and collects its output. Never rejects.
 * - stdin is closed (`/dev/null`): an rc file that asks something (`read`, an update prompt)
 *   gets EOF at once instead of waiting forever;
 * - on timeout the whole process group is killed (macOS/Linux: the child is a group leader) and
 *   the promise resolves right away — a background job of an rc file that keeps the output pipe
 *   open cannot hold it;
 * - output is capped at 1 MiB per stream.
 */
export const defaultRun: RunCommand = (command, args, opts) =>
  new Promise((resolve) => {
    const MAX = 1024 * 1024;
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (r: RunResult): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    let child: ReturnType<typeof nodeSpawn>;
    try {
      child = nodeSpawn(command, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32',
        ...(opts.env ? { env: opts.env } : {})
      });
    } catch (err) {
      resolve({ code: null, stdout: '', stderr: '', error: err instanceof Error ? err.message : String(err) });
      return;
    }
    const timer = setTimeout(() => {
      try {
        if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
      child.stdout?.destroy();
      child.stderr?.destroy();
      finish({ code: null, stdout, stderr, error: `timed out after ${opts.timeoutMs} ms`, timedOut: true });
    }, opts.timeoutMs);
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (c: string) => {
      if (stdout.length < MAX) stdout += c;
    });
    child.stderr?.on('data', (c: string) => {
      if (stderr.length < MAX) stderr += c;
    });
    child.once('error', (err) => finish({ code: null, stdout, stderr, error: err.message }));
    child.once('close', (code, signal) =>
      finish({ code, stdout, stderr, ...(code === 0 ? {} : { error: signal ? `killed by ${signal}` : `exited with code ${code}` }) })
    );
  });

/** First semver-looking token of `claude --version` output ("2.1.347 (Claude Code)", "v1.2.3"). */
export function parseVersion(output: string): string | undefined {
  return /(?:^|[^\d.])(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]*[0-9A-Za-z])?)/.exec(output)?.[1];
}

function between(output: string, startMark: string, endMark: string): string | undefined {
  const start = output.lastIndexOf(startMark);
  if (start < 0) return undefined;
  const from = start + startMark.length;
  const end = output.indexOf(endMark, from);
  if (end < 0) return undefined;
  const value = output.slice(from, end).trim();
  return value || undefined;
}

/** Extracts the PATH printed between our markers by `$SHELL -ilc` (banners before it are ignored). */
export function parseShellPath(output: string): string | undefined {
  return between(output, PATH_MARK_START, PATH_MARK_END);
}

/** PATH and CLAUDE_CONFIG_DIR printed by the login-shell probe. */
export function parseShellEnv(output: string): ShellEnv {
  const PATH = parseShellPath(output);
  const ccd = between(output, CCD_MARK_START, CCD_MARK_END);
  return { ...(PATH ? { PATH } : {}), ...(ccd ? { CLAUDE_CONFIG_DIR: ccd } : {}) };
}

/** Highest `vX.Y.Z` of a list of folder names (nvm's `versions/node`), or undefined. */
export function newestNodeVersionDir(names: readonly string[]): string | undefined {
  let best: { name: string; v: number[] } | undefined;
  for (const name of names) {
    const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(name);
    if (!m) continue;
    const v = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (!best || v[0]! > best.v[0]! || (v[0] === best.v[0] && (v[1]! > best.v[1]! || (v[1] === best.v[1] && v[2]! > best.v[2]!)))) {
      best = { name, v };
    }
  }
  return best?.name;
}

/**
 * Where Claude Code is usually installed, when it is not on the PATH (a macOS app started from
 * Finder / the Dock gets launchd's minimal PATH, and the login-shell probe can fail). In order:
 * the native installer (`~/.local/bin/claude`) first — an older local install must not shadow
 * it — then the old local install, Homebrew (Apple silicon and Intel), system, npm / bun
 * globals; on macOS also version managers (volta, asdf, mise, pnpm, yarn, fnm). nvm's folder
 * holds one directory per Node version: `nvmDir` adds the newest one's `bin/claude` (darwin).
 */
export function commonClaudeLocations(platform: NodeJS.Platform, home: string, env: NodeJS.ProcessEnv, nvmVersion?: string): string[] {
  if (platform === 'win32') {
    const j = win32.join;
    const appData = envGet(env, 'APPDATA', platform) ?? j(home, 'AppData', 'Roaming');
    const profile = envGet(env, 'USERPROFILE', platform) ?? home;
    return [
      j(profile, '.local', 'bin', 'claude.exe'),
      j(appData, 'npm', 'claude.cmd'),
      j(profile, '.claude', 'local', 'claude.exe'),
      j(profile, '.claude', 'local', 'claude.cmd')
    ];
  }
  const j = posix.join;
  const out = [
    j(home, '.local', 'bin', 'claude'),
    j(home, '.claude', 'local', 'claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
    '/usr/bin/claude',
    j(home, '.npm-global', 'bin', 'claude'),
    j(home, '.bun', 'bin', 'claude')
  ];
  if (platform === 'darwin') {
    if (nvmVersion) out.push(j(home, '.nvm', 'versions', 'node', nvmVersion, 'bin', 'claude'));
    out.push(
      j(home, '.volta', 'bin', 'claude'),
      j(home, 'Library', 'Application Support', 'fnm', 'aliases', 'default', 'bin', 'claude'),
      j(home, '.local', 'share', 'fnm', 'aliases', 'default', 'bin', 'claude'),
      j(home, '.asdf', 'shims', 'claude'),
      j(home, '.local', 'share', 'mise', 'shims', 'claude'),
      j(home, 'Library', 'pnpm', 'claude'),
      j(home, '.yarn', 'bin', 'claude')
    );
  }
  return out;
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
  private shellPromise: Promise<ShellEnv> | null = null;
  private pathPromise: Promise<string> | null = null;
  /** folder of a CLI found outside the PATH (nvm / volta …: `node` sits next to it) */
  private extraBinDir: string | undefined;

  constructor(private readonly deps: LocatorDeps = {}) {
    this.platform = deps.platform ?? process.platform;
    this.env = deps.env ?? process.env;
    this.home = deps.homeDir ?? homedir();
    this.fs = deps.fs ?? defaultLocatorFs;
    this.run = deps.run ?? defaultRun;
    this.p = this.platform === 'win32' ? win32 : posix;
    this.delimiter = this.platform === 'win32' ? ';' : ':';
  }

  /**
   * Cached probe result. A found CLI whose file is gone, or whose link now points elsewhere (the
   * native installer updates itself by switching `~/.local/bin/claude` to a new version file and
   * deleting old ones), is probed again once.
   */
  async locate(): Promise<ClaudeCliInfo> {
    const info = await this.cachedProbe();
    if (!info.found || !(await this.isStale(info))) return info;
    this.cached = null;
    return this.cachedProbe();
  }

  private cachedProbe(): Promise<ClaudeCliInfo> {
    this.cached ??= this.probe().catch((err: unknown) => ({
      found: false,
      error: err instanceof Error ? err.message : String(err)
    }));
    return this.cached;
  }

  private async isStale(info: ClaudeCliInfo): Promise<boolean> {
    const launch = info.launch;
    if (!launch) return false;
    try {
      const target = launch.kind === 'native' ? launch.path : launch.script;
      if (!(await this.fs.isFile(target))) return true;
      if (launch.kind === 'native' && info.path && this.platform !== 'win32') {
        return (await this.fs.realpath(info.path)) !== launch.path;
      }
      return false;
    } catch {
      return true;
    }
  }

  /**
   * Forget the cached CLI and probe again. The login shell is not run again: it runs the user's
   * rc files (which may start agents or touch protected folders), so at most once per launch.
   */
  refresh(): Promise<ClaudeCliInfo> {
    this.invalidate();
    return this.locate();
  }

  /** Forget the cached CLI (`_includeShellPath` is kept for callers; the shell probe stays cached). */
  invalidate(_includeShellPath = false): void {
    this.cached = null;
  }

  /**
   * What the user's login shell reports (macOS/Linux): PATH and CLAUDE_CONFIG_DIR. Run at most
   * once per launch, in the background; {} when it fails, times out, or the shell is unknown.
   * Never rejects.
   */
  shellEnv(): Promise<ShellEnv> {
    this.shellPromise ??= this.probeShell();
    return this.shellPromise;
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
    const path = await this.searchPath();
    return { ...base, PATH: this.extraBinDir ? mergePathLists(this.extraBinDir, path, ':') : path };
  }

  private async probeShell(): Promise<ShellEnv> {
    if (this.platform === 'win32') return {};
    const shell = this.env.SHELL || (this.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
    const probe = loginShellProbe(shell);
    if (!probe) return {};
    try {
      const res = await this.run(shell, probe.args, {
        timeoutMs: this.deps.shellTimeoutMs ?? 8000,
        env: { ...this.env, TERM: 'dumb' }
      });
      return parseShellEnv(res.stdout);
    } catch {
      return {};
    }
  }

  private async computeSearchPath(): Promise<string> {
    const own = envGet(this.env, 'PATH', this.platform);
    if (this.platform === 'win32') return own ?? '';
    const login = (await this.shellEnv()).PATH;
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
    const list = await this.searchPath();
    const dirs = (this.extraBinDir ? mergePathLists(this.extraBinDir, list, this.delimiter) : list).split(this.delimiter).filter(Boolean);
    for (const dir of dirs) {
      for (const name of names) {
        const candidate = this.p.join(dir, name);
        if (await this.fs.isFile(candidate)) return candidate;
      }
    }
    return undefined;
  }

  private async commonLocations(): Promise<string[]> {
    let nvm: string | undefined;
    if (this.platform === 'darwin' && this.fs.readdir) {
      nvm = newestNodeVersionDir(await this.fs.readdir(this.p.join(this.home, '.nvm', 'versions', 'node')).catch(() => []));
    }
    return commonClaudeLocations(this.platform, this.home, this.env, nvm);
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
    this.extraBinDir = undefined;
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

    for (const candidate of await this.commonLocations()) {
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
    // found outside the PATH: its folder goes first on the children's PATH (nvm / volta / fnm keep
    // `node` there, and shell-script launchers call `node`)
    this.extraBinDir = this.platform !== 'win32' && (source === 'common' || source === 'npm-prefix') ? this.p.dirname(path) : undefined;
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

/**
 * "Continue in terminal": builds `cd <cwd> && claude --resume <sessionId>` and opens it in
 * a terminal window. Pure command building + an executor over an injectable `spawn`.
 *
 *   macOS   : a short `.command` script in a private folder under the app's userData
 *             (`<userData>/resume`), opened in Terminal with `open -a Terminal` — no
 *             AppleScript, so no Automation permission prompt
 *   Windows : Windows Terminal (`wt.exe -d <cwd> cmd /k ...`), else `cmd /c start`
 *   Linux   : $TERMINAL, x-terminal-emulator, gnome-terminal, konsole, xterm
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { readdirSync, statSync, unlinkSync } from 'node:fs';
import { chmod, mkdir, unlink, writeFile } from 'node:fs/promises';
import { join, posix } from 'node:path';

const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export function isSafeSessionId(id: string): boolean {
  return SESSION_ID_RE.test(id);
}

/** POSIX single-quoting: safe for any string. */
export function shellSingleQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** Quote a directory for the platform's shell (double quotes when that is safe). */
export function quotePath(path: string, platform: NodeJS.Platform): string {
  if (platform === 'win32') return `"${path.replace(/"/g, '')}"`; // '"' is not a legal Windows path character
  return /["$`\\!\n]/.test(path) ? shellSingleQuote(path) : `"${path}"`;
}

/**
 * `claude --resume <id>`; with `claudePath` (the CLI the app located, macOS/Linux) that path,
 * single-quoted, instead of a bare `claude`.
 */
export function resumeInvocation(sessionId: string, claudePath?: string): string {
  if (!isSafeSessionId(sessionId)) throw new Error(`invalid session id: ${sessionId}`);
  const exe = claudePath && claudePath.trim() ? shellSingleQuote(claudePath) : 'claude';
  return `${exe} --resume ${sessionId}`;
}

/** The command a user can paste into their shell to resume the session. */
export function buildResumeCommand(platform: NodeJS.Platform, cwd: string, sessionId: string): string {
  if (!isSafeSessionId(sessionId)) throw new Error(`invalid session id: ${sessionId}`);
  const cd = platform === 'win32' ? `cd /d ${quotePath(cwd, platform)}` : `cd ${quotePath(cwd, platform)}`;
  return `${cd} && ${resumeInvocation(sessionId)}`;
}

/** environment variables the macOS script hands the folder and the CLI path over in */
export const RESUME_DIR_VAR = 'AGENT_OFFICE_RESUME_DIR';
export const RESUME_CLI_VAR = 'AGENT_OFFICE_RESUME_CLI';

/**
 * The command the user's own shell runs: change to the project folder AGAIN (an rc file may have
 * changed directory, and Claude Code looks sessions up per folder), resume, then keep a login
 * shell open. The folder and the CLI path reach it only as "$VAR" expansions, which no shell
 * re-parses — so no path can break out of its quotes, whichever shell reads the command (fish
 * quotes differently from POSIX shells). fish takes `; and` instead of `&&` and no `--` after
 * `cd` (the folder is always absolute: the script exports `$PWD`).
 */
export function resumeInnerCommand(shell: 'posix' | 'fish', sessionId: string, hasClaudePath: boolean): string {
  if (!isSafeSessionId(sessionId)) throw new Error(`invalid session id: ${sessionId}`);
  const exe = hasClaudePath ? `"$${RESUME_CLI_VAR}"` : 'claude';
  const cd = shell === 'fish' ? `cd "$${RESUME_DIR_VAR}"; and` : `cd -- "$${RESUME_DIR_VAR}" &&`;
  return `${cd} ${exe} --resume ${sessionId}; exec "$SHELL" -l`;
}

/**
 * The macOS `.command` script: run by zsh, it changes to the project folder, then hands over to
 * the user's own shell as an interactive login shell — so ~/.zprofile AND ~/.zshrc (where nvm, fnm
 * and most PATH setups live) are read before `claude` runs — and leaves that shell open
 * afterwards. A login-only `#!/bin/zsh -l` would skip ~/.zshrc. fish takes its flags separately;
 * an unknown shell is not trusted with `-ilc`: zsh runs the command, then the user's shell opens.
 * `cwd` and `claudePath` are single-quoted once, for zsh, into environment variables; the inner
 * command only expands those variables (see resumeInnerCommand). The session id is validated.
 */
export function buildResumeScript(cwd: string, sessionId: string, claudePath?: string): string {
  const cli = claudePath && claudePath.trim() ? claudePath : undefined;
  const posixInner = shellSingleQuote(resumeInnerCommand('posix', sessionId, !!cli));
  const fishInner = shellSingleQuote(resumeInnerCommand('fish', sessionId, !!cli));
  return [
    '#!/bin/zsh',
    '# Agent Office: continue a Claude Code session in its project folder (this file is deleted shortly).',
    `cd -- ${shellSingleQuote(cwd)} || exit 1`,
    `export ${RESUME_DIR_VAR}="$PWD"`,
    ...(cli ? [`export ${RESUME_CLI_VAR}=${shellSingleQuote(cli)}`] : []),
    'export SHELL="${SHELL:-/bin/zsh}"',
    'case "${SHELL:t}" in',
    `  zsh|bash|sh|ksh|dash) exec "$SHELL" -ilc ${posixInner} ;;`,
    `  fish) exec "$SHELL" -i -l -c ${fishInner} ;;`,
    `  *) exec /bin/zsh -ilc ${posixInner} ;;`,
    'esac',
    ''
  ].join('\n');
}

/**
 * The located Claude Code CLI (set by linkage once it is found), used by the macOS script: a
 * Terminal window opened by the app may resolve a bare `claude` differently.
 */
let resumeClaudePath: string | undefined;
export function setResumeClaudePath(path: string | undefined): void {
  resumeClaudePath = path && path.trim() ? path : undefined;
}

/**
 * Where the macOS `.command` scripts are written: `<userData>/resume` (0700). File-system writes
 * stay inside the app's own data folder (docs/AGENTS.md rule 7).
 */
export function resumeScriptDir(userData: string): string {
  return join(userData, 'resume');
}

const SCRIPT_NAME_RE = /^resume-[A-Za-z0-9][A-Za-z0-9_-]{0,127}\.command$/;

/**
 * (v0.3.0) How old a script must be before the clean-up on quit deletes it. `open -a Terminal`
 * exits once Terminal accepted the file, but Terminal runs it only after its new window's login
 * shell has read its startup files, which can take seconds: a quit right after "continue in
 * terminal" must not delete the script before then. Anything younger is left for the startup
 * clear of the next launch (and the timed removal, SCRIPT_KEEP_MS, if the app keeps running).
 */
export const SCRIPT_DISPOSE_GRACE_MS = 30_000;

/** Whether a script last written at `mtimeMs` may be deleted now (`graceMs` 0: always). */
export function resumeScriptRemovable(mtimeMs: number, now: number, graceMs: number): boolean {
  return graceMs <= 0 || now - mtimeMs >= graceMs;
}

/**
 * Deletes the scripts this module wrote into `dir` (only `resume-<id>.command` files; anything
 * else is left alone). Synchronous, so it also completes on a quit that does not wait for async
 * clean-up. Run at startup with no grace (scripts left by a quit within SCRIPT_KEEP_MS) and on
 * dispose with SCRIPT_DISPOSE_GRACE_MS (`olderThanMs`: only files whose mtime is at least that old).
 * Never throws; returns how many files were removed.
 */
export function clearResumeScripts(dir: string, opts: { olderThanMs?: number; now?: number } = {}): number {
  const grace = opts.olderThanMs ?? 0;
  const now = opts.now ?? Date.now();
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return 0; // no folder yet: nothing was ever written
  }
  let removed = 0;
  for (const name of names) {
    if (!SCRIPT_NAME_RE.test(name)) continue;
    try {
      if (grace > 0 && !resumeScriptRemovable(statSync(join(dir, name)).mtimeMs, now, grace)) continue;
      unlinkSync(join(dir, name));
      removed++;
    } catch {
      /* already gone */
    }
  }
  return removed;
}

/** AppleScript string literal body. */
export function appleScriptString(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export interface LaunchSpec {
  /** human readable name for logs */
  name: string;
  command: string;
  args: string[];
  cwd?: string;
  windowsVerbatimArguments?: boolean;
  /** wait for the process to exit and require exit code 0 (short-lived launchers) */
  waitForExit?: boolean;
  /** a script to write (mode 0700, in a 0700 folder) before running; deleted again afterwards */
  script?: { path: string; content: string };
}

export function terminalLaunchCandidates(
  platform: NodeJS.Platform,
  cwd: string,
  sessionId: string,
  env: NodeJS.ProcessEnv = {},
  opts: { claudePath?: string; scriptDir?: string } = {}
): LaunchSpec[] {
  if (!isSafeSessionId(sessionId)) throw new Error(`invalid session id: ${sessionId}`);
  const resume = `claude --resume ${sessionId}`;
  if (platform === 'darwin') {
    // `open -a Terminal` runs a `.command` file in a new Terminal window: LaunchServices, no Apple
    // Events, so no Automation permission. `open` exits 0 once Terminal accepted the file.
    // Without a script folder (userData) there is nothing to write into: no candidate.
    if (!opts.scriptDir) return [];
    const path = posix.join(opts.scriptDir, `resume-${sessionId}.command`);
    const claudePath = 'claudePath' in opts ? opts.claudePath : resumeClaudePath;
    return [
      {
        name: 'Terminal',
        command: '/usr/bin/open',
        args: ['-a', 'Terminal', path],
        waitForExit: true,
        script: { path, content: buildResumeScript(cwd, sessionId, claudePath) }
      }
    ];
  }
  if (platform === 'win32') {
    const dir = cwd.replace(/"/g, '');
    // wt.exe splits its command line into sub-commands at every ';': escape them as '\;'
    const wt = (s: string): string => s.replace(/;/g, '\\;');
    return [
      { name: 'Windows Terminal', command: 'wt.exe', args: ['-d', wt(dir), 'cmd', '/k', wt(resume)], cwd: dir },
      {
        name: 'cmd',
        command: 'cmd.exe',
        args: ['/d', '/s', '/c', `"start "" /D "${dir}" cmd /k "${resume}""`],
        cwd: dir,
        windowsVerbatimArguments: true
      }
    ];
  }
  // Linux & other Unixes: run through sh, keep the terminal open afterwards.
  const inner = `${buildResumeCommand(platform, cwd, sessionId)}; exec "\${SHELL:-/bin/sh}"`;
  const out: LaunchSpec[] = [];
  const custom = env.TERMINAL?.trim();
  if (custom && /^[\w./+-]+$/.test(custom)) out.push({ name: custom, command: custom, args: ['-e', 'sh', '-c', inner], cwd });
  out.push(
    { name: 'x-terminal-emulator', command: 'x-terminal-emulator', args: ['-e', 'sh', '-c', inner], cwd },
    { name: 'gnome-terminal', command: 'gnome-terminal', args: [`--working-directory=${cwd}`, '--', 'sh', '-c', inner], cwd },
    { name: 'konsole', command: 'konsole', args: ['--workdir', cwd, '-e', 'sh', '-c', inner], cwd },
    { name: 'xterm', command: 'xterm', args: ['-e', 'sh', '-c', inner], cwd }
  );
  return out;
}

export interface SpawnedLike {
  once(event: 'spawn', cb: () => void): unknown;
  once(event: 'error', cb: (err: Error) => void): unknown;
  once(event: 'exit', cb: (code: number | null) => void): unknown;
  unref(): void;
}

export type TerminalSpawn = (
  command: string,
  args: string[],
  options: { cwd?: string; detached: boolean; stdio: 'ignore'; windowsVerbatimArguments?: boolean; windowsHide: boolean }
) => SpawnedLike;

const defaultSpawn: TerminalSpawn = (command, args, options) => nodeSpawn(command, args, options);

/** File access for `LaunchSpec.script` (injectable for tests). */
export interface ScriptIo {
  write(path: string, content: string): Promise<void>;
  /** delete the script after `ms` (the terminal has read it long before) */
  removeLater(path: string, ms: number): void;
}

/** how long a written script is kept */
export const SCRIPT_KEEP_MS = 60_000;

export const defaultScriptIo: ScriptIo = {
  async write(path, content) {
    await mkdir(posix.dirname(path), { recursive: true, mode: 0o700 });
    await chmod(posix.dirname(path), 0o700);
    await writeFile(path, content, { encoding: 'utf8', mode: 0o700 });
    await chmod(path, 0o700); // an existing file keeps its mode on write
  },
  removeLater(path, ms) {
    const t = setTimeout(() => void unlink(path).catch(() => undefined), ms);
    t.unref?.();
  }
};

/**
 * Tries each candidate until one starts. Never throws. A `waitForExit` launcher counts only when
 * it exits 0 within `exitTimeoutMs`: no answer is a failure, never a success nobody saw.
 */
export async function launchInTerminal(
  candidates: LaunchSpec[],
  spawn: TerminalSpawn = defaultSpawn,
  exitTimeoutMs = 10_000,
  io: ScriptIo = defaultScriptIo
): Promise<{ ok: boolean; launcher?: string; error?: string }> {
  const errors: string[] = [];
  for (const c of candidates) {
    if (c.script) {
      try {
        await io.write(c.script.path, c.script.content);
      } catch (err) {
        errors.push(`${c.name}: could not write ${c.script.path}: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      io.removeLater(c.script.path, SCRIPT_KEEP_MS);
    }
    const ok = await new Promise<boolean>((resolve) => {
      let child: SpawnedLike;
      try {
        child = spawn(c.command, c.args, {
          ...(c.cwd ? { cwd: c.cwd } : {}),
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
          ...(c.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {})
        });
      } catch (err) {
        errors.push(`${c.name}: ${err instanceof Error ? err.message : String(err)}`);
        resolve(false);
        return;
      }
      let settled = false;
      const done = (v: boolean, err?: string): void => {
        if (settled) return;
        settled = true;
        if (err) errors.push(`${c.name}: ${err}`);
        resolve(v);
      };
      child.once('error', (err) => done(false, err.message));
      if (c.waitForExit) {
        const timer = setTimeout(() => done(false, `no answer within ${Math.round(exitTimeoutMs / 1000)} s`), exitTimeoutMs);
        child.once('exit', (code) => {
          clearTimeout(timer);
          done(code === 0, code === 0 ? undefined : `exited with code ${code}`);
        });
      } else {
        child.once('spawn', () => {
          child.unref();
          done(true);
        });
      }
    });
    if (ok) return { ok: true, launcher: c.name };
  }
  return { ok: false, error: errors.length ? `No terminal could be opened (${errors.join('; ')})` : 'No terminal available' };
}

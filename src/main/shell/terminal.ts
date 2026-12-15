/**
 * "Continue in terminal": builds `cd <cwd> && claude --resume <sessionId>` and opens it in
 * a terminal window. Pure command building + an executor over an injectable `spawn`.
 *
 *   macOS   : Terminal.app via `osascript` (do script)
 *   Windows : Windows Terminal (`wt.exe -d <cwd> cmd /k ...`), else `cmd /c start`
 *   Linux   : $TERMINAL, x-terminal-emulator, gnome-terminal, konsole, xterm
 */
import { spawn as nodeSpawn } from 'node:child_process';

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

/** The command a user can paste into their shell to resume the session. */
export function buildResumeCommand(platform: NodeJS.Platform, cwd: string, sessionId: string): string {
  if (!isSafeSessionId(sessionId)) throw new Error(`invalid session id: ${sessionId}`);
  const cd = platform === 'win32' ? `cd /d ${quotePath(cwd, platform)}` : `cd ${quotePath(cwd, platform)}`;
  return `${cd} && claude --resume ${sessionId}`;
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
}

export function terminalLaunchCandidates(
  platform: NodeJS.Platform,
  cwd: string,
  sessionId: string,
  env: NodeJS.ProcessEnv = {}
): LaunchSpec[] {
  if (!isSafeSessionId(sessionId)) throw new Error(`invalid session id: ${sessionId}`);
  const resume = `claude --resume ${sessionId}`;
  if (platform === 'darwin') {
    const command = buildResumeCommand(platform, cwd, sessionId);
    return [
      {
        name: 'Terminal.app',
        command: 'osascript',
        args: ['-e', 'tell application "Terminal"', '-e', 'activate', '-e', `do script "${appleScriptString(command)}"`, '-e', 'end tell'],
        waitForExit: true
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

/** Tries each candidate until one starts. Never throws. */
export async function launchInTerminal(
  candidates: LaunchSpec[],
  spawn: TerminalSpawn = defaultSpawn,
  exitTimeoutMs = 5000
): Promise<{ ok: boolean; launcher?: string; error?: string }> {
  const errors: string[] = [];
  for (const c of candidates) {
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
        const timer = setTimeout(() => done(true), exitTimeoutMs);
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

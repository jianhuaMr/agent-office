import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import {
  appleScriptString,
  buildResumeCommand,
  isSafeSessionId,
  launchInTerminal,
  quotePath,
  shellSingleQuote,
  terminalLaunchCandidates,
  type LaunchSpec,
  type SpawnedLike,
  type TerminalSpawn
} from '../../../src/main/shell/terminal';

const SID = '8f0c1d2e-3b4a-4c5d-9e6f-7a8b9c0d1e2f';

describe('resume command quoting', () => {
  it('accepts only plain session ids', () => {
    expect(isSafeSessionId(SID)).toBe(true);
    expect(isSafeSessionId('abc_DEF-123')).toBe(true);
    for (const bad of ['', '-rf', 'a b', 'a;rm -rf /', 'a$(x)', '../x', 'a\nb', 'x'.repeat(129)]) {
      expect(isSafeSessionId(bad)).toBe(false);
    }
    expect(() => buildResumeCommand('linux', '/tmp', 'a;b')).toThrow(/invalid session id/);
    expect(() => terminalLaunchCandidates('linux', '/tmp', '$(id)')).toThrow(/invalid session id/);
  });

  it('posix: double quotes for ordinary paths (spaces, unicode, single quotes)', () => {
    expect(buildResumeCommand('linux', '/home/u/my project', SID)).toBe(`cd "/home/u/my project" && claude --resume ${SID}`);
    expect(buildResumeCommand('darwin', '/Users/u/代码/app', SID)).toBe(`cd "/Users/u/代码/app" && claude --resume ${SID}`);
    expect(quotePath("/home/u/it's", 'linux')).toBe(`"/home/u/it's"`);
  });

  it('posix: single quotes when the path contains shell-active characters', () => {
    expect(quotePath('/tmp/$HOME', 'linux')).toBe(`'/tmp/$HOME'`);
    expect(quotePath('/tmp/a`id`', 'darwin')).toBe("'/tmp/a`id`'");
    expect(quotePath('/tmp/a"b', 'linux')).toBe(`'/tmp/a"b'`);
    expect(quotePath('/tmp/a\\b', 'linux')).toBe(`'/tmp/a\\b'`);
    expect(quotePath('/tmp/wow!', 'linux')).toBe(`'/tmp/wow!'`);
    expect(quotePath("/tmp/it's $x", 'linux')).toBe(`'/tmp/it'\\''s $x'`);
    expect(shellSingleQuote("a'b")).toBe(`'a'\\''b'`);
  });

  it('windows: cd /d with double quotes', () => {
    expect(buildResumeCommand('win32', 'C:\\Users\\u\\My Project', SID)).toBe(
      `cd /d "C:\\Users\\u\\My Project" && claude --resume ${SID}`
    );
    expect(quotePath('C:\\a"b', 'win32')).toBe('"C:\\ab"');
  });

  it('appleScriptString escapes backslashes and quotes', () => {
    expect(appleScriptString('cd "/a\\b" && x')).toBe('cd \\"/a\\\\b\\" && x');
  });
});

describe('terminal launch candidates', () => {
  it('macOS uses Terminal.app via osascript and waits for it', () => {
    const [c, ...rest] = terminalLaunchCandidates('darwin', '/Users/u/my app', SID);
    expect(rest).toHaveLength(0);
    expect(c?.command).toBe('osascript');
    expect(c?.waitForExit).toBe(true);
    expect(c?.args).toContain(`do script "cd \\"/Users/u/my app\\" && claude --resume ${SID}"`);
  });

  it('Windows tries Windows Terminal, then cmd start (verbatim args)', () => {
    const [wt, cmd] = terminalLaunchCandidates('win32', 'C:\\work\\app', SID);
    expect(wt).toMatchObject({ command: 'wt.exe', args: ['-d', 'C:\\work\\app', 'cmd', '/k', `claude --resume ${SID}`], cwd: 'C:\\work\\app' });
    expect(cmd?.command).toBe('cmd.exe');
    expect(cmd?.windowsVerbatimArguments).toBe(true);
    expect(cmd?.args).toEqual(['/d', '/s', '/c', `"start "" /D "C:\\work\\app" cmd /k "claude --resume ${SID}""`]);
  });

  it("Windows Terminal: ';' (wt's sub-command separator) is escaped as '\\;'", () => {
    const [wt, cmd] = terminalLaunchCandidates('win32', 'C:\\a;b', SID);
    expect(wt?.args).toEqual(['-d', 'C:\\a\\;b', 'cmd', '/k', `claude --resume ${SID}`]);
    expect(wt?.cwd).toBe('C:\\a;b');
    expect(cmd?.args).toEqual(['/d', '/s', '/c', `"start "" /D "C:\\a;b" cmd /k "claude --resume ${SID}""`]);
  });

  it('Linux honours a sane $TERMINAL, then common emulators, keeping the shell open', () => {
    const list = terminalLaunchCandidates('linux', '/srv/app', SID, { TERMINAL: 'alacritty' });
    expect(list.map((c) => c.command)).toEqual(['alacritty', 'x-terminal-emulator', 'gnome-terminal', 'konsole', 'xterm']);
    const inner = `cd "/srv/app" && claude --resume ${SID}; exec "\${SHELL:-/bin/sh}"`;
    expect(list[0]?.args).toEqual(['-e', 'sh', '-c', inner]);
    expect(list[2]?.args).toEqual(['--working-directory=/srv/app', '--', 'sh', '-c', inner]);
    expect(list.every((c) => c.cwd === '/srv/app')).toBe(true);
    // a $TERMINAL with shell syntax is ignored
    expect(terminalLaunchCandidates('linux', '/srv', SID, { TERMINAL: 'xterm; rm -rf ~' })[0]?.command).toBe('x-terminal-emulator');
  });
});

class FakeProc extends EventEmitter implements SpawnedLike {
  unrefed = false;
  unref(): void {
    this.unrefed = true;
  }
}

function scriptedSpawn(behaviour: Record<string, 'spawn' | 'error' | 'throw' | { exit: number } | 'hang'>) {
  const calls: Array<{ command: string; args: string[]; options: Parameters<TerminalSpawn>[2] }> = [];
  const procs: FakeProc[] = [];
  const spawn: TerminalSpawn = (command, args, options) => {
    calls.push({ command, args, options });
    const b = behaviour[command] ?? 'error';
    if (b === 'throw') throw new Error('EACCES');
    const p = new FakeProc();
    procs.push(p);
    setImmediate(() => {
      if (b === 'spawn') p.emit('spawn');
      else if (b === 'error') p.emit('error', new Error(`spawn ${command} ENOENT`));
      else if (b !== 'hang') p.emit('exit', b.exit);
    });
    return p;
  };
  return { spawn, calls, procs };
}

const spec = (command: string, extra: Partial<LaunchSpec> = {}): LaunchSpec => ({ name: command, command, args: ['x'], ...extra });

describe('launchInTerminal', () => {
  it('returns the first launcher that spawns (detached, unref’d)', async () => {
    const s = scriptedSpawn({ a: 'error', b: 'throw', c: 'spawn', d: 'spawn' });
    const res = await launchInTerminal([spec('a'), spec('b'), spec('c', { cwd: '/w' }), spec('d')], s.spawn);
    expect(res).toEqual({ ok: true, launcher: 'c' });
    expect(s.calls.map((c) => c.command)).toEqual(['a', 'b', 'c']);
    expect(s.calls[2]?.options).toMatchObject({ cwd: '/w', detached: true, stdio: 'ignore' });
    expect(s.procs.at(-1)?.unrefed).toBe(true);
  });

  it('waitForExit launchers must exit 0; a hung launcher counts as success after the timeout', async () => {
    const failing = scriptedSpawn({ osascript: { exit: 1 }, next: 'spawn' });
    expect(await launchInTerminal([spec('osascript', { waitForExit: true }), spec('next')], failing.spawn)).toEqual({ ok: true, launcher: 'next' });
    const ok = scriptedSpawn({ osascript: { exit: 0 } });
    expect(await launchInTerminal([spec('osascript', { waitForExit: true })], ok.spawn)).toEqual({ ok: true, launcher: 'osascript' });
    const hung = scriptedSpawn({ osascript: 'hang' });
    expect(await launchInTerminal([spec('osascript', { waitForExit: true })], hung.spawn, 20)).toEqual({ ok: true, launcher: 'osascript' });
  });

  it('passes windowsVerbatimArguments through and reports every failure', async () => {
    const s = scriptedSpawn({});
    const res = await launchInTerminal([spec('wt.exe'), spec('cmd.exe', { windowsVerbatimArguments: true })], s.spawn);
    expect(s.calls[1]?.options.windowsVerbatimArguments).toBe(true);
    expect(s.calls[0]?.options.windowsVerbatimArguments).toBeUndefined();
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/wt\.exe: spawn wt\.exe ENOENT; cmd\.exe: spawn cmd\.exe ENOENT/);
    expect(await launchInTerminal([], s.spawn)).toEqual({ ok: false, error: 'No terminal available' });
  });
});

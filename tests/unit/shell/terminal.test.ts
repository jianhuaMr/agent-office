import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import {
  SCRIPT_KEEP_MS,
  appleScriptString,
  buildResumeCommand,
  buildResumeScript,
  resumeInvocation,
  type ScriptIo,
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
  it('macOS opens a private .command script in Terminal (no AppleScript, no Automation prompt) and waits for `open`', () => {
    const [c, ...rest] = terminalLaunchCandidates('darwin', '/Users/u/my app', SID, {}, { scriptDir: '/private/var/folders/x/T/agent-office-resume', claudePath: '/Users/u/.local/bin/claude' });
    expect(rest).toHaveLength(0);
    const file = `/private/var/folders/x/T/agent-office-resume/resume-${SID}.command`;
    expect(c).toMatchObject({ command: '/usr/bin/open', args: ['-a', 'Terminal', file], waitForExit: true });
    expect(c?.script?.path).toBe(file);
    expect(c?.script?.content).toBe(buildResumeScript('/Users/u/my app', SID, '/Users/u/.local/bin/claude'));
    expect(c?.args.join(' ')).not.toMatch(/osascript|tell application/);
    // without a located CLI: a bare `claude`, resolved by the user's own shell
    expect(terminalLaunchCandidates('darwin', '/w', SID, {}, { scriptDir: '/d', claudePath: undefined })[0]?.script?.content).toContain(`'claude --resume ${SID};`);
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

  it('waitForExit launchers must exit 0; a launcher that never answers is a failure, not a success', async () => {
    const failing = scriptedSpawn({ open: { exit: 1 }, next: 'spawn' });
    expect(await launchInTerminal([spec('open', { waitForExit: true }), spec('next')], failing.spawn)).toEqual({ ok: true, launcher: 'next' });
    const ok = scriptedSpawn({ open: { exit: 0 } });
    expect(await launchInTerminal([spec('open', { waitForExit: true })], ok.spawn)).toEqual({ ok: true, launcher: 'open' });
    const hung = scriptedSpawn({ open: 'hang' });
    const res = await launchInTerminal([spec('open', { waitForExit: true })], hung.spawn, 20);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/open: no answer/);
  });

  it('writes the script before running the launcher and deletes it afterwards; a write failure skips that launcher', async () => {
    const log: string[] = [];
    const io: ScriptIo = {
      write: async (p, content) => {
        log.push(`write ${p} ${content.length > 0}`);
      },
      removeLater: (p, ms) => log.push(`remove ${p} after ${ms}`)
    };
    const s = scriptedSpawn({ '/usr/bin/open': { exit: 0 } });
    const c = spec('/usr/bin/open', { waitForExit: true, script: { path: '/d/resume.command', content: '#!/bin/zsh\n' } });
    const spawnLogged: TerminalSpawn = (command, args, options) => {
      log.push(`spawn ${command}`);
      return s.spawn(command, args, options);
    };
    expect(await launchInTerminal([c], spawnLogged, 1000, io)).toEqual({ ok: true, launcher: '/usr/bin/open' });
    expect(log).toEqual(['write /d/resume.command true', `remove /d/resume.command after ${SCRIPT_KEEP_MS}`, 'spawn /usr/bin/open']);
    const broken: ScriptIo = {
      write: async () => {
        throw new Error('EACCES');
      },
      removeLater: () => {}
    };
    const res = await launchInTerminal([c], s.spawn, 1000, broken);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/could not write \/d\/resume\.command: EACCES/);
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

/** Reads one POSIX shell word made of '…' runs and \' (what shellSingleQuote produces). */
function unquoteWord(word: string): string {
  let out = '';
  let i = 0;
  while (i < word.length) {
    if (word[i] === "'") {
      const end = word.indexOf("'", i + 1);
      if (end < 0) throw new Error(`unterminated quote in ${word}`);
      out += word.slice(i + 1, end);
      i = end + 1;
    } else if (word[i] === '\\') {
      out += word[i + 1];
      i += 2;
    } else throw new Error(`unquoted character ${word[i]} in ${word}`);
  }
  return out;
}

describe('macOS resume script', () => {
  const tricky = [
    '/Users/u/my project',
    "/Users/u/it's here",
    '/Users/u/a "quoted" $HOME `id` \\ !x; rm -rf ~',
    '/Users/u/文稿/报表 2026',
    '/Users/u/Café/naïve' // NFD / NFC both pass through as bytes
  ];

  it('quotes the folder and the located CLI so any path survives (spaces, quotes, $, backticks, non-ASCII)', () => {
    for (const cwd of tricky) {
      for (const cli of [undefined, '/Users/u/Library/Application Support/x/claude', "/Users/u/o'neil/bin/claude"]) {
        const script = buildResumeScript(cwd, SID, cli);
        const lines = script.split('\n');
        expect(lines[0]).toBe('#!/bin/zsh');
        const cd = lines.find((l) => l.startsWith('cd -- '))!;
        expect(cd.endsWith(' || exit 1')).toBe(true);
        expect(unquoteWord(cd.slice('cd -- '.length, -' || exit 1'.length))).toBe(cwd);
        // every exec line hands the same command to the shell, as one quoted word
        const execs = lines.filter((l) => l.includes(' exec '));
        expect(execs).toHaveLength(3);
        for (const l of execs) {
          const word = l.slice(l.indexOf(" '"), l.lastIndexOf(' ;;')).trim();
          const inner = unquoteWord(word);
          expect(inner).toBe(`${resumeInvocation(SID, cli)}; exec "$SHELL" -l`);
          if (cli) expect(unquoteWord(inner.slice(0, inner.indexOf(' --resume')))).toBe(cli);
        }
      }
    }
  });

  it('runs the resume through the user’s interactive login shell (reads ~/.zshrc too), fish with separate flags, else zsh', () => {
    const script = buildResumeScript('/w', SID);
    expect(script).toContain('export SHELL="${SHELL:-/bin/zsh}"');
    expect(script).toMatch(/zsh\|bash\|sh\|ksh\|dash\) exec "\$SHELL" -ilc '/);
    expect(script).toMatch(/fish\) exec "\$SHELL" -i -l -c '/);
    expect(script).toMatch(/\*\) exec \/bin\/zsh -ilc '/);
    expect(script).not.toMatch(/^#!\/bin\/zsh -l/); // login-only would skip ~/.zshrc
    // the inner command uses no syntax fish rejects
    expect(resumeInvocation(SID)).toBe(`claude --resume ${SID}`);
    expect(script).not.toMatch(/\$\{SHELL:-[^}]*\}" -l'/);
  });

  it('rejects unsafe session ids', () => {
    expect(() => buildResumeScript('/w', 'a; rm -rf ~')).toThrow(/invalid session id/);
    expect(() => terminalLaunchCandidates('darwin', '/w', '../x', {}, { scriptDir: '/d' })).toThrow(/invalid session id/);
  });
});

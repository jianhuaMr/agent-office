/**
 * Real POSIX shell test of the `command` hook transport: the exact command the installer
 * writes is run with `/bin/sh -c`, the hook JSON on stdin (as Claude Code does).
 * - server up   → the HookServer receives the event
 * - server down → exit code 0, stdout and stderr empty (silent when the office is closed)
 * - (v0.3.0) the same against a closed port in every POSIX shell found here (sh, dash, bash in
 *   POSIX mode — the macOS /bin/sh —, bash, zsh): silent, exit 0, refused at once; and with no
 *   curl on the PATH at all
 * - (v0.3.0) against a port whose SYNs are never answered (a listener that never accepts, its
 *   queue full): the command gives up at the 1 s connect timeout, a full second before the 0.2.x
 *   command (which only had `-m 2`). A closed port cannot show this: it refuses at once with or
 *   without the flag.
 * A bogus http_proxy is set: the command must never go through a proxy.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { NormalizedEvent } from '@shared/events';
import { buildHookCommand } from '../../../src/main/linkage/hooks/installer';
import { HookServer } from '../../../src/main/linkage/hooks/server';

const TOKEN = 'Zx9_token-1234567890abcd';
const SESSION = '4a1c2a7e-8b4d-4e1a-9c55-0a6b7d8e9f02';
const canRun = process.platform !== 'win32' && existsSync('/bin/sh') && ['/usr/bin/curl', '/bin/curl', '/usr/local/bin/curl'].some(existsSync);

function runSh(
  command: string,
  stdin: string,
  shell: readonly string[] = ['/bin/sh'],
  extraEnv: NodeJS.ProcessEnv = {}
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env, http_proxy: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9', ALL_PROXY: 'http://127.0.0.1:9', ...extraEnv };
  delete env.no_proxy;
  delete env.NO_PROXY;
  delete env.ENV; // no shell startup file (sh / dash read $ENV when interactive only, but be sure)
  delete env.BASH_ENV;
  return new Promise((resolve, reject) => {
    const [bin, ...args] = shell;
    const child = spawn(bin as string, [...args, '-c', command], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => (stdout += c.toString()));
    child.stderr.on('data', (c: Buffer) => (stderr += c.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    // the shell may exit before reading stdin (no curl on the PATH): EPIPE is not a failure here
    child.stdin.on('error', () => {});
    child.stdin.end(stdin);
  });
}

let server: HookServer | undefined;
afterEach(async () => {
  await server?.stop();
  server = undefined;
});

describe.skipIf(!canRun)('command hook transport through /bin/sh', () => {
  it('delivers the hook JSON when the office is running, and is silent (exit 0) when it is not', async () => {
    const events: NormalizedEvent[] = [];
    server = new HookServer({ sink: { emit: (e) => events.push(e), emitMany: (es) => events.push(...es) }, token: () => TOKEN, log: () => {} });
    const port = await server.start(0);
    const command = buildHookCommand(port, TOKEN);
    const hook = {
      session_id: SESSION,
      transcript_path: `/tmp/${SESSION}.jsonl`,
      cwd: '/tmp/project with spaces',
      hook_event_name: 'UserPromptSubmit',
      prompt: `it's "quoted" $HOME \`uname\` ; exit 3`
    };

    const up = await runSh(command, JSON.stringify(hook));
    expect(up).toEqual({ code: 0, stdout: '', stderr: '' });
    const deadline = Date.now() + 3000;
    while (!events.some((e) => e.type === 'user.prompt') && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    const prompt = events.find((e) => e.type === 'user.prompt');
    expect(prompt).toMatchObject({ type: 'user.prompt', text: hook.prompt });
    expect(server.requestCount).toBe(1);

    await server.stop();
    server = undefined;
    const started = Date.now();
    const down = await runSh(command, JSON.stringify(hook));
    expect(down).toEqual({ code: 0, stdout: '', stderr: '' });
    expect(Date.now() - started).toBeLessThan(2500); // refused at once (curl -m 2 at worst)
  });
});

/** A port nothing listens on: bound, read, released. */
async function closedPort(): Promise<number> {
  const probe = new HookServer({ sink: { emit: () => {}, emitMany: () => {} }, token: () => TOKEN, log: () => {} });
  const port = await probe.start(0);
  await probe.stop();
  return port;
}

/**
 * A port whose SYNs go unanswered, on loopback, without privileges: a listener in a child process
 * whose event loop is blocked (it never accepts) and whose accept queue (backlog 1) we fill.
 * Linux and macOS both drop a SYN while the accept queue is full.
 */
async function unansweredPort(): Promise<{ port: number; close: () => void }> {
  const src =
    "const s=require('node:net').createServer().listen({port:0,host:'127.0.0.1',backlog:1},()=>{" +
    "process.stdout.write(s.address().port+'\\n',()=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,60000))})";
  const child = spawn(process.execPath, ['-e', src], { stdio: ['ignore', 'pipe', 'ignore'] });
  const sockets: Socket[] = [];
  const close = (): void => {
    for (const s of sockets) s.destroy();
    child.kill('SIGKILL');
  };
  try {
    const port = await new Promise<number>((resolve, reject) => {
      child.once('error', reject);
      child.stdout.once('data', (d: Buffer) => resolve(Number(String(d).trim())));
    });
    // connect until one is not answered: the queue is full from then on (nothing ever accepts)
    for (let i = 0; i < 64; i++) {
      const answered = await new Promise<boolean>((resolve) => {
        const s = connect(port, '127.0.0.1');
        sockets.push(s);
        s.on('error', () => {});
        const timer = setTimeout(() => resolve(false), 300);
        s.once('connect', () => {
          clearTimeout(timer);
          resolve(true);
        });
      });
      if (!answered) return { port, close };
    }
    throw new Error('the accept queue never filled');
  } catch (err) {
    close();
    throw err;
  }
}

/** POSIX shells to run the command with: the ones present here (macOS has no dash; Linux may lack zsh). */
const SHELLS: string[][] = [
  ['/bin/sh'],
  ['/bin/dash'],
  ['/usr/bin/dash'],
  ['/bin/bash', '--posix'], // what the macOS /bin/sh is
  ['/bin/bash'],
  ['/bin/zsh'],
  ['/usr/bin/zsh']
].filter(([bin]) => existsSync(bin as string));

describe.skipIf(!canRun)('silent when nothing listens (office closed or uninstalled)', () => {
  const hook = JSON.stringify({ session_id: SESSION, hook_event_name: 'Stop', cwd: '/tmp' });

  it.each(SHELLS.map((s) => [s.join(' '), s] as const))('%s: no output, exit 0, refused at once', async (_name, shell) => {
    const command = buildHookCommand(await closedPort(), TOKEN);
    const started = Date.now();
    const res = await runSh(command, hook, shell);
    expect(res).toEqual({ code: 0, stdout: '', stderr: '' });
    // a refusal is immediate with or without --connect-timeout (the unanswered case is below);
    // the bound only leaves room for starting a shell and curl on a busy machine
    expect(Date.now() - started).toBeLessThan(2500);
  });

  it('a connect nobody answers: gives up at the 1 s connect timeout, not at -m 2 like 0.2.x; silent, exit 0', async () => {
    const { port, close } = await unansweredPort();
    try {
      const time = async (command: string): Promise<number> => {
        const started = Date.now();
        expect(await runSh(command, hook)).toEqual({ code: 0, stdout: '', stderr: '' });
        return Date.now() - started;
      };
      const now = await time(buildHookCommand(port, TOKEN));
      const v02 = await time(buildHookCommand(port, TOKEN, 1));
      expect(v02).toBeGreaterThanOrEqual(1900); // the setup works: 0.2.x waits out -m 2
      expect(now).toBeGreaterThanOrEqual(900); // it really waited for the connect
      expect(v02 - now).toBeGreaterThan(600); // and gave up about a second earlier
    } finally {
      close();
    }
  });

  it('no curl on the PATH: still silent, exit 0', async () => {
    const res = await runSh(buildHookCommand(await closedPort(), TOKEN), hook, ['/bin/sh'], { PATH: '/nonexistent-dir' });
    expect(res).toEqual({ code: 0, stdout: '', stderr: '' });
  });

  it('the command is plain POSIX sh: single quotes, two redirections, || true; a 1 s connect timeout', () => {
    const command = buildHookCommand(47821, TOKEN);
    expect(command).toContain("--connect-timeout 1 -m 2 ");
    expect(command).not.toMatch(/\$\(|`|\[\[|&>|\bfunction\b|\$'|<\(|\bsource\b/);
    expect(command.endsWith("' >/dev/null 2>&1 || true")).toBe(true);
  });
});

/**
 * Real POSIX shell test of the `command` hook transport: the exact command the installer
 * writes is run with `/bin/sh -c`, the hook JSON on stdin (as Claude Code does).
 * - server up   → the HookServer receives the event
 * - server down → exit code 0, stdout and stderr empty (silent when the office is closed)
 * A bogus http_proxy is set: the command must never go through a proxy.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { NormalizedEvent } from '@shared/events';
import { buildHookCommand } from '../../../src/main/linkage/hooks/installer';
import { HookServer } from '../../../src/main/linkage/hooks/server';

const TOKEN = 'Zx9_token-1234567890abcd';
const SESSION = '4a1c2a7e-8b4d-4e1a-9c55-0a6b7d8e9f02';
const canRun = process.platform !== 'win32' && existsSync('/bin/sh') && ['/usr/bin/curl', '/bin/curl', '/usr/local/bin/curl'].some(existsSync);

function runSh(command: string, stdin: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env, http_proxy: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9', ALL_PROXY: 'http://127.0.0.1:9' };
  delete env.no_proxy;
  delete env.NO_PROXY;
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', ['-c', command], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => (stdout += c.toString()));
    child.stderr.on('data', (c: Buffer) => (stderr += c.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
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

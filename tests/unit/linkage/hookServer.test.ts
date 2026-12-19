import { request } from 'node:http';
import { createServer, type Server } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { NormalizedEvent } from '@shared/events';
import { HookServer, tokenMatches } from '../../../src/main/linkage/hooks/server';
import { mapHookInput, notificationReason } from '../../../src/main/linkage/hooks/mapping';

const TOKEN = 'Zx9_token-1234567890abcd';
const SESSION = '3f1c2a7e-8b4d-4e1a-9c55-0a6b7d8e9f01';
const BASE = {
  session_id: SESSION,
  transcript_path: `/home/me/.claude/projects/-home-me-proj/${SESSION}.jsonl`,
  cwd: '/home/me/proj',
  permission_mode: 'default'
};

interface Res {
  status: number;
  body: string;
  headers: Record<string, string | string[] | undefined>;
}

function send(port: number, opts: { method?: string; path?: string; body?: string | Buffer; headers?: Record<string, string> }): Promise<Res> {
  return new Promise((resolve, reject) => {
    const body = opts.body ?? '';
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method: opts.method ?? 'POST',
        path: opts.path ?? `/hooks/${TOKEN}`,
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...opts.headers },
        agent: false
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8'), headers: res.headers }));
      }
    );
    req.on('error', reject);
    req.end(body);
  });
}

/**
 * The status the server answers to a request head that announces a body of `length` bytes. The
 * body is not written: a refusal is answered from the head alone and the connection is then
 * closed, so a client still writing a large body can see a reset before it has read the answer
 * (which of the two happens first depends on the system's timing).
 */
function statusForDeclaredBody(port: number, path: string, length: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, method: 'POST', path, headers: { 'content-type': 'application/json', 'content-length': length }, agent: false },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
        req.destroy();
      }
    );
    req.on('error', reject);
    req.flushHeaders();
  });
}

let events: NormalizedEvent[];
let server: HookServer;
let hooksSeen: string[];

beforeEach(() => {
  events = [];
  hooksSeen = [];
  server = new HookServer({
    sink: { emit: (e) => events.push(e), emitMany: (es) => events.push(...es) },
    token: () => TOKEN,
    now: () => 1_700_000_000_000,
    log: () => {},
    onHook: (name) => hooksSeen.push(name)
  });
});

afterEach(async () => {
  await server.stop();
});

const waitFor = async (pred: () => boolean, ms = 2000): Promise<void> => {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 5));
  }
};

describe('HookServer (real HTTP on an ephemeral port)', () => {
  it('accepts a valid hook POST, answers 200 {} and emits events', async () => {
    const port = await server.start(0);
    expect(server.running).toBe(true);
    const payload = {
      ...BASE,
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'npm test', description: 'Run tests' },
      tool_use_id: 'toolu_01ABC'
    };
    const res = await send(port, { body: JSON.stringify(payload) });
    expect(res.status).toBe(200);
    expect(res.body).toBe('{}');
    await waitFor(() => events.length > 0);
    expect(events).toEqual([
      {
        ref: { sessionId: SESSION },
        at: 1_700_000_000_000,
        source: 'hook',
        type: 'tool.start',
        toolUseId: 'toolu_01ABC',
        name: 'Bash',
        input: { command: 'npm test', description: 'Run tests' }
      }
    ]);
    expect(server.lastEventAt).toBe(1_700_000_000_000);
    expect(hooksSeen).toEqual(['PreToolUse']);
  });

  it('accepts a missing content-type (lenient) but not other types', async () => {
    const port = await server.start(0);
    const body = JSON.stringify({ ...BASE, hook_event_name: 'Stop', stop_hook_active: false });
    expect((await send(port, { body, headers: { 'content-type': 'application/json; charset=utf-8' } })).status).toBe(200);
    expect((await send(port, { body, headers: { 'content-type': 'text/plain' } })).status).toBe(415);
  });

  it('404s wrong tokens and other paths, without revealing the method check', async () => {
    const port = await server.start(0);
    const body = JSON.stringify({ ...BASE, hook_event_name: 'Stop' });
    expect((await send(port, { path: '/hooks/wrong-token', body })).status).toBe(404);
    expect((await send(port, { path: `/hooks/${TOKEN}x`, body })).status).toBe(404);
    expect((await send(port, { path: '/', body })).status).toBe(404);
    expect((await send(port, { path: `/other/${TOKEN}`, body })).status).toBe(404);
    expect((await send(port, { method: 'GET', path: '/hooks/nope' })).status).toBe(404);
    expect(events).toEqual([]);
  });

  it('405s non-POST methods on the right path', async () => {
    const port = await server.start(0);
    const res = await send(port, { method: 'GET' });
    expect(res.status).toBe(405);
    expect(res.headers.allow).toBe('POST');
    expect((await send(port, { method: 'PUT', body: '{}' })).status).toBe(405);
  });

  it('drops authenticated bodies over 1 MB but still answers 200 {} (no hook error in Claude Code)', async () => {
    const logs: string[] = [];
    server = new HookServer({ sink: { emit: (e) => events.push(e), emitMany: (es) => events.push(...es) }, token: () => TOKEN, log: (l) => logs.push(l) });
    const port = await server.start(0);
    const big = JSON.stringify({ ...BASE, hook_event_name: 'UserPromptSubmit', prompt: 'x'.repeat(1024 * 1024 + 10) });
    const res = await send(port, { body: big });
    expect(res.status).toBe(200);
    expect(res.body).toBe('{}');
    await new Promise((r) => setTimeout(r, 20));
    expect(events).toEqual([]);
    expect(logs.filter((l) => l.includes('oversized'))).toHaveLength(1);
    // a wrong token still gets 404 whatever the size
    expect(await statusForDeclaredBody(port, '/hooks/wrong', Buffer.byteLength(big))).toBe(404);
  });

  it('cuts the connection for bodies over the 8 MB hard limit', async () => {
    const port = await server.start(0);
    const res = await send(port, { body: '{}', headers: { 'content-length': String(9 * 1024 * 1024) } }).catch((e: Error) => e);
    if (res instanceof Error) expect(res.message).toMatch(/socket|ECONNRESET|hang up/i);
    else expect(res.status).toBe(413);
    expect(events).toEqual([]);
  });

  it('400s malformed JSON', async () => {
    const port = await server.start(0);
    expect((await send(port, { body: '{"session_id": ' })).status).toBe(400);
    expect(events).toEqual([]);
  });

  it('403s browser requests carrying an Origin header', async () => {
    const port = await server.start(0);
    const res = await send(port, { body: JSON.stringify({ ...BASE, hook_event_name: 'Stop' }), headers: { origin: 'https://evil.example' } });
    expect(res.status).toBe(403);
  });

  it('answers 200 for unrecognizable payloads but emits nothing', async () => {
    const port = await server.start(0);
    expect((await send(port, { body: '{"hello": "world"}' })).status).toBe(200);
    expect((await send(port, { body: '[1,2,3]' })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 20));
    expect(events).toEqual([]);
    expect(server.lastEventAt).toBeUndefined();
  });

  it('reports accepted requests (with the body) and refused ones (with the reason) to stats', async () => {
    const accepted: { name: unknown; at: number }[] = [];
    const rejected: string[] = [];
    server = new HookServer({
      sink: { emit: (e) => events.push(e), emitMany: (es) => events.push(...es) },
      token: () => TOKEN,
      now: () => 1_700_000_000_000,
      log: () => {},
      stats: {
        accepted: (body, at) => accepted.push({ name: (body as { hook_event_name?: unknown }).hook_event_name, at }),
        rejected: (reason) => rejected.push(reason)
      }
    });
    const port = await server.start(0);
    const ok = JSON.stringify({ ...BASE, hook_event_name: 'Stop', stop_hook_active: false });
    expect((await send(port, { body: ok })).status).toBe(200);
    expect((await send(port, { path: '/hooks/wrong-token', body: ok })).status).toBe(404);
    expect((await send(port, { path: '/elsewhere', body: ok })).status).toBe(404);
    expect((await send(port, { method: 'GET' })).status).toBe(405);
    expect((await send(port, { body: ok, headers: { origin: 'https://evil.example' } })).status).toBe(403);
    expect((await send(port, { body: ok, headers: { 'content-type': 'text/plain' } })).status).toBe(415);
    expect((await send(port, { body: '{"session_id": ' })).status).toBe(400);
    expect((await send(port, { body: '{"hello": "world"}' })).status).toBe(200);
    await waitFor(() => accepted.length === 1 && rejected.length === 7);
    expect(accepted).toEqual([{ name: 'Stop', at: 1_700_000_000_000 }]);
    expect(rejected).toEqual(['bad-token', 'not-found', 'method', 'origin', 'content-type', 'bad-json', 'unrecognized']);
  });

  it('keeps answering when the stats sink throws', async () => {
    server = new HookServer({
      sink: { emit: (e) => events.push(e), emitMany: (es) => events.push(...es) },
      token: () => TOKEN,
      log: () => {},
      stats: {
        accepted: () => {
          throw new Error('boom');
        },
        rejected: () => {
          throw new Error('boom');
        }
      }
    });
    const port = await server.start(0);
    expect((await send(port, { body: JSON.stringify({ ...BASE, hook_event_name: 'Stop' }) })).status).toBe(200);
    expect((await send(port, { path: '/hooks/nope', body: '{}' })).status).toBe(404);
    await waitFor(() => events.length > 0);
  });

  it('falls back to the next port when the preferred one is busy', async () => {
    const blocker: Server = createServer();
    await new Promise<void>((r) => blocker.listen({ host: '127.0.0.1', port: 0 }, () => r()));
    const busy = (blocker.address() as { port: number }).port;
    try {
      const port = await server.start(busy, 10);
      expect(port).toBeGreaterThan(busy);
      expect(port).toBeLessThanOrEqual(busy + 10);
      expect(server.port).toBe(port);
    } finally {
      await new Promise((r) => blocker.close(r));
    }
  });

  it('retries a busy preferred port for a moment before moving on (an old instance shutting down)', async () => {
    const blocker: Server = createServer();
    await new Promise<void>((r) => blocker.listen({ host: '127.0.0.1', port: 0 }, () => r()));
    const busy = (blocker.address() as { port: number }).port;
    setTimeout(() => blocker.close(), 150); // freed while we retry
    const t = Date.now();
    const port = await server.start(busy, 10, { busyRetries: 5, busyRetryDelayMs: 100 });
    expect(port).toBe(busy);
    expect(Date.now() - t).toBeLessThan(2000);
  });

  it('moves on after the retries when the preferred port stays busy', async () => {
    const blocker: Server = createServer();
    await new Promise<void>((r) => blocker.listen({ host: '127.0.0.1', port: 0 }, () => r()));
    const busy = (blocker.address() as { port: number }).port;
    try {
      const t = Date.now();
      const port = await server.start(busy, 10, { busyRetries: 2, busyRetryDelayMs: 50 });
      expect(port).toBeGreaterThan(busy);
      expect(Date.now() - t).toBeGreaterThanOrEqual(90);
    } finally {
      await new Promise((r) => blocker.close(r));
    }
  });

  it('fails when no port in the range is free', async () => {
    const blocker: Server = createServer();
    await new Promise<void>((r) => blocker.listen({ host: '127.0.0.1', port: 0 }, () => r()));
    const busy = (blocker.address() as { port: number }).port;
    try {
      await expect(server.start(busy, 0)).rejects.toThrow(/No free port/);
      expect(server.running).toBe(false);
    } finally {
      await new Promise((r) => blocker.close(r));
    }
  });

  it('stops cleanly and can restart', async () => {
    const port = await server.start(0);
    await server.stop();
    expect(server.running).toBe(false);
    await expect(send(port, { body: '{}' })).rejects.toThrow();
    const port2 = await server.start(0);
    expect((await send(port2, { body: JSON.stringify({ ...BASE, hook_event_name: 'Stop' }) })).status).toBe(200);
  });
});

describe('tokenMatches', () => {
  it('compares exactly and rejects empty tokens', () => {
    expect(tokenMatches(TOKEN, TOKEN)).toBe(true);
    expect(tokenMatches(TOKEN.slice(1), TOKEN)).toBe(false);
    expect(tokenMatches('', '')).toBe(false);
    expect(tokenMatches('a', '')).toBe(false);
  });
});

describe('mapHookInput (shapes from the SDK *HookInput types)', () => {
  const at = 42;
  const map = (input: Record<string, unknown>): NormalizedEvent[] => mapHookInput({ ...BASE, ...input }, at);
  const base = { ref: { sessionId: SESSION }, at, source: 'hook' };

  it('SessionStart → session.meta', () => {
    expect(map({ hook_event_name: 'SessionStart', source: 'startup', model: 'claude-opus-5', session_title: 'Fix login' })).toEqual([
      { ...base, type: 'session.meta', sessionStart: true, cwd: '/home/me/proj', permissionMode: 'default', model: 'claude-opus-5', title: 'Fix login' }
    ]);
  });

  it('UserPromptSubmit → session.meta + user.prompt', () => {
    expect(map({ hook_event_name: 'UserPromptSubmit', prompt: 'add a dark mode', permission_mode: 'acceptEdits' })).toEqual([
      { ...base, type: 'session.meta', cwd: '/home/me/proj', permissionMode: 'acceptEdits' },
      { ...base, type: 'user.prompt', text: 'add a dark mode' }
    ]);
  });

  it('(v0.3.0) UserPromptSubmit: only a prompt the person typed is a prompt (docs/STATE-TABLE.md §4)', () => {
    const prompts = (extra: Record<string, unknown>): string[] =>
      map({ hook_event_name: 'UserPromptSubmit', prompt: 'placeholder task', ...extra }).map((e) => e.type);
    // typed in a terminal, or in an SDK host such as the desktop app's Code page
    expect(prompts({ source: 'user' })).toEqual(['session.meta', 'user.prompt']);
    expect(prompts({ source: 'sdk' })).toEqual(['session.meta', 'user.prompt']);
    // wake-ups, system messages, slash commands: the session is alive, nobody asked
    for (const source of ['system', 'loop_wakeup', 'schedule_wakeup', 'poll_event']) {
      expect(prompts({ source }), source).toEqual(['session.meta', 'heartbeat']);
      expect(map({ hook_event_name: 'UserPromptSubmit', prompt: 'placeholder task', source }).at(-1), source).toEqual({ ...base, type: 'heartbeat', signal: 'alive' });
    }
    // a source we do not recognise: a signal we cannot read, not evidence of work
    expect(map({ hook_event_name: 'UserPromptSubmit', prompt: 'placeholder task', source: 'brand_new_source' })).toEqual([{ ...base, type: 'heartbeat', signal: 'unknown' }]);
    expect(map({ hook_event_name: 'UserPromptSubmit', prompt: '/loop 5m check the build' }).at(-1)).toEqual({ ...base, type: 'heartbeat', signal: 'alive' });
    expect(map({ hook_event_name: 'UserPromptSubmit', prompt: '<task-notification>placeholder</task-notification>' }).at(-1)?.type).toBe('heartbeat');
    // a path is not a command
    expect(map({ hook_event_name: 'UserPromptSubmit', prompt: '/tmp/out.log is empty, why?' }).at(-1)?.type).toBe('user.prompt');
  });

  it('(v0.3.0) PostToolUseFailure with a refusal text → tool.end { denied }', () => {
    expect(
      map({ hook_event_name: 'PostToolUseFailure', tool_name: 'Edit', tool_input: {}, tool_use_id: 'toolu_4', error: 'Permission to use Edit has been denied.' })
    ).toEqual([{ ...base, type: 'tool.end', toolUseId: 'toolu_4', isError: true, denied: true, preview: 'Permission to use Edit has been denied.' }]);
  });

  it('PreToolUse TodoWrite → tool.start + todos', () => {
    const todos = [
      { content: 'Write tests', status: 'in_progress', activeForm: 'Writing tests' },
      { content: 'Ship', status: 'pending' },
      { content: 42, status: 'pending' }
    ];
    expect(map({ hook_event_name: 'PreToolUse', tool_name: 'TodoWrite', tool_input: { todos }, tool_use_id: 'toolu_2' })).toEqual([
      { ...base, type: 'tool.start', toolUseId: 'toolu_2', name: 'TodoWrite', input: { todos } },
      {
        ...base,
        type: 'todos',
        todos: [
          { content: 'Write tests', status: 'in_progress', activeForm: 'Writing tests' },
          { content: 'Ship', status: 'pending' }
        ]
      }
    ]);
  });

  it('PostToolUse → tool.end with a preview', () => {
    const out = map({
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'npm test' },
      tool_response: { stdout: 'all 12 tests passed\n', stderr: '', interrupted: false },
      tool_use_id: 'toolu_1',
      duration_ms: 1200
    });
    expect(out).toEqual([{ ...base, type: 'tool.end', toolUseId: 'toolu_1', isError: false, preview: 'all 12 tests passed' }]);
  });

  it('PostToolUseFailure → tool.end { isError }', () => {
    expect(
      map({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: {}, tool_use_id: 'toolu_3', error: 'Exit code 1', is_interrupt: false })
    ).toEqual([{ ...base, type: 'tool.end', toolUseId: 'toolu_3', isError: true, preview: 'Exit code 1' }]);
  });

  it('PostToolUseFailure with is_interrupt → tool.end { interrupted } (the person stopped it: not an error)', () => {
    expect(
      map({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: {}, tool_use_id: 'toolu_4', error: 'Placeholder stop text', is_interrupt: true })
    ).toEqual([{ ...base, type: 'tool.end', toolUseId: 'toolu_4', isError: true, preview: 'Placeholder stop text', interrupted: true }]);
  });

  it('Notification → waiting with a reason', () => {
    expect(
      map({ hook_event_name: 'Notification', message: 'Claude needs your permission to use Bash', notification_type: 'permission_prompt' })
    ).toEqual([{ ...base, type: 'waiting', reason: 'permission', certain: true, message: 'Claude needs your permission to use Bash' }]);
    expect(map({ hook_event_name: 'Notification', message: 'Claude is waiting for your input', notification_type: 'idle_prompt' })[0]).toMatchObject({
      type: 'waiting',
      reason: 'input'
    });
    expect(map({ hook_event_name: 'Notification', message: 'Server wants info', notification_type: 'elicitation_dialog' })[0]).toMatchObject({
      reason: 'question'
    });
    // (v0.3.0) a kind we do not know is a guess, never a certain wait (STATE-TABLE row notify.other)
    expect(map({ hook_event_name: 'Notification', message: 'Something', notification_type: 'brand_new_type' })[0]).toMatchObject({
      reason: 'unknown',
      certain: false
    });
    expect(map({ hook_event_name: 'Notification', message: 'Signed in', notification_type: 'auth_success' })).toEqual([
      { ...base, type: 'heartbeat', signal: 'alive' }
    ]);
  });

  it('notificationReason falls back to the message text', () => {
    expect(notificationReason(undefined, 'Claude needs your permission to use Write')).toBe('permission');
    expect(notificationReason('', 'Claude is waiting for your input')).toBe('input');
    expect(notificationReason(undefined, undefined)).toBe('unknown');
  });

  it('Stop / StopFailure → turn.end', () => {
    expect(map({ hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'Done.' })).toEqual([
      { ...base, type: 'turn.end', reason: 'stop_hook' }
    ]);
    expect(map({ hook_event_name: 'StopFailure', error: 'rate_limit', error_details: '429 Too Many Requests' })).toEqual([
      { ...base, type: 'turn.end', reason: 'error', error: '429 Too Many Requests' }
    ]);
  });

  it('PermissionRequest → a guessed permission wait (no dialog is certain yet); PermissionDenied → a refused (not failed) tool', () => {
    // another PermissionRequest hook or a rule may allow the call without any dialog; the
    // message names the tool, and the tool (name, input summary) pairs it with its call
    expect(map({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'npm test' } })).toEqual([
      { ...base, type: 'waiting', reason: 'permission', certain: false, message: 'Bash: npm test', tool: { name: 'Bash', summary: 'npm test' } }
    ]);
    // a tool whose summary is its name is named alone in the message; no tool name, nothing to name
    expect(map({ hook_event_name: 'PermissionRequest', tool_name: 'ExitPlanMode', tool_input: {} })).toEqual([
      { ...base, type: 'waiting', reason: 'permission', certain: false, message: 'ExitPlanMode', tool: { name: 'ExitPlanMode', summary: 'ExitPlanMode' } }
    ]);
    expect(map({ hook_event_name: 'PermissionRequest' })).toEqual([{ ...base, type: 'waiting', reason: 'permission', certain: false }]);
    expect(map({ hook_event_name: 'PermissionDenied', tool_name: 'Bash', tool_input: {}, tool_use_id: 'toolu_9', reason: 'denied' })).toEqual([
      { ...base, type: 'tool.end', toolUseId: 'toolu_9', isError: true, denied: true }
    ]);
    expect(map({ hook_event_name: 'PermissionDenied', tool_name: 'Bash' })).toEqual([{ ...base, type: 'heartbeat', signal: 'unknown' }]);
  });

  it('SubagentStart / SubagentStop → events for the subagent ref', () => {
    const sub = { ...base, ref: { sessionId: SESSION, subagentId: 'a1b2c3d4e5f6' } };
    expect(map({ hook_event_name: 'SubagentStart', agent_id: 'a1b2c3d4e5f6', agent_type: 'Explore' })).toEqual([
      { ...sub, type: 'subagent.meta', subagentType: 'Explore' }
    ]);
    expect(
      map({
        hook_event_name: 'SubagentStop',
        stop_hook_active: false,
        agent_id: 'a1b2c3d4e5f6',
        agent_transcript_path: '/x/agent-a1b2c3d4e5f6.jsonl',
        agent_type: 'Explore'
      })
    ).toEqual([{ ...sub, type: 'turn.end', reason: 'stop_hook' }]);
  });

  it('tool hooks fired inside a subagent are attributed to it', () => {
    const out = map({ hook_event_name: 'PreToolUse', tool_name: 'Grep', tool_input: { pattern: 'TODO' }, tool_use_id: 'toolu_9', agent_id: 'sub1', agent_type: 'Explore' });
    expect(out[0]?.ref).toEqual({ sessionId: SESSION, subagentId: 'sub1' });
  });

  it('SessionEnd → session.end; PreCompact and unknown → heartbeat', () => {
    expect(map({ hook_event_name: 'SessionEnd', reason: 'prompt_input_exit' })).toEqual([
      { ...base, type: 'session.end', reason: 'prompt_input_exit' }
    ]);
    // (v0.3.0) a compaction is progress; an event we do not know is a signal we cannot read
    expect(map({ hook_event_name: 'PreCompact', trigger: 'auto', custom_instructions: null })).toEqual([{ ...base, type: 'heartbeat', signal: 'progress' }]);
    expect(map({ hook_event_name: 'CwdChanged' })).toEqual([{ ...base, type: 'heartbeat', signal: 'unknown' }]);
    expect(map({ hook_event_name: 'PreToolUse', tool_name: 'Bash' })).toEqual([{ ...base, type: 'heartbeat', signal: 'unknown' }]);
  });

  it('rejects payloads without session_id / hook_event_name', () => {
    expect(mapHookInput({ hook_event_name: 'Stop' }, at)).toEqual([]);
    expect(mapHookInput({ session_id: SESSION }, at)).toEqual([]);
    expect(mapHookInput(null, at)).toEqual([]);
    expect(mapHookInput('x', at)).toEqual([]);
  });
});

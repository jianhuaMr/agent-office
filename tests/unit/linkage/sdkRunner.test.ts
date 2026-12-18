import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Options, PermissionResult, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { NormalizedEvent } from '@shared/events';
import { defaultSettings, sanitizeSettings } from '@shared/settings';
import type { DeepPartial } from '@shared/ipc';
import type { Settings } from '@shared/types';
import { attentionOf } from '@shared/attention';
import type { FeedItem } from '@shared/types';
import { AgentRegistry } from '../../../src/main/core/model/registry';
import { AsyncQueue } from '../../../src/main/linkage/asyncQueue';
import { getRole } from '../../../src/main/linkage/roles';
import {
  OfficeAgentRunner,
  approvalSummary,
  truncateForTransport,
  type LaunchOptions,
  type RunnerQuery
} from '../../../src/main/linkage/sdkRunner';

/* ------------------------------- fake SDK query ------------------------------- */

const FAIL = Symbol('fail');

class FakeQuery implements RunnerQuery {
  readonly out = new AsyncQueue<SDKMessage | typeof FAIL>();
  readonly inputs: string[] = [];
  interrupts = 0;
  closed = false;
  failWith: Error | null = null;

  constructor(readonly options: Options, readonly prompt: AsyncIterable<SDKUserMessage>) {
    void (async () => {
      for await (const m of prompt) {
        const c = (m.message as { content: unknown }).content;
        this.inputs.push(typeof c === 'string' ? c : JSON.stringify(c));
      }
    })();
  }

  emit(msg: Record<string, unknown>): void {
    this.out.push(msg as unknown as SDKMessage);
  }

  fail(err: Error): void {
    this.failWith = err;
    this.out.push(FAIL);
  }

  end(): void {
    this.out.close();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<SDKMessage> {
    for await (const m of this.out) {
      if (m === FAIL) throw this.failWith ?? new Error('fail');
      yield m;
    }
  }

  async interrupt(): Promise<void> {
    this.interrupts += 1;
  }

  close(): void {
    this.closed = true;
    this.out.close();
  }

  /** calls the runner's canUseTool like the SDK does */
  ask(toolName: string, input: Record<string, unknown>, extra: Partial<Parameters<NonNullable<Options['canUseTool']>>[2]> = {}, signal?: AbortSignal): Promise<PermissionResult | null> {
    const canUseTool = this.options.canUseTool;
    if (!canUseTool) throw new Error('no canUseTool');
    return canUseTool(toolName, input, { signal: signal ?? new AbortController().signal, toolUseID: `toolu_${toolName}`, requestId: 'r', ...extra });
  }
}

/* ---------------------------------- harness ---------------------------------- */

let cwd: string;
let events: NormalizedEvent[];
/** (WP9) the runner's "process stopped" bookkeeping, kept apart so the sequences below stay readable */
let processStops: NormalizedEvent[];
const isProcessStop = (e: NormalizedEvent): boolean => e.type === 'session.meta' && e.processRunning === false;
const record = (e: NormalizedEvent): void => {
  (isProcessStop(e) ? processStops : events).push(e);
};
let queries: FakeQuery[];
let settings: Settings;
let uuidCounter: number;
let known: Set<string>;
let loadSdkError: Error | null;
let launchError: Error | null;
let launch: LaunchOptions;

function makeRunner(extra: Partial<ConstructorParameters<typeof OfficeAgentRunner>[0]> = {}): OfficeAgentRunner {
  return new OfficeAgentRunner({
    sink: { emit: record, emitMany: (es) => es.forEach(record) },
    settings: {
      get: () => settings,
      update: (patch: DeepPartial<Settings>) => (settings = sanitizeSettings(patch, settings))
    },
    loadSdk: async () => {
      if (loadSdkError) throw loadSdkError;
      return {
        query: ({ prompt, options }) => {
          const q = new FakeQuery(options ?? {}, prompt);
          queries.push(q);
          return q;
        }
      };
    },
    resolveLaunch: async () => {
      if (launchError) throw launchError;
      return launch;
    },
    isKnownAgent: (id) => known.has(id),
    now: () => 1000,
    randomUUID: () => `00000000-0000-4000-8000-${String(++uuidCounter).padStart(12, '0')}`,
    log: () => {},
    ...extra
  });
}

const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));
const types = (): string[] => events.map((e) => e.type);
const last = (): FakeQuery => {
  const q = queries.at(-1);
  if (!q) throw new Error('no query');
  return q;
};

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'ao-runner-'));
  events = [];
  processStops = [];
  queries = [];
  settings = defaultSettings();
  uuidCounter = 0;
  known = new Set();
  loadSdkError = null;
  launchError = null;
  launch = { pathToClaudeCodeExecutable: '/usr/local/bin/claude', env: { PATH: '/usr/bin' } };
});

afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

const AGENT = '00000000-0000-4000-8000-000000000001';

/* ----------------------------------- tests ----------------------------------- */

describe('dispatch', () => {
  it('(v0.2.1) reports each dispatched session for the office session log', async () => {
    const seen: unknown[] = [];
    const runner = makeRunner({ onDispatched: (rec) => seen.push(rec) });
    await runner.dispatch({ prompt: 'go', cwd, permissionMode: 'default' });
    expect(seen).toEqual([{ sessionId: AGENT, cwd, dispatchedAt: expect.any(Number) }]);
    await expect(runner.dispatch({ prompt: '', cwd, permissionMode: 'default' })).rejects.toThrow(/^INVALID_ARGS: /);
    expect(seen).toHaveLength(1);
  });

  it('starts a streaming query with the expected options and emits office events', async () => {
    const runner = makeRunner();
    const res = await runner.dispatch({ prompt: 'Add a dark mode', cwd, roleId: 'reviewer', permissionMode: 'default', name: '  Reviewer   Bob ' });
    expect(res).toEqual({ agentId: AGENT });
    expect(queries).toHaveLength(1);
    const o = last().options;
    expect(o.cwd).toBe(cwd);
    expect(o.permissionMode).toBe('default');
    expect(o.sessionId).toBe(AGENT);
    expect(o.resume).toBeUndefined();
    expect('model' in o).toBe(false);
    expect(o.allowDangerouslySkipPermissions).toBeUndefined();
    expect(o.settingSources).toEqual(['user', 'project', 'local']);
    expect(o.systemPrompt).toEqual({ type: 'preset', preset: 'claude_code', append: getRole('reviewer')!.systemPromptAppend });
    expect(o.abortController).toBeInstanceOf(AbortController);
    expect(typeof o.canUseTool).toBe('function');
    expect(o.pathToClaudeCodeExecutable).toBe('/usr/local/bin/claude');
    expect(o.env).toEqual({ PATH: '/usr/bin' });

    expect(events).toEqual([
      {
        ref: { sessionId: AGENT },
        at: 1000,
        source: 'sdk',
        type: 'session.meta',
        sessionStart: true,
        processRunning: true,
        origin: 'office',
        entrypoint: 'sdk-ts',
        cwd,
        permissionMode: 'default',
        role: 'reviewer',
        displayName: 'Reviewer Bob'
      },
      { ref: { sessionId: AGENT }, at: 1000, source: 'sdk', type: 'user.prompt', text: 'Add a dark mode' }
    ]);
    await tick();
    expect(last().inputs).toEqual(['Add a dark mode']);
  });

  it('remembers cwd (max 5, most recent first), role, model, mode and the custom name', async () => {
    settings = sanitizeSettings({ dispatch: { recentCwds: ['/a', cwd, '/b', '/c', '/d'] } }, settings);
    const runner = makeRunner();
    await runner.dispatch({ prompt: 'x', cwd, roleId: 'tester', model: 'sonnet', permissionMode: 'acceptEdits', name: 'Tess' });
    expect(settings.dispatch).toEqual({ recentCwds: [cwd, '/a', '/b', '/c', '/d'], roleId: 'tester', model: 'sonnet', permissionMode: 'acceptEdits' });
    expect(settings.nicknames[AGENT]).toBe('Tess');
  });

  it('passes the model and the bypass flag through', async () => {
    const runner = makeRunner();
    await runner.dispatch({ prompt: 'x', cwd, model: 'opus', permissionMode: 'bypassPermissions' });
    expect(last().options.model).toBe('opus');
    expect(last().options.permissionMode).toBe('bypassPermissions');
    expect(last().options.allowDangerouslySkipPermissions).toBe(true);
    // default role
    expect((last().options.systemPrompt as { append?: string }).append).toBe(getRole('fullstack')!.systemPromptAppend);
  });

  it('uses no role append for unknown/custom roles', async () => {
    const runner = makeRunner();
    await runner.dispatch({ prompt: 'x', cwd, roleId: 'custom', permissionMode: 'plan' });
    expect(last().options.systemPrompt).toEqual({ type: 'preset', preset: 'claude_code' });
    expect(events[0]).not.toHaveProperty('role');
  });

  it('maps the SDK stream to normalized events', async () => {
    const runner = makeRunner();
    await runner.dispatch({ prompt: 'go', cwd, permissionMode: 'default', roleId: 'writer', name: 'Wendy' });
    events.length = 0;
    const q = last();
    const usage = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 5000, cache_creation_input_tokens: 300 };
    q.emit({
      type: 'system',
      subtype: 'init',
      session_id: AGENT,
      cwd,
      model: 'claude-opus-5',
      permissionMode: 'default',
      claude_code_version: '2.1.347',
      tools: [],
      mcp_servers: [],
      apiKeySource: 'none',
      slash_commands: [],
      output_style: 'default',
      skills: [],
      plugins: [],
      uuid: 'u1'
    });
    q.emit({ type: 'system', subtype: 'session_state_changed', state: 'running', session_id: AGENT, uuid: 'u2' });
    q.emit({ type: 'assistant', parent_tool_use_id: null, session_id: AGENT, uuid: 'u3', message: { id: 'msg_1', model: 'claude-opus-5', content: [{ type: 'thinking', thinking: 'hmm' }], usage } });
    q.emit({ type: 'assistant', parent_tool_use_id: null, session_id: AGENT, uuid: 'u4', message: { id: 'msg_1', model: 'claude-opus-5', content: [{ type: 'text', text: '  I will edit.  ' }], usage } });
    q.emit({
      type: 'assistant',
      parent_tool_use_id: null,
      session_id: AGENT,
      uuid: 'u5',
      message: {
        id: 'msg_2',
        model: 'claude-opus-5',
        content: [
          { type: 'tool_use', id: 'toolu_1', name: 'Edit', input: { file_path: '/p/src/App.tsx' } },
          { type: 'tool_use', id: 'toolu_2', name: 'TodoWrite', input: { todos: [{ content: 'A', status: 'completed', activeForm: 'Doing A' }] } }
        ],
        usage
      }
    });
    q.emit({
      type: 'user',
      parent_tool_use_id: null,
      session_id: AGENT,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'File updated' }] }] }
    });
    q.emit({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_2', is_error: true, content: 'nope' }] } });
    q.emit({ type: 'assistant', parent_tool_use_id: 'toolu_x', agent_id: 'sub42', session_id: AGENT, message: { id: 'msg_s', content: [{ type: 'tool_use', id: 'toolu_s', name: 'Grep', input: { pattern: 'x' } }] } });
    q.emit({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: AGENT, uuid: 'u9' });
    q.emit({ type: 'system', subtype: 'session_state_changed', state: 'idle', session_id: AGENT });
    await tick();

    const sub = (e: NormalizedEvent): boolean => e.ref.subagentId !== undefined;
    expect(events.filter((e) => !sub(e)).map((e) => e.type)).toEqual([
      'session.meta',
      'assistant.thinking',
      'assistant.thinking',
      'usage',
      'assistant.text',
      'tool.start',
      'tool.start',
      'todos',
      'usage',
      'tool.end',
      'tool.end',
      'turn.end',
      'heartbeat'
    ]);
    expect(events[0]).toMatchObject({ type: 'session.meta', origin: 'office', model: 'claude-opus-5', version: '2.1.347', role: 'writer', displayName: 'Wendy', cwd });
    expect(events.find((e) => e.type === 'assistant.text')).toMatchObject({ text: 'I will edit.' });
    expect(events.filter((e) => e.type === 'usage')).toEqual([
      expect.objectContaining({ messageId: 'msg_1', usage: { input: 100, output: 20, cacheRead: 5000, cacheWrite: 300 }, model: 'claude-opus-5' }),
      expect.objectContaining({ messageId: 'msg_2' })
    ]);
    expect(events.find((e) => e.type === 'todos')).toMatchObject({ todos: [{ content: 'A', status: 'completed', activeForm: 'Doing A' }] });
    expect(events.filter((e) => e.type === 'tool.end')).toEqual([
      expect.objectContaining({ toolUseId: 'toolu_1', isError: false, preview: 'File updated' }),
      expect.objectContaining({ toolUseId: 'toolu_2', isError: true, preview: 'nope' })
    ]);
    expect(events.find((e) => e.type === 'turn.end')).toMatchObject({ reason: 'result' });
    expect(events.filter(sub)).toEqual([
      expect.objectContaining({ ref: { sessionId: AGENT, subagentId: 'sub42' }, type: 'tool.start', name: 'Grep' })
    ]);
  });

  it('maps error results and interrupted turns', async () => {
    const runner = makeRunner();
    await runner.dispatch({ prompt: 'go', cwd, permissionMode: 'default' });
    events.length = 0;
    last().emit({ type: 'result', subtype: 'error_max_turns', is_error: true, errors: ['Reached maximum number of turns (3)'] });
    last().emit({ type: 'result', subtype: 'success', is_error: true, result: 'API Error: 401 authentication_error' });
    last().emit({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: [], terminal_reason: 'aborted_streaming' });
    await tick();
    expect(events.map((e) => (e.type === 'turn.end' ? [e.reason, e.error] : e.type))).toEqual([
      ['error', 'Reached maximum number of turns (3)'],
      ['error', 'API Error: 401 authentication_error'],
      ['interrupted', undefined]
    ]);
  });
});

describe('dispatch validation and error codes', () => {
  it('rejects bad specs with coded errors', async () => {
    const runner = makeRunner();
    await expect(runner.dispatch(null)).rejects.toThrow(/^INVALID_ARGS: /);
    await expect(runner.dispatch({ prompt: '', cwd, permissionMode: 'default' })).rejects.toThrow(/^INVALID_ARGS: /);
    await expect(runner.dispatch({ prompt: '   ', cwd, permissionMode: 'default' })).rejects.toThrow(/^INVALID_ARGS: /);
    await expect(runner.dispatch({ prompt: 'x'.repeat(20_001), cwd, permissionMode: 'default' })).rejects.toThrow(/^INVALID_ARGS: /);
    await expect(runner.dispatch({ prompt: 'x', cwd, permissionMode: 'yolo' })).rejects.toThrow(/^INVALID_ARGS: Unknown permission mode/);
    await expect(runner.dispatch({ prompt: 'x', cwd, permissionMode: 'default', model: 'rm -rf /' })).rejects.toThrow(/^INVALID_ARGS: Invalid model/);
    await expect(runner.dispatch({ prompt: 'x', cwd: join(cwd, 'missing'), permissionMode: 'default' })).rejects.toThrow(/^CWD_INVALID: /);
    await expect(runner.dispatch({ prompt: 'x', cwd: 'relative/dir', permissionMode: 'default' })).rejects.toThrow(/^CWD_INVALID: .*absolute/);
    await expect(runner.dispatch({ prompt: 'x', cwd: '', permissionMode: 'default' })).rejects.toThrow(/^CWD_INVALID: /);
    expect(queries).toHaveLength(0);
    expect(events).toEqual([]);
  });

  it('accepts exactly 20000 characters', async () => {
    const runner = makeRunner();
    await expect(runner.dispatch({ prompt: 'x'.repeat(20_000), cwd, permissionMode: 'default' })).resolves.toEqual({ agentId: AGENT });
  });

  it('SDK_LOAD_FAILED when the SDK cannot be loaded (no ghost agent)', async () => {
    loadSdkError = new Error('Cannot find package @anthropic-ai/claude-agent-sdk');
    const runner = makeRunner();
    await expect(runner.dispatch({ prompt: 'x', cwd, permissionMode: 'default' })).rejects.toThrow(
      /^SDK_LOAD_FAILED: Could not load the Claude Agent SDK: Cannot find package/
    );
    expect(events).toEqual([]);
    expect(runner.has(AGENT)).toBe(false);
  });

  it('CLI_NOT_FOUND when the CLI cannot be resolved', async () => {
    launchError = new Error('Claude Code CLI (claude) was not found');
    const runner = makeRunner();
    await expect(runner.dispatch({ prompt: 'x', cwd, permissionMode: 'default' })).rejects.toThrow(/^CLI_NOT_FOUND: Claude Code CLI/);
    expect(events).toEqual([]);
  });

  it('passes already-coded errors through unchanged', async () => {
    launchError = new Error('CLI_NOT_FOUND: The Claude Code executable configured in settings does not exist: /x');
    const runner = makeRunner();
    await expect(runner.dispatch({ prompt: 'x', cwd, permissionMode: 'default' })).rejects.toThrow(
      'CLI_NOT_FOUND: The Claude Code executable configured in settings does not exist: /x'
    );
  });

  it('BUSY when too many sessions run', async () => {
    const runner = makeRunner({ maxSessions: 1 });
    await runner.dispatch({ prompt: 'x', cwd, permissionMode: 'default' });
    await expect(runner.dispatch({ prompt: 'y', cwd, permissionMode: 'default' })).rejects.toThrow(/^BUSY: /);
  });

  it('NOT_FOUND / NOT_OFFICE_AGENT for agents that are not ours', async () => {
    known.add('cli-session');
    const runner = makeRunner();
    await expect(runner.send('nope', 'hi')).rejects.toThrow(/^NOT_FOUND: /);
    await expect(runner.send('cli-session', 'hi')).rejects.toThrow(/^NOT_OFFICE_AGENT: /);
    await expect(runner.interrupt('cli-session')).rejects.toThrow(/^NOT_OFFICE_AGENT: /);
    await expect(runner.stop('nope')).rejects.toThrow(/^NOT_FOUND: /);
    expect(() => runner.respond('cli-session', 'r', { behavior: 'allow' })).toThrow(/^NOT_OFFICE_AGENT: /);
    await expect(runner.send(42, 'hi')).rejects.toThrow(/^INVALID_ARGS: /);
  });
});

describe('approvals (canUseTool)', () => {
  async function setup(): Promise<{ runner: OfficeAgentRunner; q: FakeQuery }> {
    const runner = makeRunner();
    await runner.dispatch({ prompt: 'go', cwd, permissionMode: 'default' });
    events.length = 0;
    return { runner, q: last() };
  }

  const waitingEvent = (): Extract<NormalizedEvent, { type: 'waiting' }> => {
    const w = events.find((e) => e.type === 'waiting');
    if (!w || w.type !== 'waiting') throw new Error('no waiting event');
    return w;
  };

  it('allow: emits waiting with an approval, resolves allow, then waiting.cleared', async () => {
    const { runner, q } = await setup();
    const input = { command: 'npm test', description: 'Run the tests' };
    const pending = q.ask('Bash', input, { title: 'Claude wants to run npm test' });
    await tick();
    const w = waitingEvent();
    expect(w).toMatchObject({
      ref: { sessionId: AGENT },
      source: 'sdk',
      reason: 'permission',
      certain: true,
      message: 'Claude wants to run npm test',
      approval: { toolName: 'Bash', summary: 'Run the tests', input, createdAt: 1000 }
    });
    runner.respond(AGENT, w.approval!.requestId, { behavior: 'allow' });
    await expect(pending).resolves.toEqual({
      behavior: 'allow',
      updatedInput: input,
      toolUseID: 'toolu_Bash',
      decisionClassification: 'user_temporary'
    });
    expect(types()).toEqual(['waiting', 'waiting.cleared']);
    // not remembered: next call asks again
    void q.ask('Bash', input);
    await tick();
    expect(types()).toEqual(['waiting', 'waiting.cleared', 'waiting']);
  });

  it('always: passes session-scoped suggestions and auto-allows the tool afterwards', async () => {
    const { runner, q } = await setup();
    const suggestions = [
      { type: 'addRules' as const, rules: [{ toolName: 'Bash', ruleContent: 'npm test' }], behavior: 'allow' as const, destination: 'localSettings' as const }
    ];
    const pending = q.ask('Bash', { command: 'npm test' }, { suggestions });
    await tick();
    runner.respond(AGENT, waitingEvent().approval!.requestId, { behavior: 'allow', always: true });
    await expect(pending).resolves.toMatchObject({
      behavior: 'allow',
      updatedPermissions: [{ ...suggestions[0], destination: 'session' }],
      decisionClassification: 'user_permanent'
    });
    events.length = 0;
    await expect(q.ask('Bash', { command: 'rm -rf build' })).resolves.toMatchObject({ behavior: 'allow', updatedInput: { command: 'rm -rf build' } });
    expect(events).toEqual([]);
    // other tools still ask
    void q.ask('Write', { file_path: '/p/a.txt', content: 'x' });
    await tick();
    expect(types()).toEqual(['waiting']);
  });

  it('deny: returns the message (or a default) and clears waiting', async () => {
    const { runner, q } = await setup();
    const p1 = q.ask('Write', { file_path: '/p/secret.env' });
    await tick();
    runner.respond(AGENT, waitingEvent().approval!.requestId, { behavior: 'deny', message: 'Do not touch env files' });
    await expect(p1).resolves.toMatchObject({ behavior: 'deny', message: 'Do not touch env files', decisionClassification: 'user_reject' });
    events.length = 0;
    const p2 = q.ask('Write', { file_path: '/p/b' });
    await tick();
    runner.respond(AGENT, waitingEvent().approval!.requestId, { behavior: 'deny' });
    await expect(p2).resolves.toMatchObject({ behavior: 'deny', message: 'The user denied this action in Agent Office.' });
    // (WP9) the refused tools' results are reported as denied, whatever the message said
    events.length = 0;
    q.emit({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_Write', is_error: true, content: 'Do not touch env files' }] } });
    await tick();
    expect(events).toEqual([expect.objectContaining({ type: 'tool.end', toolUseId: 'toolu_Write', isError: true, denied: true })]);
  });

  it('rejects stale request ids and malformed decisions', async () => {
    const { runner, q } = await setup();
    const p = q.ask('Bash', { command: 'ls' });
    await tick();
    const id = waitingEvent().approval!.requestId;
    expect(() => runner.respond(AGENT, id, { behavior: 'maybe' })).toThrow(/^INVALID_ARGS: /);
    expect(() => runner.respond(AGENT, 'nope', { behavior: 'allow' })).toThrow(/^NOT_FOUND: .*no longer pending/);
    runner.respond(AGENT, id, { behavior: 'allow' });
    await p;
    expect(() => runner.respond(AGENT, id, { behavior: 'allow' })).toThrow(/^NOT_FOUND: /);
  });

  it('abort signal cancels a pending approval cleanly', async () => {
    const { runner, q } = await setup();
    const ac = new AbortController();
    const p = q.ask('Bash', { command: 'sleep 100' }, {}, ac.signal);
    await tick();
    const id = waitingEvent().approval!.requestId;
    ac.abort();
    await expect(p).resolves.toMatchObject({ behavior: 'deny' });
    expect(types()).toEqual(['waiting', 'waiting.cleared']);
    expect(() => runner.respond(AGENT, id, { behavior: 'allow' })).toThrow(/^NOT_FOUND: /);
  });

  it('AskUserQuestion surfaces the question as the summary', async () => {
    const { runner, q } = await setup();
    const input = {
      questions: [
        {
          question: 'Which date library should we use?',
          header: 'Library',
          multiSelect: false,
          options: [
            { label: 'date-fns', description: 'small' },
            { label: 'dayjs', description: 'tiny' }
          ]
        }
      ]
    };
    const p = q.ask('AskUserQuestion', input);
    await tick();
    const w = waitingEvent();
    expect(w.reason).toBe('question');
    expect(w.approval?.summary).toBe('Which date library should we use? (date-fns / dayjs)');
    runner.respond(AGENT, w.approval!.requestId, { behavior: 'allow' });
    await expect(p).resolves.toMatchObject({ behavior: 'allow', updatedInput: input });
  });

  it('truncates large inputs for transport but returns the original input to the SDK', async () => {
    const { runner, q } = await setup();
    const input = { file_path: '/p/big.txt', content: 'y'.repeat(50_000) };
    const p = q.ask('Write', input);
    await tick();
    const w = waitingEvent();
    expect(JSON.stringify(w.approval!.input).length).toBeLessThanOrEqual(4096);
    expect((w.approval!.input as { file_path: string }).file_path).toBe('/p/big.txt');
    runner.respond(AGENT, w.approval!.requestId, { behavior: 'allow' });
    await expect(p).resolves.toMatchObject({ updatedInput: input });
  });
});

describe('follow-ups, interrupt, stop, resume', () => {
  it('send pushes into the live query and emits user.prompt', async () => {
    const runner = makeRunner();
    await runner.dispatch({ prompt: 'first', cwd, permissionMode: 'default' });
    events.length = 0;
    await runner.send(AGENT, 'second');
    await tick();
    expect(queries).toHaveLength(1);
    expect(last().inputs).toEqual(['first', 'second']);
    expect(events).toEqual([expect.objectContaining({ type: 'user.prompt', text: 'second' })]);
    await expect(runner.send(AGENT, '')).rejects.toThrow(/^INVALID_ARGS: /);
  });

  it('interrupt calls query.interrupt()', async () => {
    const runner = makeRunner();
    await runner.dispatch({ prompt: 'x', cwd, permissionMode: 'default' });
    await runner.interrupt(AGENT);
    expect(last().interrupts).toBe(1);
  });

  it('stop closes the query, aborts, denies pending approvals, closes the open turn and emits session.end', async () => {
    const runner = makeRunner();
    await runner.dispatch({ prompt: 'x', cwd, permissionMode: 'default' });
    const q = last();
    const pending = q.ask('Bash', { command: 'make' });
    await tick();
    events.length = 0;
    await runner.stop(AGENT);
    expect(q.closed).toBe(true);
    expect(q.options.abortController?.signal.aborted).toBe(true);
    await expect(pending).resolves.toMatchObject({ behavior: 'deny', interrupt: true });
    // (WP9) the turn was still open: it ends as interrupted before the session ends
    expect(types()).toEqual(['turn.end', 'session.end']);
    expect(events[0]).toMatchObject({ reason: 'interrupted' });
    expect(events[1]).toMatchObject({ reason: 'stopped' });
    expect(runner.runningIds()).toEqual([]);
    // late messages from the old query are ignored
    q.emit({ type: 'result', subtype: 'success', is_error: false, result: 'x' });
    await tick();
    expect(types()).toEqual(['turn.end', 'session.end']);
    // stopping twice is a no-op
    await runner.stop(AGENT);
    expect(types()).toEqual(['turn.end', 'session.end']);
  });

  it('stop after a finished turn only ends the session', async () => {
    const runner = makeRunner();
    await runner.dispatch({ prompt: 'x', cwd, permissionMode: 'default' });
    last().emit({ type: 'result', subtype: 'success', is_error: false, result: 'ok' });
    await tick();
    events.length = 0;
    await runner.stop(AGENT);
    expect(types()).toEqual(['session.end']);
  });

  it('(WP9) reports when its process stops: on stop, and when the query ends on its own', async () => {
    const runner = makeRunner();
    await runner.dispatch({ prompt: 'x', cwd, permissionMode: 'default' });
    expect(events[0]).toMatchObject({ type: 'session.meta', processRunning: true });
    expect(processStops).toEqual([]);
    await runner.stop(AGENT);
    expect(processStops).toHaveLength(1);
    await runner.stop(AGENT);
    expect(processStops).toHaveLength(1);

    await runner.send(AGENT, 'again');
    expect(events.at(-2)).toMatchObject({ type: 'session.meta', sessionStart: true, processRunning: true });
    last().end();
    await tick();
    expect(processStops).toHaveLength(2);
  });

  it('send after stop resumes the session with `resume`', async () => {
    const runner = makeRunner();
    await runner.dispatch({ prompt: 'x', cwd, permissionMode: 'acceptEdits', roleId: 'tester' });
    await runner.stop(AGENT);
    events.length = 0;
    await runner.send(AGENT, 'continue please');
    expect(queries).toHaveLength(2);
    const o = last().options;
    expect(o.resume).toBe(AGENT);
    expect(o.sessionId).toBeUndefined();
    expect(o.permissionMode).toBe('acceptEdits');
    expect((o.systemPrompt as { append?: string }).append).toBe(getRole('tester')!.systemPromptAppend);
    expect(types()).toEqual(['session.meta', 'user.prompt']);
    expect(events[0]).toMatchObject({ origin: 'office', role: 'tester', sessionStart: true });
    await tick();
    expect(last().inputs).toEqual(['continue please']);
  });

  it('resumes after the query ended on its own, reporting the unfinished turn', async () => {
    const runner = makeRunner();
    await runner.dispatch({ prompt: 'x', cwd, permissionMode: 'default' });
    events.length = 0;
    last().end(); // process exited mid-turn
    await tick();
    expect(events).toEqual([expect.objectContaining({ type: 'turn.end', reason: 'error', error: 'Claude Code exited before finishing the turn.' })]);
    expect(runner.runningIds()).toEqual([]);
    await runner.send(AGENT, 'again');
    expect(queries).toHaveLength(2);
    expect(last().options.resume).toBe(AGENT);
  });

  it('a query that ends after a completed turn is not an error', async () => {
    const runner = makeRunner();
    await runner.dispatch({ prompt: 'x', cwd, permissionMode: 'default' });
    last().emit({ type: 'result', subtype: 'success', is_error: false, result: 'ok' });
    await tick();
    events.length = 0;
    last().end();
    await tick();
    expect(events).toEqual([]);
  });

  it('(WP9) a turn the CLI started by itself is closed as an error when the process exits', async () => {
    const runner = makeRunner();
    await runner.dispatch({ prompt: 'x', cwd, permissionMode: 'default' });
    last().emit({ type: 'result', subtype: 'success', is_error: false, result: 'ok' });
    await tick();
    // no prompt from the office: the CLI continues on its own (e.g. a background task finished)
    last().emit({ type: 'system', subtype: 'session_state_changed', state: 'running', session_id: AGENT });
    last().emit({ type: 'assistant', session_id: AGENT, message: { id: 'm9', role: 'assistant', model: 'm', content: [{ type: 'text', text: 'continuing' }] } });
    await tick();
    events.length = 0;
    last().end();
    await tick();
    expect(events).toEqual([expect.objectContaining({ type: 'turn.end', reason: 'error', error: 'Claude Code exited before finishing the turn.' })]);
  });

  it('(WP9) a process exit closes a turn the registry still sees as open', async () => {
    const open = new Set<string>();
    const runner = makeRunner({ turnOpen: (id) => open.has(id) });
    await runner.dispatch({ prompt: 'x', cwd, permissionMode: 'default' });
    last().emit({ type: 'result', subtype: 'success', is_error: false, result: 'ok' });
    await tick();
    open.add(AGENT); // e.g. a hook event opened a turn the runner never saw
    events.length = 0;
    last().end();
    await tick();
    expect(events).toEqual([expect.objectContaining({ type: 'turn.end', reason: 'error' })]);

    // the registry sees nothing open: a quiet exit is not an error
    open.clear();
    await runner.send(AGENT, 'again');
    last().emit({ type: 'result', subtype: 'success', is_error: false, result: 'ok' });
    await tick();
    events.length = 0;
    last().end();
    await tick();
    expect(events).toEqual([]);
  });

  it('(WP9) SDK messages with nothing to show still count as evidence (a bare heartbeat, throttled)', async () => {
    let t = 1000;
    const runner = makeRunner({ now: () => t });
    await runner.dispatch({ prompt: 'x', cwd, permissionMode: 'default' });
    events.length = 0;
    last().emit({ type: 'system', subtype: 'thinking_tokens', session_id: AGENT });
    last().emit({ type: 'system', subtype: 'task_progress', session_id: AGENT });
    await tick();
    expect(events).toEqual([expect.objectContaining({ type: 'heartbeat', ref: { sessionId: AGENT }, source: 'sdk', at: 1000 })]);
    t += 1000;
    last().emit({ type: 'system', subtype: 'hook_progress', session_id: AGENT });
    last().emit({ type: 'stream_event', event: { type: 'content_block_delta' } });
    await tick();
    expect(types()).toEqual(['heartbeat', 'heartbeat']);
  });

  it('(WP9) through the registry: such messages keep an office agent confirmed, invent nothing', async () => {
    const T = Date.parse('2026-12-14T10:00:00.000Z');
    let t = T;
    const reg = new AgentRegistry({ now: () => t, locale: 'en', timers: { setTimeout: () => 0, clearTimeout: () => {} } });
    reg.finishInitialLoad();
    const feed: FeedItem[] = [];
    reg.onFeed((f) => feed.push(f));
    const runner = makeRunner({ now: () => t, sink: { emit: (e) => reg.ingest(e), emitMany: (es) => es.forEach((e) => reg.ingest(e)) } });
    await runner.dispatch({ prompt: 'x', cwd, permissionMode: 'default' });
    last().emit({ type: 'system', subtype: 'session_state_changed', state: 'running', session_id: AGENT });
    await tick();
    feed.length = 0;
    for (let i = 0; i < 10; i++) {
      t += 60_000;
      reg.tick(t);
      last().emit({ type: 'system', subtype: 'thinking_tokens', session_id: AGENT });
      await tick();
    }
    expect(reg.get(AGENT)?.status).toBe('working');
    expect(attentionOf(reg.get(AGENT)!)).toBe('working');
    // without them it would have been unconfirmed after 3 minutes
    t += 3 * 60_000;
    reg.tick(t);
    expect(attentionOf(reg.get(AGENT)!)).toBe('unconfirmed');

    // a finished turn stays finished: evidence opens no turn and makes no feed
    last().emit({ type: 'result', subtype: 'success', is_error: false, result: 'ok' });
    await tick();
    expect(reg.get(AGENT)?.status).toBe('done');
    const before = { feed: feed.length, timeline: reg.timeline(AGENT).length };
    t += 2000;
    last().emit({ type: 'system', subtype: 'task_progress', session_id: AGENT });
    await tick();
    expect(reg.get(AGENT)?.status).toBe('done');
    expect(reg.get(AGENT)?.lastActivityAt).toBe(t);
    expect({ feed: feed.length, timeline: reg.timeline(AGENT).length }).toEqual(before);
    runner.disposeAll();
  });

  it('iteration errors become turn.end errors including the stderr tail', async () => {
    let onStderr: ((s: string) => void) | undefined;
    const runner = makeRunner({
      resolveLaunch: async (hooks) => {
        onStderr = hooks.onStderr;
        return {};
      }
    });
    await runner.dispatch({ prompt: 'x', cwd, permissionMode: 'default' });
    events.length = 0;
    onStderr?.('Invalid API key · Please run /login\n');
    last().fail(new Error('Claude Code process exited with code 1'));
    await tick();
    expect(events).toEqual([
      expect.objectContaining({ type: 'turn.end', reason: 'error', error: 'Claude Code process exited with code 1 Invalid API key · Please run /login' })
    ]);
  });

  it('reports an error when Claude Code does not answer in time', async () => {
    const runner = makeRunner({ initTimeoutMs: 30 });
    await runner.dispatch({ prompt: 'x', cwd, permissionMode: 'default' });
    events.length = 0;
    await tick(80);
    expect(events).toEqual([expect.objectContaining({ type: 'turn.end', reason: 'error', error: expect.stringMatching(/did not respond/) })]);
    expect(last().closed).toBe(true);
  });

  it('the init timer is cleared by the first message', async () => {
    const runner = makeRunner({ initTimeoutMs: 30 });
    await runner.dispatch({ prompt: 'x', cwd, permissionMode: 'default' });
    last().emit({ type: 'system', subtype: 'init', session_id: AGENT, cwd, model: 'm', permissionMode: 'default' });
    await tick(80);
    expect(types()).not.toContain('turn.end');
    expect(last().closed).toBe(false);
  });

  it('disposeAll closes every session and denies pending approvals', async () => {
    const runner = makeRunner();
    await runner.dispatch({ prompt: 'a', cwd, permissionMode: 'default' });
    await runner.dispatch({ prompt: 'b', cwd, permissionMode: 'default' });
    const pending = queries[0]!.ask('Bash', { command: 'x' });
    await tick();
    events.length = 0;
    runner.disposeAll();
    expect(queries.every((q) => q.closed)).toBe(true);
    await expect(pending).resolves.toMatchObject({ behavior: 'deny' });
    expect(events).toEqual([]);
    await expect(runner.dispatch({ prompt: 'c', cwd, permissionMode: 'default' })).rejects.toThrow(/^BUSY: /);
  });
});

describe('helpers', () => {
  it('truncateForTransport keeps small inputs and bounds large ones', () => {
    const small = { a: 1 };
    expect(truncateForTransport(small)).toBe(small);
    const big = { command: 'x'.repeat(10_000), list: Array.from({ length: 200 }, (_, i) => `item ${i}`) };
    const out = truncateForTransport(big);
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(4096);
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(truncateForTransport(circular)).toEqual({ _unserializable: true });
  });

  it('approvalSummary uses the shared tool summaries', () => {
    expect(approvalSummary('Edit', { file_path: '/a/b/c/App.tsx' })).toBe('…/c/App.tsx');
    expect(approvalSummary('mcp__github__create_issue', {})).toBe('github.create_issue');
  });
});

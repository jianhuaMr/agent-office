/**
 * OfficeAgentRunner — Claude Code sessions dispatched from the office through the Agent
 * SDK (`query()` with streaming input). No Electron imports: the SDK loader, CLI launch
 * resolution, clock and ids are injected so tests can drive it with a fake `query`.
 *
 * Errors thrown to the renderer carry a code prefix (`CODE: English explanation`):
 *   CLI_NOT_FOUND, SDK_LOAD_FAILED, CWD_INVALID, NOT_FOUND, NOT_OFFICE_AGENT, BUSY,
 *   INVALID_ARGS (malformed IPC arguments), DISPATCH_FAILED (the SDK refused to start).
 */
import { randomUUID as nodeRandomUUID } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import type {
  Options,
  PermissionResult,
  PermissionUpdate,
  SDKMessage,
  SDKUserMessage
} from '@anthropic-ai/claude-agent-sdk';
import type { AgentRef, NormalizedEvent, NormalizedEventBody } from '@shared/events';
import type { DeepPartial } from '@shared/ipc';
import { summarizeToolInput } from '@shared/tools';
import type {
  AgentId,
  ApprovalDecision,
  ApprovalRequest,
  DispatchPermissionMode,
  DispatchSpec,
  RolePreset,
  Settings
} from '@shared/types';
import type { EventSink } from '../contracts';
import { AsyncQueue } from './asyncQueue';
import { DEFAULT_ROLE_ID, getRole } from './roles';
import { clipText, mapSdkMessage, type SdkMapContext } from './sdkEvents';

/* ------------------------------------ errors ------------------------------------ */

export type RunnerErrorCode =
  | 'CLI_NOT_FOUND'
  | 'SDK_LOAD_FAILED'
  | 'CWD_INVALID'
  | 'NOT_FOUND'
  | 'NOT_OFFICE_AGENT'
  | 'BUSY'
  | 'INVALID_ARGS'
  | 'DISPATCH_FAILED';

export function codedError(code: RunnerErrorCode, message: string): Error {
  const err = new Error(`${code}: ${message}`);
  (err as Error & { code: string }).code = code;
  return err;
}

function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  return typeof err === 'string' ? err : String(err);
}

function hasCode(err: unknown): boolean {
  return err instanceof Error && /^[A-Z_]{3,}: /.test(err.message);
}

/* ------------------------------------ deps ------------------------------------ */

/** What we need from the SDK's `Query` (the real one is assignable). */
export interface RunnerQuery extends AsyncIterable<SDKMessage> {
  interrupt(): Promise<unknown>;
  close(): void;
}

export type QueryFn = (params: { prompt: AsyncIterable<SDKUserMessage>; options?: Options }) => RunnerQuery;

export interface SdkModule {
  query: QueryFn;
}

/** SDK options that tell it how to start Claude Code (+ the child environment). */
export type LaunchOptions = Partial<
  Pick<Options, 'pathToClaudeCodeExecutable' | 'executable' | 'executableArgs' | 'spawnClaudeCodeProcess' | 'env'>
>;

export interface RunnerSettings {
  get(): Settings;
  update(patch: DeepPartial<Settings>): Settings;
}

export interface OfficeAgentRunnerDeps {
  sink: EventSink;
  settings: RunnerSettings;
  /** loads the Agent SDK (rejects → SDK_LOAD_FAILED) */
  loadSdk: () => Promise<SdkModule>;
  /**
   * Resolves how to launch the CLI (rejects with a CLI_NOT_FOUND error when missing).
   * `onStderr` receives the child's stderr when the launch uses a custom spawner.
   */
  resolveLaunch: (hooks: { onStderr: (chunk: string) => void }) => Promise<LaunchOptions>;
  /** is `agentId` known to the office (registry)? used for NOT_OFFICE_AGENT vs NOT_FOUND */
  isKnownAgent?: (agentId: AgentId) => boolean;
  /**
   * (WP9) does the office (registry) see an open turn for `agentId`? A turn the CLI starts by
   * itself is only known there; when the process ends, such a turn is closed as an error too.
   */
  turnOpen?: (agentId: AgentId) => boolean;
  now?: () => number;
  randomUUID?: () => string;
  isDirectory?: (path: string) => Promise<boolean>;
  homeDir?: string;
  log?: (line: string) => void;
  /** max concurrently running office sessions (default 16) */
  maxSessions?: number;
  /** no SDK message within this time after starting a query → error (default 30s) */
  initTimeoutMs?: number;
  /** (v0.2.1) a session was dispatched (kept so the next version can list office sessions) */
  onDispatched?: (rec: { sessionId: string; cwd: string; dispatchedAt: number }) => void;
}

/* ------------------------------------ helpers ------------------------------------ */

export const MAX_PROMPT_CHARS = 20_000;
export const APPROVAL_INPUT_MAX_BYTES = 4096;
const PERMISSION_MODES: readonly DispatchPermissionMode[] = ['default', 'acceptEdits', 'plan', 'bypassPermissions'];
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:[\]@/-]{0,79}$/;
const STDERR_KEEP = 4000;
/** (WP9) unmapped SDK messages count as evidence at most this often (stream events are many) */
const EVIDENCE_MIN_INTERVAL_MS = 1000;
/** (WP9) mapped events that only happen inside a turn (heartbeats, meta and usage do not open one) */
const TURN_ACTIVITY: ReadonlySet<NormalizedEvent['type']> = new Set([
  'user.prompt',
  'assistant.thinking',
  'assistant.text',
  'tool.start',
  'tool.end',
  'waiting'
] as NormalizedEvent['type'][]);

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Copy of `input` whose JSON is <= maxBytes (long strings clipped, then a preview fallback). */
export function truncateForTransport(input: unknown, maxBytes = APPROVAL_INPUT_MAX_BYTES): unknown {
  let json: string | undefined;
  try {
    json = JSON.stringify(input);
  } catch {
    return { _unserializable: true };
  }
  if (json === undefined || json.length <= maxBytes) return input;
  const clipStrings = (v: unknown, limit: number, depth: number): unknown => {
    if (typeof v === 'string') return v.length > limit ? v.slice(0, limit) + `… [${v.length - limit} more chars]` : v;
    if (depth > 6) return Array.isArray(v) ? '[…]' : isObj(v) ? '{…}' : v;
    if (Array.isArray(v)) return v.slice(0, 50).map((x) => clipStrings(x, limit, depth + 1));
    if (isObj(v)) {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v).slice(0, 50)) out[k] = clipStrings(x, limit, depth + 1);
      return out;
    }
    return v;
  };
  for (const limit of [1000, 300, 100]) {
    const clipped = clipStrings(input, limit, 0);
    const s = JSON.stringify(clipped);
    if (s.length <= maxBytes) return clipped;
  }
  return { _truncated: true, preview: json.slice(0, maxBytes - 64) };
}

/** Approval summary: the regular tool summary, or the question (+ options) for AskUserQuestion. */
export function approvalSummary(toolName: string, input: unknown): string {
  if (toolName === 'AskUserQuestion' && isObj(input) && Array.isArray(input.questions)) {
    const parts: string[] = [];
    for (const q of input.questions) {
      if (!isObj(q) || typeof q.question !== 'string') continue;
      const labels = Array.isArray(q.options)
        ? q.options.map((o) => (isObj(o) && typeof o.label === 'string' ? o.label : '')).filter(Boolean)
        : [];
      parts.push(labels.length ? `${q.question} (${labels.join(' / ')})` : q.question);
    }
    if (parts.length) return clipText(parts.join(' · ').replace(/\s+/g, ' ').trim(), 300);
  }
  return summarizeToolInput(toolName, input);
}

function userMessage(text: string, sessionId: string): SDKUserMessage {
  return { type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: sessionId };
}

/* ------------------------------------ session ------------------------------------ */

interface PendingApproval {
  toolName: string;
  settle: (decision: ApprovalDecision | null) => void;
}

interface NormalizedSpec {
  prompt: string;
  cwd: string;
  role?: RolePreset;
  roleId: string;
  model?: string;
  permissionMode: DispatchPermissionMode;
  displayName?: string;
}

interface OfficeSession {
  readonly agentId: AgentId;
  readonly sessionId: string;
  readonly spec: NormalizedSpec;
  /** session id reported by the CLI (normally === sessionId) */
  sdkSessionId: string;
  queue: AsyncQueue<SDKUserMessage> | null;
  query: RunnerQuery | null;
  abort: AbortController | null;
  /** bumps on every (re)start/stop so stale consumer loops ignore late messages */
  generation: number;
  /** a turn was started and no result arrived yet */
  turnActive: boolean;
  /** stop() was called: the session is ended until a follow-up resumes it */
  stopped: boolean;
  starting: boolean;
  pending: Map<string, PendingApproval>;
  alwaysAllowed: Set<string>;
  /** (WP9) tool_use ids this office refused (their tool_result is reported as `denied`) */
  deniedToolIds: Set<string>;
  mapCtx: SdkMapContext;
  stderrTail: string;
  initTimer: ReturnType<typeof setTimeout> | null;
  /** (WP9) when an otherwise unmapped SDK message was last reported as evidence */
  evidenceAt: number;
}

/* ------------------------------------ runner ------------------------------------ */

export class OfficeAgentRunner {
  private readonly sessions = new Map<AgentId, OfficeSession>();
  private readonly now: () => number;
  private readonly uuid: () => string;
  private readonly isDirectory: (p: string) => Promise<boolean>;
  private readonly home: string;
  private readonly log: (line: string) => void;
  private disposed = false;

  constructor(private readonly deps: OfficeAgentRunnerDeps) {
    this.now = deps.now ?? Date.now;
    this.uuid = deps.randomUUID ?? nodeRandomUUID;
    this.isDirectory =
      deps.isDirectory ??
      (async (p) => {
        try {
          return (await fsp.stat(p)).isDirectory();
        } catch {
          return false;
        }
      });
    this.home = deps.homeDir ?? homedir();
    this.log = deps.log ?? ((line) => console.log(`[linkage] ${line}`));
  }

  /* ------------------------------- public API ------------------------------- */

  /** Starts a new office agent. Resolves as soon as the session is launched. */
  async dispatch(raw: unknown): Promise<{ agentId: AgentId }> {
    if (this.disposed) throw codedError('BUSY', 'Agent Office is shutting down.');
    const spec = await this.validateSpec(raw);
    const running = [...this.sessions.values()].filter((s) => s.query !== null).length;
    const max = this.deps.maxSessions ?? 16;
    if (running >= max) {
      throw codedError('BUSY', `Too many office agents are running (${running}/${max}). Stop one before dispatching another.`);
    }

    const sessionId = this.uuid();
    const session: OfficeSession = {
      agentId: sessionId,
      sessionId,
      spec,
      sdkSessionId: sessionId,
      queue: null,
      query: null,
      abort: null,
      generation: 0,
      turnActive: false,
      stopped: false,
      starting: false,
      pending: new Map(),
      alwaysAllowed: new Set(),
      deniedToolIds: new Set(),
      mapCtx: {
        sessionId,
        now: this.now,
        seenUsage: new Set(),
        meta: {
          ...(spec.role ? { role: spec.role.id } : {}),
          ...(spec.displayName ? { displayName: spec.displayName } : {})
        }
      },
      stderrTail: '',
      initTimer: null,
      evidenceAt: 0
    };

    // Launch first: SDK/CLI failures reject dispatch without leaving a ghost agent behind.
    // The intro events are emitted once the query exists, before any SDK message is consumed.
    await this.startQuery(session, spec.prompt, false, [
      {
        type: 'session.meta',
        sessionStart: true,
        processRunning: true,
        origin: 'office',
        entrypoint: 'sdk-ts',
        cwd: spec.cwd,
        permissionMode: spec.permissionMode,
        ...(spec.model ? { model: spec.model } : {}),
        ...(spec.role ? { role: spec.role.id } : {}),
        ...(spec.displayName ? { displayName: spec.displayName } : {})
      },
      { type: 'user.prompt', text: spec.prompt }
    ]);
    this.sessions.set(session.agentId, session);
    this.log(`dispatched ${sessionId} (role ${spec.roleId}, mode ${spec.permissionMode}${spec.model ? `, model ${spec.model}` : ''})`);
    this.rememberDispatch(spec, session.agentId);
    try {
      this.deps.onDispatched?.({ sessionId: session.sessionId, cwd: spec.cwd, dispatchedAt: this.now() });
    } catch (err) {
      this.log(`onDispatched failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    return { agentId: session.agentId };
  }

  /** Follow-up message; restarts the session with `resume` when its query has ended. */
  async send(agentId: unknown, text: unknown): Promise<void> {
    const session = this.require(agentId);
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_PROMPT_CHARS) {
      throw codedError('INVALID_ARGS', `Message must be 1-${MAX_PROMPT_CHARS} characters.`);
    }
    if (session.starting) throw codedError('BUSY', 'The agent is still starting. Try again in a moment.');
    if (session.query && session.queue && !session.queue.isClosed) {
      this.emit(session, { type: 'user.prompt', text });
      session.queue.push(userMessage(text, session.sdkSessionId));
      session.turnActive = true;
      return;
    }
    await this.startQuery(session, text, true, [
      {
        type: 'session.meta',
        sessionStart: true,
        processRunning: true,
        origin: 'office',
        cwd: session.spec.cwd,
        permissionMode: session.spec.permissionMode,
        ...(session.spec.role ? { role: session.spec.role.id } : {}),
        ...(session.spec.displayName ? { displayName: session.spec.displayName } : {})
      },
      { type: 'user.prompt', text }
    ]);
    this.log(`resumed ${session.agentId}`);
  }

  async interrupt(agentId: unknown): Promise<void> {
    const session = this.require(agentId);
    const q = session.query;
    if (!q) return;
    try {
      await q.interrupt();
    } catch (err) {
      this.log(`interrupt ${session.agentId} failed: ${messageOf(err)}`);
    }
  }

  /**
   * End the session (docs/TRUST.md §2.2): kill the CLI first, then settle pending approvals (so
   * the CLI cannot act on a refusal), close a turn that is still open as interrupted, then end.
   */
  async stop(agentId: unknown): Promise<void> {
    const session = this.require(agentId);
    if (session.stopped && session.query === null) return;
    const turnOpen = this.turnOpen(session);
    session.stopped = true;
    session.turnActive = false;
    this.teardown(session);
    if (turnOpen) this.emit(session, { type: 'turn.end', reason: 'interrupted' });
    this.emit(session, { type: 'session.end', reason: 'stopped' });
    this.log(`stopped ${session.agentId}`);
  }

  /** Resolves a pending tool approval. */
  respond(agentId: unknown, requestId: unknown, decision: unknown): void {
    const session = this.require(agentId);
    if (typeof requestId !== 'string' || !requestId) throw codedError('INVALID_ARGS', 'requestId must be a string.');
    const d = this.validateDecision(decision);
    const pending = session.pending.get(requestId);
    if (!pending) throw codedError('NOT_FOUND', 'This approval request is no longer pending.');
    pending.settle(d);
  }

  has(agentId: AgentId): boolean {
    return this.sessions.has(agentId);
  }

  /** ids of sessions whose Claude Code process is running */
  runningIds(): AgentId[] {
    return [...this.sessions.values()].filter((s) => s.query !== null).map((s) => s.agentId);
  }

  /** Quit: deny pending approvals, close every session (no events emitted). */
  disposeAll(): void {
    this.disposed = true;
    for (const session of this.sessions.values()) {
      session.stopped = true;
      this.teardown(session);
    }
    this.sessions.clear();
  }

  /* ------------------------------- internals ------------------------------- */

  private require(agentId: unknown): OfficeSession {
    if (typeof agentId !== 'string' || !agentId || agentId.length > 200) {
      throw codedError('INVALID_ARGS', 'agentId must be a non-empty string.');
    }
    const session = this.sessions.get(agentId);
    if (session) return session;
    if (this.deps.isKnownAgent?.(agentId)) {
      throw codedError(
        'NOT_OFFICE_AGENT',
        'This agent was not dispatched from Agent Office in this run, so it cannot be messaged, interrupted or approved here.'
      );
    }
    throw codedError('NOT_FOUND', `Unknown agent: ${agentId}`);
  }

  private async validateSpec(raw: unknown): Promise<NormalizedSpec> {
    if (!isObj(raw)) throw codedError('INVALID_ARGS', 'Dispatch spec must be an object.');
    const { prompt, cwd, roleId, model, permissionMode, name } = raw;
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > MAX_PROMPT_CHARS) {
      throw codedError('INVALID_ARGS', `The task description must be 1-${MAX_PROMPT_CHARS} characters.`);
    }
    if (typeof permissionMode !== 'string' || !PERMISSION_MODES.includes(permissionMode as DispatchPermissionMode)) {
      throw codedError('INVALID_ARGS', `Unknown permission mode: ${String(permissionMode)}`);
    }
    if (typeof cwd !== 'string' || !cwd.trim() || cwd.length > 4096) {
      throw codedError('CWD_INVALID', 'A working directory is required.');
    }
    let dir = cwd.trim();
    if (dir === '~' || dir.startsWith('~/') || dir.startsWith('~\\')) dir = join(this.home, dir.slice(2));
    if (!isAbsolute(dir)) throw codedError('CWD_INVALID', `The working directory must be an absolute path: ${dir}`);
    dir = resolve(dir);
    if (!(await this.isDirectory(dir))) {
      throw codedError('CWD_INVALID', `The working directory does not exist or is not a folder: ${dir}`);
    }

    let resolvedModel: string | undefined;
    if (model !== undefined && model !== null && model !== '' && model !== 'default') {
      if (typeof model !== 'string' || !MODEL_RE.test(model)) throw codedError('INVALID_ARGS', 'Invalid model name.');
      resolvedModel = model;
    }

    const wantedRole = roleId === undefined || roleId === null || roleId === '' ? DEFAULT_ROLE_ID : roleId;
    if (typeof wantedRole !== 'string' || wantedRole.length > 64) throw codedError('INVALID_ARGS', 'Invalid role.');
    const role = getRole(wantedRole);

    let displayName: string | undefined;
    if (name !== undefined && name !== null) {
      if (typeof name !== 'string') throw codedError('INVALID_ARGS', 'Agent name must be a string.');
      const trimmed = name.replace(/\s+/g, ' ').trim().slice(0, 24);
      if (trimmed) displayName = trimmed;
    }

    return {
      prompt,
      cwd: dir,
      roleId: wantedRole,
      ...(role ? { role } : {}),
      ...(resolvedModel ? { model: resolvedModel } : {}),
      permissionMode: permissionMode as DispatchPermissionMode,
      ...(displayName ? { displayName } : {})
    };
  }

  private validateDecision(decision: unknown): ApprovalDecision {
    if (isObj(decision) && decision.behavior === 'allow') {
      return { behavior: 'allow', ...(decision.always === true ? { always: true } : {}) };
    }
    if (isObj(decision) && decision.behavior === 'deny') {
      const message = typeof decision.message === 'string' ? decision.message.trim().slice(0, 2000) : '';
      return { behavior: 'deny', ...(message ? { message } : {}) };
    }
    throw codedError('INVALID_ARGS', 'Decision must be { behavior: "allow" | "deny" }.');
  }

  private async startQuery(
    session: OfficeSession,
    prompt: string,
    resume: boolean,
    intro: NormalizedEventBody[]
  ): Promise<void> {
    session.starting = true;
    try {
      let sdk: SdkModule;
      try {
        sdk = await this.deps.loadSdk();
        if (typeof sdk?.query !== 'function') throw new Error('the module has no query() export');
      } catch (err) {
        throw hasCode(err) ? err : codedError('SDK_LOAD_FAILED', `Could not load the Claude Agent SDK: ${messageOf(err)}`);
      }

      const collect = (chunk: string): void => {
        session.stderrTail = (session.stderrTail + chunk).slice(-STDERR_KEEP);
      };
      let launch: LaunchOptions;
      try {
        launch = await this.deps.resolveLaunch({ onStderr: collect });
      } catch (err) {
        throw hasCode(err) ? err : codedError('CLI_NOT_FOUND', messageOf(err));
      }
      if (this.disposed) throw codedError('BUSY', 'Agent Office is shutting down.');

      const spec = session.spec;
      const abort = new AbortController();
      const queue = new AsyncQueue<SDKUserMessage>();
      const options: Options = {
        cwd: spec.cwd,
        ...(spec.model ? { model: spec.model } : {}),
        permissionMode: spec.permissionMode,
        ...(spec.permissionMode === 'bypassPermissions' ? { allowDangerouslySkipPermissions: true } : {}),
        canUseTool: (toolName, input, opts) => this.canUseTool(session, toolName, input, opts),
        settingSources: ['user', 'project', 'local'],
        systemPrompt: {
          type: 'preset',
          preset: 'claude_code',
          ...(spec.role ? { append: spec.role.systemPromptAppend } : {})
        },
        abortController: abort,
        ...(resume ? { resume: session.sdkSessionId } : { sessionId: session.sessionId }),
        stderr: collect,
        ...launch
      };

      let q: RunnerQuery;
      try {
        q = sdk.query({ prompt: queue, options });
      } catch (err) {
        const msg = messageOf(err);
        if (/not found|ENOENT/i.test(msg)) throw codedError('CLI_NOT_FOUND', msg);
        throw codedError('DISPATCH_FAILED', msg);
      }

      session.generation += 1;
      session.queue = queue;
      session.query = q;
      session.abort = abort;
      session.stderrTail = '';
      session.turnActive = true;
      session.stopped = false;
      for (const body of intro) this.emit(session, body);
      queue.push(userMessage(prompt, session.sdkSessionId));
      this.armInitTimer(session, session.generation);
      void this.consume(session, q, session.generation);
    } finally {
      session.starting = false;
    }
  }

  private armInitTimer(session: OfficeSession, gen: number): void {
    this.clearInitTimer(session);
    const ms = this.deps.initTimeoutMs ?? 30_000;
    session.initTimer = setTimeout(() => {
      session.initTimer = null;
      if (session.generation !== gen || !session.query) return;
      this.log(`session ${session.agentId}: no response from Claude Code within ${ms}ms`);
      const tail = session.stderrTail.trim();
      this.emit(session, {
        type: 'turn.end',
        reason: 'error',
        error: clipText(`Claude Code did not respond within ${Math.round(ms / 1000)}s.${tail ? ` ${tail}` : ''}`, 500)
      });
      session.turnActive = false;
      this.teardown(session);
    }, ms);
    (session.initTimer as { unref?: () => void }).unref?.();
  }

  private clearInitTimer(session: OfficeSession): void {
    if (session.initTimer) clearTimeout(session.initTimer);
    session.initTimer = null;
  }

  private async consume(session: OfficeSession, q: RunnerQuery, gen: number): Promise<void> {
    let failure: string | undefined;
    try {
      for await (const msg of q) {
        if (session.generation !== gen) break;
        this.clearInitTimer(session);
        this.onMessage(session, msg);
      }
    } catch (err) {
      if (session.generation === gen && !session.stopped) failure = messageOf(err);
    }
    if (session.generation !== gen) return;
    // The query ended on its own (process exit, error, or input closed).
    this.clearInitTimer(session);
    const hadTurn = this.turnOpen(session);
    this.teardown(session);
    if (failure !== undefined || hadTurn) {
      const tail = session.stderrTail.trim();
      const detail = failure ?? 'Claude Code exited before finishing the turn.';
      this.log(`session ${session.agentId} ended: ${detail}`);
      this.emit(session, {
        type: 'turn.end',
        reason: 'error',
        error: clipText(tail && !detail.includes(tail) ? `${detail} ${tail}` : detail, 500)
      });
    }
  }

  private onMessage(session: OfficeSession, msg: SDKMessage): void {
    const m = msg as unknown as Record<string, unknown>;
    if (m.type === 'system' && m.subtype === 'init' && typeof m.session_id === 'string' && m.session_id) {
      if (m.session_id !== session.sdkSessionId) {
        this.log(`session ${session.agentId}: CLI reports session id ${m.session_id}`);
        session.sdkSessionId = m.session_id;
      }
    }
    if (m.type === 'result') session.turnActive = false;
    const events = mapSdkMessage(msg, session.mapCtx);
    // (WP9) a turn the CLI starts by itself (no prompt from this office) is a turn too
    for (const e of events) {
      if (e.type === 'turn.end') session.turnActive = false;
      else if (TURN_ACTIVITY.has(e.type)) session.turnActive = true;
    }
    // (WP9) a tool this office refused never ran, whatever message the denial carried
    for (const e of events) {
      if (e.type === 'tool.end' && session.deniedToolIds.delete(e.toolUseId)) {
        e.denied = true;
        e.isError = true;
      }
    }
    if (events.length) this.deps.sink.emitMany(events);
    else this.reportEvidence(session);
  }

  /**
   * (WP9) TRUST §2.3: any SDK message of a dispatched agent is evidence that it is alive, also the
   * ones with nothing to show (thinking_tokens, task_progress, hook_progress, other system
   * subtypes, stream events). They are reported as a bare heartbeat on the session — no feed, no
   * turn, no activity — at most once per second.
   */
  private reportEvidence(session: OfficeSession): void {
    const now = this.now();
    if (now - session.evidenceAt < EVIDENCE_MIN_INTERVAL_MS) return;
    session.evidenceAt = now;
    this.emit(session, { type: 'heartbeat' });
  }

  /** a turn is open: one this runner started or saw starting, or one the registry still sees */
  private turnOpen(session: OfficeSession): boolean {
    if (session.turnActive) return true;
    try {
      return this.deps.turnOpen?.(session.agentId) === true;
    } catch {
      return false;
    }
  }

  /**
   * Close input, abort the process, then settle approvals (TRUST.md §1: settling first let the CLI
   * receive the refusal and start a new turn before it was killed). Safe to call repeatedly.
   */
  private teardown(session: OfficeSession): void {
    this.clearInitTimer(session);
    session.generation += 1;
    const { queue, query, abort } = session;
    session.queue = null;
    session.query = null;
    session.abort = null;
    queue?.close();
    try {
      abort?.abort();
    } catch {
      /* ignore */
    }
    try {
      query?.close();
    } catch {
      /* ignore */
    }
    for (const [id, p] of [...session.pending]) {
      session.pending.delete(id);
      p.settle(null);
    }
    // (WP9) the office knows its own process is gone: "unconfirmed" must not claim it still runs
    if (query && !this.disposed) this.emit(session, { type: 'session.meta', processRunning: false });
  }

  private async canUseTool(
    session: OfficeSession,
    toolName: string,
    input: Record<string, unknown>,
    opts: { signal: AbortSignal; suggestions?: PermissionUpdate[]; toolUseID: string; title?: string; decisionReason?: string; agentID?: string }
  ): Promise<PermissionResult> {
    if (session.alwaysAllowed.has(toolName)) {
      return { behavior: 'allow', updatedInput: input, toolUseID: opts.toolUseID, decisionClassification: 'user_permanent' };
    }
    if (opts.signal.aborted || session.stopped) {
      this.rememberDenied(session, opts.toolUseID);
      return { behavior: 'deny', message: 'The request was cancelled.', interrupt: true, toolUseID: opts.toolUseID };
    }

    const requestId = this.uuid();
    const approval: ApprovalRequest = {
      requestId,
      toolName,
      summary: approvalSummary(toolName, input),
      input: truncateForTransport(input),
      createdAt: this.now()
    };
    const ref: AgentRef = opts.agentID
      ? { sessionId: session.sessionId, subagentId: opts.agentID }
      : { sessionId: session.sessionId };
    const message = (opts.title ?? opts.decisionReason)?.trim();
    // The approval always lives on the office (main) agent: only it can be approved in the UI.
    this.emit(session, {
      type: 'waiting',
      reason: toolName === 'AskUserQuestion' ? 'question' : 'permission',
      certain: true,
      approval,
      ...(message ? { message: clipText(message, 300) } : {})
    });
    if (ref.subagentId) this.emitRef(ref, { type: 'heartbeat' });

    const decision = await new Promise<ApprovalDecision | null>((settle) => {
      const onAbort = (): void => {
        session.pending.delete(requestId);
        settle(null);
      };
      opts.signal.addEventListener('abort', onAbort, { once: true });
      session.pending.set(requestId, {
        toolName,
        settle: (d) => {
          opts.signal.removeEventListener('abort', onAbort);
          session.pending.delete(requestId);
          settle(d);
        }
      });
    });

    if (!session.stopped && !this.disposed) this.emit(session, { type: 'waiting.cleared' });

    if (!decision || decision.behavior === 'deny') this.rememberDenied(session, opts.toolUseID);
    if (!decision) {
      // cancelled (stop / abort): if the CLI still hears this, it must stop the turn, not go on
      return { behavior: 'deny', message: 'The request was cancelled.', interrupt: true, toolUseID: opts.toolUseID };
    }
    if (decision.behavior === 'allow') {
      const always = decision.always === true;
      if (always) session.alwaysAllowed.add(toolName);
      const updatedPermissions =
        always && opts.suggestions?.length
          ? opts.suggestions.map((s): PermissionUpdate => ({ ...s, destination: 'session' }))
          : undefined;
      return {
        behavior: 'allow',
        updatedInput: input,
        ...(updatedPermissions ? { updatedPermissions } : {}),
        toolUseID: opts.toolUseID,
        decisionClassification: always ? 'user_permanent' : 'user_temporary'
      };
    }
    return {
      behavior: 'deny',
      message: decision.message || 'The user denied this action in Agent Office.',
      toolUseID: opts.toolUseID,
      decisionClassification: 'user_reject'
    };
  }

  private rememberDenied(session: OfficeSession, toolUseId: string | undefined): void {
    if (!toolUseId) return;
    session.deniedToolIds.add(toolUseId);
    if (session.deniedToolIds.size > 200) {
      const first = session.deniedToolIds.values().next();
      if (!first.done) session.deniedToolIds.delete(first.value);
    }
  }

  private emit(session: OfficeSession, body: NormalizedEventBody): void {
    this.emitRef({ sessionId: session.sessionId }, body);
  }

  private emitRef(ref: AgentRef, body: NormalizedEventBody): void {
    const event = { ref, at: this.now(), source: 'sdk', ...body } as NormalizedEvent;
    try {
      this.deps.sink.emit(event);
    } catch (err) {
      this.log(`event sink failed: ${messageOf(err)}`);
    }
  }

  private rememberDispatch(spec: NormalizedSpec, agentId: AgentId): void {
    try {
      const prev = this.deps.settings.get().dispatch;
      const recentCwds = [spec.cwd, ...prev.recentCwds.filter((c) => c !== spec.cwd)].slice(0, 5);
      this.deps.settings.update({
        dispatch: {
          recentCwds,
          roleId: spec.roleId,
          model: spec.model ?? 'default',
          permissionMode: spec.permissionMode
        },
        ...(spec.displayName ? { nicknames: { [agentId]: spec.displayName } } : {})
      });
    } catch (err) {
      this.log(`could not remember dispatch settings: ${messageOf(err)}`);
    }
  }
}

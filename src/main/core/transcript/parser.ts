/**
 * Claude Code transcript (jsonl) line parser -> NormalizedEvent[].
 *
 * Pure (no IO). One ParseContext per file keeps the small amount of state needed to
 * emit `session.meta` only when values change, dedupe `turn.end` per message id and
 * count malformed lines. `parseLine` never throws.
 *
 * Format facts (verified on Claude Code 2.1.347): see docs/tasks/WP1.md and DESIGN §5.3.
 */
import type { AgentRef, NormalizedEvent, NormalizedEventBody, SourceKind, TurnEndReason } from '@shared/events';
import { isDeniedToolResult, isInterruptedToolResult } from '@shared/tools';
import type { TodoItem, TokenUsage } from '@shared/types';
import { classifyPrompt, isContextBlock, type PromptKind, type PromptSignal } from './promptKind';

export interface ParseOptions {
  /** default 'transcript' */
  source?: SourceKind;
  /** config dir the file lives in (copied to every event) */
  configDir?: string;
  /** mark every produced event as historical (initial load) */
  historical?: boolean;
  /** timestamp used for records without one before any timestamped record was seen */
  fallbackAt?: number;
}

interface MetaState {
  cwd?: string;
  gitBranch?: string;
  model?: string;
  version?: string;
  entrypoint?: string;
  permissionMode?: string;
  title?: string;
  /** 3 = custom-title, 2 = ai-title, 1 = summary */
  titlePriority: number;
  firstPrompt?: string;
}

export interface ParseContext {
  readonly ref: AgentRef;
  opts: ParseOptions;
  meta: MetaState;
  /** message ids for which a turn.end was emitted */
  endedMessageIds: Set<string>;
  /** turn.end deferred until the rest of the message's blocks have been seen */
  pendingEnd?: { messageId: string; reason: TurnEndReason; at: number };
  /** epoch ms of the last timestamped record */
  lastAt?: number;
  /** diagnostics */
  lines: number;
  malformed: number;
  ignored: number;
  /** records of a type this parser does not know (a subset of `ignored`) */
  unknown: number;
  /** (v0.3.0) user records that were not the person asking, by kind (docs/STATE-TABLE.md §4) */
  nonHumanPrompts: number;
  /**
   * (v0.3.0) of those, prompts from a source we do not recognise: a signal not understood, like
   * an unknown record type (docs/STATE-TABLE.md §4 row unknown)
   */
  unknownPrompts: number;
  /**
   * (v0.3.0) `progress` records of a running tool (its output so far, not a hook's): the session
   * moved on past any permission prompt for it (docs/STATE-TABLE.md row `progress`)
   */
  toolProgress: number;
}

export function createParseContext(ref: AgentRef, opts: ParseOptions = {}): ParseContext {
  return {
    ref: { ...ref },
    opts: { ...opts },
    meta: { titlePriority: 0 },
    endedMessageIds: new Set(),
    lines: 0,
    malformed: 0,
    ignored: 0,
    unknown: 0,
    nonHumanPrompts: 0,
    unknownPrompts: 0,
    toolProgress: 0
  };
}

/* ------------------------------------------------------------------------------------ */

type Rec = Record<string, unknown>;

const INTERRUPT_PREFIX = '[Request interrupted by user';
/**
 * Record types written by Claude Code that carry nothing to show (2.1.x). Any other type is a
 * signal this parser does not understand (docs/STATE-TABLE.md row `unknown`).
 */
const QUIET_TYPES = new Set([
  'last-prompt',
  'queue-operation',
  'tools-used',
  'data-flow-records',
  'api-request-route',
  'atis-latch',
  'file-history-snapshot',
  'progress',
  'pr-link',
  'agent-name',
  'agent-setting',
  'tag',
  'mode'
]);
const PREVIEW_MAX = 200;

function isRec(v: unknown): v is Rec {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
}

function parseTime(v: unknown): number | undefined {
  if (typeof v === 'string') {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : undefined;
  }
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  return undefined;
}

function oneLine(s: string, n: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

/** max chars of thinking text carried by an `assistant.thinking` event */
export const THINKING_TEXT_MAX = 1000;

/**
 * Readable text of a `thinking` content block (`block.thinking`), whitespace collapsed,
 * <= THINKING_TEXT_MAX chars. `undefined` for redacted / omitted / empty thinking, and for
 * placeholder content made only of dots / ellipses (never show a bare "…" as a thought).
 */
export function thinkingText(block: unknown): string | undefined {
  if (!isRec(block) || block.type !== 'thinking' || typeof block.thinking !== 'string') return undefined;
  const t = block.thinking.replace(/\s+/g, ' ').trim();
  if (!t || /^[.…·\s]+$/.test(t)) return undefined;
  return oneLine(t, THINKING_TEXT_MAX);
}

/** Text the user typed (as opposed to harness-generated content), judged by the text alone. */
export function isRealPromptText(text: string): boolean {
  return classifyPrompt({ via: 'transcript', text }) === 'human';
}

/** Short preview of a tool_result content (string | blocks), <= 200 chars. */
export function toolResultPreview(content: unknown): string {
  if (typeof content === 'string') return oneLine(content, PREVIEW_MAX);
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const b of content) {
      if (!isRec(b)) continue;
      if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text);
      else if (b.type === 'image') parts.push('[image]');
      else if (b.type === 'tool_reference' && typeof b.tool_name === 'string') parts.push(`[${b.tool_name}]`);
      if (parts.join(' ').length > PREVIEW_MAX * 2) break;
    }
    return oneLine(parts.join(' '), PREVIEW_MAX);
  }
  return '';
}

function toUsage(u: unknown): TokenUsage | undefined {
  if (!isRec(u)) return undefined;
  const usage: TokenUsage = {
    input: num(u.input_tokens),
    output: num(u.output_tokens),
    cacheRead: num(u.cache_read_input_tokens),
    cacheWrite: num(u.cache_creation_input_tokens)
  };
  return usage.input + usage.output + usage.cacheRead + usage.cacheWrite > 0 ? usage : undefined;
}

function toTodos(input: unknown): TodoItem[] | undefined {
  if (!isRec(input) || !Array.isArray(input.todos)) return undefined;
  const out: TodoItem[] = [];
  for (const t of input.todos) {
    if (!isRec(t) || typeof t.content !== 'string') continue;
    const status = t.status === 'in_progress' || t.status === 'completed' ? t.status : 'pending';
    const item: TodoItem = { content: t.content, status };
    if (typeof t.activeForm === 'string' && t.activeForm) item.activeForm = t.activeForm;
    out.push(item);
  }
  return out;
}

function stopReasonToTurnEnd(r: unknown): TurnEndReason | undefined {
  switch (r) {
    case 'end_turn':
    case 'stop_sequence':
      return 'end_turn';
    case 'max_tokens':
    case 'model_context_window_exceeded':
      return 'max_tokens';
    case 'refusal':
      return 'other';
    default:
      return undefined;
  }
}

/* ------------------------------------------------------------------------------------ */

class Emitter {
  readonly out: NormalizedEvent[] = [];
  constructor(
    private readonly ctx: ParseContext,
    private readonly at: number
  ) {}
  push(body: NormalizedEventBody, at = this.at): void {
    const o = this.ctx.opts;
    const e = { ...body, ref: { ...this.ctx.ref }, at, source: o.source ?? 'transcript' } as NormalizedEvent;
    if (o.historical) e.historical = true;
    if (o.configDir) e.configDir = o.configDir;
    this.out.push(e);
  }
}

/** Emit a deferred turn.end (e.g. at the end of a read when no more blocks follow). */
export function flushPending(ctx: ParseContext): NormalizedEvent[] {
  const p = ctx.pendingEnd;
  if (!p) return [];
  ctx.pendingEnd = undefined;
  const em = new Emitter(ctx, p.at);
  if (!ctx.endedMessageIds.has(p.messageId)) {
    rememberEnded(ctx, p.messageId);
    em.push({ type: 'turn.end', reason: p.reason });
  }
  return em.out;
}

function rememberEnded(ctx: ParseContext, id: string): void {
  ctx.endedMessageIds.add(id);
  if (ctx.endedMessageIds.size > 500) {
    const first = ctx.endedMessageIds.values().next();
    if (!first.done) ctx.endedMessageIds.delete(first.value);
  }
}

/** Parse one jsonl line. Never throws; unknown record types yield []. */
export function parseLine(line: string, ctx: ParseContext): NormalizedEvent[] {
  try {
    return parseLineUnsafe(line, ctx);
  } catch {
    ctx.malformed++;
    return [];
  }
}

function parseLineUnsafe(line: string, ctx: ParseContext): NormalizedEvent[] {
  const trimmed = line.trim();
  if (!trimmed) return [];
  ctx.lines++;
  let rec: unknown;
  try {
    rec = JSON.parse(trimmed);
  } catch {
    ctx.malformed++;
    return [];
  }
  if (!isRec(rec) || typeof rec.type !== 'string') {
    ctx.malformed++;
    return [];
  }

  const ts = parseTime(rec.timestamp);
  if (ts !== undefined) ctx.lastAt = ts;
  const at = ts ?? ctx.lastAt ?? ctx.opts.fallbackAt ?? Date.now();

  const pre: NormalizedEvent[] = [];
  // A deferred turn.end is flushed by the next conversation record that isn't part of the
  // same message (attachments / metadata records may be interleaved and don't flush).
  if (ctx.pendingEnd) {
    const msg = isRec(rec.message) ? rec.message : undefined;
    const sameMessage = rec.type === 'assistant' && msg && msg.id === ctx.pendingEnd.messageId;
    if (!sameMessage && (rec.type === 'user' || rec.type === 'assistant' || rec.type === 'system')) {
      pre.push(...flushPending(ctx));
    }
  }

  const em = new Emitter(ctx, at);
  switch (rec.type) {
    case 'user':
      metaFromRecord(rec, ctx, em);
      parseUser(rec, ctx, em, at);
      break;
    case 'assistant':
      metaFromRecord(rec, ctx, em);
      parseAssistant(rec, ctx, em, at);
      break;
    case 'system':
      metaFromRecord(rec, ctx, em);
      parseSystem(rec, ctx, em);
      break;
    case 'attachment':
      parseAttachment(rec, ctx, em);
      break;
    case 'ai-title':
      setTitle(ctx, em, str(rec.aiTitle), 2);
      break;
    case 'custom-title':
      setTitle(ctx, em, str(rec.customTitle) ?? str(rec.title), 3);
      break;
    case 'summary':
      setTitle(ctx, em, str(rec.summary), 1);
      break;
    default:
      // last-prompt, queue-operation, tools-used, data-flow-records, api-request-route,
      // atis-latch, file-history-snapshot, progress, ... -> no semantic content
      ctx.ignored++;
      if (!QUIET_TYPES.has(rec.type)) ctx.unknown++;
      else if (rec.type === 'progress' && isToolProgress(rec)) ctx.toolProgress++;
      break;
  }
  return pre.length ? [...pre, ...em.out] : em.out;
}

/** Diagnostics counters before reading a batch of lines (see `growthSignal`). */
export interface LineCounts {
  lines: number;
  malformed: number;
  unknown: number;
  unknownPrompts: number;
  toolProgress: number;
}

export function lineCounts(ctx: ParseContext): LineCounts {
  return { lines: ctx.lines, malformed: ctx.malformed, unknown: ctx.unknown, unknownPrompts: ctx.unknownPrompts, toolProgress: ctx.toolProgress };
}

/**
 * (v0.3.0) What growth of the file that produced no event says (docs/STATE-TABLE.md rows `alive`,
 * `progress` and `unknown`): 'progress' when a running tool reported output (it is past any
 * permission prompt), 'unknown' when every new line was unreadable, of a record type we do not
 * know or a prompt from a source we do not recognise, else 'alive' (known records without content, user records that were not the person
 * asking).
 */
export function growthSignal(ctx: ParseContext, before: LineCounts): 'alive' | 'unknown' | 'progress' {
  if (ctx.toolProgress > before.toolProgress) return 'progress';
  const lines = ctx.lines - before.lines;
  const notUnderstood = ctx.malformed - before.malformed + (ctx.unknown - before.unknown) + (ctx.unknownPrompts - before.unknownPrompts);
  return lines > 0 && notUnderstood >= lines ? 'unknown' : 'alive';
}

/**
 * A `progress` record written while a tool runs (command output, a sub-agent's or MCP server's
 * progress). Hook progress is left out: a PreToolUse hook runs before the permission prompt.
 */
function isToolProgress(rec: Rec): boolean {
  const data = isRec(rec.data) ? rec.data : undefined;
  const kind = data ? str(data.type) : undefined;
  return kind === undefined || !kind.startsWith('hook');
}

/* ------------------------------------------------------------------------------------ */

function setTitle(ctx: ParseContext, em: Emitter, title: string | undefined, priority: number): void {
  if (!title) return;
  const t = title.trim().slice(0, 200);
  if (!t) return;
  if (priority < ctx.meta.titlePriority) return;
  ctx.meta.titlePriority = priority;
  if (ctx.meta.title === t) return;
  ctx.meta.title = t;
  em.push({ type: 'session.meta', title: t });
}

/** Common fields -> session.meta when any of them changed. */
function metaFromRecord(rec: Rec, ctx: ParseContext, em: Emitter): void {
  const m = ctx.meta;
  const body: Extract<NormalizedEventBody, { type: 'session.meta' }> = { type: 'session.meta' };
  let changed = false;
  const cwd = str(rec.cwd);
  if (cwd && cwd !== m.cwd) {
    m.cwd = cwd;
    body.cwd = cwd;
    changed = true;
  }
  if (typeof rec.gitBranch === 'string' && rec.gitBranch !== m.gitBranch) {
    m.gitBranch = rec.gitBranch;
    body.gitBranch = rec.gitBranch;
    changed = true;
  }
  const version = str(rec.version);
  if (version && version !== m.version) {
    m.version = version;
    body.version = version;
    changed = true;
  }
  const entrypoint = str(rec.entrypoint);
  if (entrypoint && entrypoint !== m.entrypoint) {
    m.entrypoint = entrypoint;
    body.entrypoint = entrypoint;
    changed = true;
  }
  const pm = str(rec.permissionMode);
  if (pm && pm !== m.permissionMode) {
    m.permissionMode = pm;
    body.permissionMode = pm;
    changed = true;
  }
  if (rec.type === 'assistant' && isRec(rec.message)) {
    const model = str(rec.message.model);
    // '<synthetic>' marks harness-generated messages (API errors, interrupts)
    if (model && model !== '<synthetic>' && model !== m.model) {
      m.model = model;
      body.model = model;
      changed = true;
    }
  }
  if (changed) em.push(body);
}

/** What a user record says about where its text came from (see promptKind.ts). */
function promptSignalOf(rec: Rec, ctx: ParseContext, text: string, withToolResult: boolean): PromptSignal {
  const sig: PromptSignal = { via: 'transcript', text };
  if (ctx.ref.subagentId) sig.inSubagentFile = true;
  if (rec.isMeta === true) sig.isMeta = true;
  if (rec.isCompactSummary === true) sig.isCompactSummary = true;
  if (rec.isVisibleInTranscriptOnly === true) sig.isVisibleInTranscriptOnly = true;
  if (rec.isSidechain === true) sig.isSidechain = true;
  if (withToolResult) sig.withToolResult = true;
  const sourceTool = str(rec.sourceToolUseID);
  if (sourceTool) sig.sourceToolUseId = sourceTool;
  const origin = isRec(rec.origin) ? str(rec.origin.kind) : str(rec.origin);
  if (origin) sig.originKind = origin;
  const turnOrigin = str(rec.turnOrigin);
  if (turnOrigin) sig.turnOrigin = turnOrigin;
  const promptSource = str(rec.promptSource);
  if (promptSource) sig.promptSource = promptSource;
  return sig;
}

function parseUser(rec: Rec, ctx: ParseContext, em: Emitter, at: number): void {
  const msg = isRec(rec.message) ? rec.message : undefined;
  if (!msg) return;
  const content = msg.content;

  if (typeof content === 'string') {
    handleUserText([content], rec, ctx, em, false);
  } else if (Array.isArray(content)) {
    const texts: string[] = [];
    let withToolResult = false;
    for (const b of content) {
      if (!isRec(b)) continue;
      if (b.type === 'tool_result') {
        withToolResult = true;
        const id = str(b.tool_use_id);
        if (!id) continue;
        const preview = toolResultPreview(b.content);
        const body: Extract<NormalizedEventBody, { type: 'tool.end' }> = {
          type: 'tool.end',
          toolUseId: id,
          isError: b.is_error === true
        };
        if (preview) body.preview = preview;
        if (body.isError && isDeniedToolResult(preview)) body.denied = true;
        else if (body.isError && isInterruptedToolResult(preview)) body.interrupted = true;
        em.push(body);
      } else if (b.type === 'text' && typeof b.text === 'string') {
        texts.push(b.text);
      }
    }
    if (texts.length) handleUserText(texts, rec, ctx, em, withToolResult);
  }
  // Some tools end the turn without a final assistant message (e.g. a subagent's hand-back).
  if (rec.toolEndsTurn === true) {
    const id = str(rec.uuid) ?? `${at}`;
    if (!ctx.endedMessageIds.has(id)) {
      rememberEnded(ctx, id);
      em.push({ type: 'turn.end', reason: 'end_turn' });
    }
  }
}

/**
 * The text blocks of one user record: an interruption ends the turn; the rest is one prompt (a
 * record is one message, however many blocks it has) when — and only when — the person typed it
 * (docs/STATE-TABLE.md §4). A subagent's task is kept as its first prompt (what it was asked).
 */
function handleUserText(texts: string[], rec: Rec, ctx: ParseContext, em: Emitter, withToolResult: boolean): void {
  const parts: string[] = [];
  for (const text of texts) {
    if (text.trimStart().startsWith(INTERRUPT_PREFIX)) {
      ctx.pendingEnd = undefined;
      em.push({ type: 'turn.end', reason: 'interrupted' });
      continue;
    }
    if (text.trim()) parts.push(text.trim());
  }
  if (!parts.length) return;
  // (v0.3.0) context blocks around the typed text (IDE open file / selection, reminders) are not
  // what the person asked: the prompt is the rest; a record of context blocks only is no prompt
  const typed = parts.filter((p) => !isContextBlock(p));
  if (!typed.length) {
    ctx.nonHumanPrompts++;
    return;
  }
  const prompt = typed.join('\n\n');
  const kind: PromptKind = classifyPrompt(promptSignalOf(rec, ctx, prompt, withToolResult));
  if (kind === 'sidechain' && ctx.ref.subagentId && !ctx.meta.firstPrompt) {
    ctx.meta.firstPrompt = prompt.slice(0, 500);
    em.push({ type: 'session.meta', firstPrompt: ctx.meta.firstPrompt });
  }
  if (kind !== 'human') {
    ctx.nonHumanPrompts++;
    if (kind === 'unknown') ctx.unknownPrompts++;
    return;
  }
  if (!ctx.meta.firstPrompt) {
    ctx.meta.firstPrompt = prompt.slice(0, 500);
    em.push({ type: 'session.meta', firstPrompt: ctx.meta.firstPrompt });
  }
  em.push({ type: 'user.prompt', text: prompt });
}

function parseAssistant(rec: Rec, ctx: ParseContext, em: Emitter, at: number): void {
  const msg = isRec(rec.message) ? rec.message : undefined;
  if (!msg) return;
  const messageId = str(msg.id) ?? str(rec.uuid) ?? `${at}`;
  const content = Array.isArray(msg.content) ? msg.content : typeof msg.content === 'string' ? [{ type: 'text', text: msg.content }] : [];

  const synthetic = msg.model === '<synthetic>';
  // API errors are written as synthetic assistant messages
  if (rec.isApiErrorMessage === true || (synthetic && /^API Error/i.test(firstText(content)))) {
    const text = content
      .map((b) => (isRec(b) && typeof b.text === 'string' ? b.text : ''))
      .join(' ')
      .trim();
    ctx.pendingEnd = undefined;
    if (!ctx.endedMessageIds.has(messageId)) {
      rememberEnded(ctx, messageId);
      em.push({ type: 'turn.end', reason: 'error', error: oneLine(text || 'API Error', 300) });
    }
    return;
  }
  // other harness-generated messages ("No response requested.", interrupts) aren't model output
  if (synthetic) {
    if (firstText(content).startsWith(INTERRUPT_PREFIX) && !ctx.endedMessageIds.has(messageId)) {
      rememberEnded(ctx, messageId);
      ctx.pendingEnd = undefined;
      em.push({ type: 'turn.end', reason: 'interrupted' });
    }
    return;
  }
  // a late block of a message whose turn.end was already emitted: re-close the turn after it
  const alreadyEnded = ctx.endedMessageIds.has(messageId);

  let sawText = false;
  let sawTool = false;
  let sawThinking = false;
  for (const b of content) {
    if (!isRec(b)) continue;
    switch (b.type) {
      case 'thinking':
      case 'redacted_thinking': {
        sawThinking = true;
        const text = thinkingText(b);
        em.push(text ? { type: 'assistant.thinking', text } : { type: 'assistant.thinking' });
        break;
      }
      case 'text': {
        const text = typeof b.text === 'string' ? b.text.trim() : '';
        if (text) {
          sawText = true;
          em.push({ type: 'assistant.text', text });
        }
        break;
      }
      case 'tool_use':
      case 'server_tool_use': {
        const id = str(b.id);
        const name = str(b.name);
        if (!id || !name) break;
        sawTool = true;
        em.push({ type: 'tool.start', toolUseId: id, name, input: b.input ?? {} });
        if (name === 'TodoWrite') {
          const todos = toTodos(b.input);
          if (todos) em.push({ type: 'todos', todos });
        }
        break;
      }
      default:
        // server tool results (web_search_tool_result, ...) live in the assistant message
        if (typeof b.type === 'string' && b.type.endsWith('_tool_result') && str(b.tool_use_id)) {
          em.push({ type: 'tool.end', toolUseId: b.tool_use_id as string, isError: false });
        }
        break;
    }
  }

  const usage = toUsage(msg.usage);
  if (usage) {
    const body: Extract<NormalizedEventBody, { type: 'usage' }> = { type: 'usage', messageId, usage };
    const model = str(msg.model);
    if (model && model !== '<synthetic>') body.model = model;
    em.push(body);
  }

  const reason = stopReasonToTurnEnd(msg.stop_reason);
  if (reason && alreadyEnded && (sawText || sawThinking)) {
    em.push({ type: 'turn.end', reason });
  } else if (reason && !alreadyEnded) {
    if (sawText || sawTool || (!sawThinking && content.length === 0)) {
      ctx.pendingEnd = undefined;
      rememberEnded(ctx, messageId);
      em.push({ type: 'turn.end', reason });
    } else {
      // e.g. a thinking line of an end_turn message: the text block follows on the next line
      ctx.pendingEnd = { messageId, reason, at };
    }
  }
}

function firstText(content: unknown[]): string {
  for (const b of content) if (isRec(b) && typeof b.text === 'string') return b.text.trimStart();
  return '';
}

function parseSystem(rec: Rec, ctx: ParseContext, em: Emitter): void {
  switch (rec.subtype) {
    case 'api_error':
      // retry notice while the request is retried: proves liveness
      em.push({ type: 'heartbeat' });
      break;
    case 'compact_boundary':
      em.push({ type: 'heartbeat' });
      break;
    case 'turn_duration': {
      // older versions mark the end of each turn this way (idempotent in the registry)
      ctx.pendingEnd = undefined;
      em.push({ type: 'turn.end', reason: 'end_turn' });
      break;
    }
    default:
      // local_command, stop_hook_summary, informational, ... -> no semantic content
      ctx.ignored++;
      break;
  }
}

function parseAttachment(rec: Rec, ctx: ParseContext, em: Emitter): void {
  const a = isRec(rec.attachment) ? rec.attachment : undefined;
  if (!a) {
    ctx.ignored++;
    return;
  }
  // A prompt queued while the agent was busy is delivered as an attachment.
  if (a.type === 'queued_command' && typeof a.prompt === 'string') {
    const sig: PromptSignal = { via: 'queued', text: a.prompt };
    if (a.isMeta === true || rec.isMeta === true) sig.isMeta = true;
    if (typeof a.commandMode === 'string') sig.commandMode = a.commandMode;
    if (rec.isSidechain === true) sig.isSidechain = true;
    if (ctx.ref.subagentId) sig.inSubagentFile = true;
    const kind = classifyPrompt(sig);
    if (kind === 'human') {
      em.push({ type: 'user.prompt', text: a.prompt.trim() });
      return;
    }
    ctx.nonHumanPrompts++;
    if (kind === 'unknown') ctx.unknownPrompts++;
  }
  ctx.ignored++;
}

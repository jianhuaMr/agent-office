/**
 * Pure mapping: Agent SDK messages (`SDKMessage`, see sdk.d.ts) → `NormalizedEvent`s with
 * `source: 'sdk'`. Parsed defensively from `unknown` so CLI/SDK version drift never throws.
 *
 *   system/init                   → session.meta (origin 'office', role, displayName, cwd, model, permissionMode, version)
 *   assistant content blocks      → assistant.thinking (+ thinking text) / assistant.text / tool.start (+ todos for TodoWrite)
 *   assistant message usage       → usage (deduped by message id)
 *   user tool_result blocks       → tool.end
 *   result                        → turn.end ('result' | 'interrupted' | 'error' with message)
 *   system/session_state_changed  → assistant.thinking when a turn starts from idle, else heartbeat
 *   status / tool_progress / ...  → heartbeat
 * Subagent traffic (parent_tool_use_id + agent_id) is attributed to `ref.subagentId`.
 */
import type { AgentRef, NormalizedEvent, NormalizedEventBody } from '@shared/events';
import { isDeniedToolResult } from '@shared/tools';
import type { TodoItem, TokenUsage } from '@shared/types';
import { thinkingText } from '../core/transcript/parser';

export interface SdkMapContext {
  /** office agent session id (= AgentId of the main agent) */
  sessionId: string;
  now: () => number;
  /** assistant message ids whose usage was already reported */
  seenUsage: Set<string>;
  /** office metadata attached to session.meta */
  meta: { role?: string; displayName?: string };
  /** last session_state_changed state seen */
  lastState?: string;
}

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}
function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

export function clipText(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function timeOf(msg: Obj, ctx: SdkMapContext): number {
  const ts = str(msg.timestamp);
  if (ts) {
    const t = Date.parse(ts);
    if (Number.isFinite(t)) return t;
  }
  return ctx.now();
}

function refOf(msg: Obj, ctx: SdkMapContext): AgentRef {
  const agentId = str(msg.agent_id);
  if (msg.parent_tool_use_id && agentId) return { sessionId: ctx.sessionId, subagentId: agentId };
  return { sessionId: ctx.sessionId };
}

export function sanitizeTodos(v: unknown): TodoItem[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: TodoItem[] = [];
  for (const t of v) {
    if (!isObj(t)) continue;
    const content = str(t.content);
    const status = t.status;
    if (!content || (status !== 'pending' && status !== 'in_progress' && status !== 'completed')) continue;
    const activeForm = str(t.activeForm);
    out.push({ content: clipText(content, 500), status, ...(activeForm ? { activeForm: clipText(activeForm, 500) } : {}) });
  }
  return out;
}

export function toTokenUsage(u: unknown): TokenUsage | undefined {
  if (!isObj(u)) return undefined;
  return {
    input: num(u.input_tokens),
    output: num(u.output_tokens),
    cacheRead: num(u.cache_read_input_tokens),
    cacheWrite: num(u.cache_creation_input_tokens)
  };
}

/** Text preview of a tool_result `content` (string or blocks), <= n chars. */
export function toolResultPreview(content: unknown, n = 200): string | undefined {
  let text: string | undefined;
  if (typeof content === 'string') text = content;
  else if (Array.isArray(content)) {
    text = content
      .map((b) => (isObj(b) && b.type === 'text' ? (str(b.text) ?? '') : ''))
      .filter(Boolean)
      .join('\n');
  }
  if (!text) return undefined;
  const one = text.replace(/\s+/g, ' ').trim();
  return one ? clipText(one, n) : undefined;
}

function mapAssistant(msg: Obj, ctx: SdkMapContext): NormalizedEvent[] {
  const message = isObj(msg.message) ? msg.message : undefined;
  if (!message) return [];
  const base = { ref: refOf(msg, ctx), at: timeOf(msg, ctx), source: 'sdk' as const };
  const isSub = base.ref.subagentId !== undefined;
  const out: NormalizedEvent[] = [];
  const push = (body: NormalizedEventBody): void => {
    out.push({ ...base, ...body } as NormalizedEvent);
  };

  // Main-thread messages of a parent tool call without agent_id cannot be attributed: skip.
  if (msg.parent_tool_use_id && !isSub) return [];

  const content = Array.isArray(message.content) ? message.content : [];
  for (const block of content) {
    if (!isObj(block)) continue;
    switch (block.type) {
      case 'thinking':
      case 'redacted_thinking': {
        const text = thinkingText(block);
        push(text ? { type: 'assistant.thinking', text } : { type: 'assistant.thinking' });
        break;
      }
      case 'text': {
        const text = (str(block.text) ?? '').trim();
        if (text) push({ type: 'assistant.text', text });
        break;
      }
      case 'tool_use':
      case 'server_tool_use':
      case 'mcp_tool_use': {
        const id = str(block.id);
        const name = str(block.name);
        if (!id || !name) break;
        push({ type: 'tool.start', toolUseId: id, name, input: block.input });
        if (name === 'TodoWrite' && isObj(block.input)) {
          const todos = sanitizeTodos(block.input.todos);
          if (todos) push({ type: 'todos', todos });
        }
        break;
      }
      default:
        break;
    }
  }

  const messageId = str(message.id);
  const usage = toTokenUsage(message.usage);
  if (messageId && usage && !ctx.seenUsage.has(messageId)) {
    ctx.seenUsage.add(messageId);
    const model = str(message.model);
    push({ type: 'usage', messageId, usage, ...(model ? { model } : {}) });
  }
  return out;
}

function mapUser(msg: Obj, ctx: SdkMapContext): NormalizedEvent[] {
  if (msg.isReplay === true) return [];
  const message = isObj(msg.message) ? msg.message : undefined;
  if (!message || !Array.isArray(message.content)) return [];
  const ref = refOf(msg, ctx);
  if (msg.parent_tool_use_id && ref.subagentId === undefined) return [];
  const at = timeOf(msg, ctx);
  const out: NormalizedEvent[] = [];
  for (const block of message.content) {
    if (!isObj(block) || block.type !== 'tool_result') continue;
    const toolUseId = str(block.tool_use_id);
    if (!toolUseId) continue;
    const preview = toolResultPreview(block.content);
    const isError = block.is_error === true;
    out.push({
      ref,
      at,
      source: 'sdk',
      type: 'tool.end',
      toolUseId,
      isError,
      ...(preview ? { preview } : {}),
      ...(isError && preview && isDeniedToolResult(preview) ? { denied: true } : {})
    });
  }
  return out;
}

function mapResult(msg: Obj, ctx: SdkMapContext): NormalizedEvent[] {
  const base = { ref: { sessionId: ctx.sessionId }, at: timeOf(msg, ctx), source: 'sdk' as const };
  const subtype = str(msg.subtype);
  const terminal = str(msg.terminal_reason) ?? '';
  if (terminal === 'aborted_streaming' || terminal === 'aborted_tools') {
    return [{ ...base, type: 'turn.end', reason: 'interrupted' }];
  }
  const isError = subtype !== 'success' || msg.is_error === true;
  if (!isError) return [{ ...base, type: 'turn.end', reason: 'result' }];
  const errors = Array.isArray(msg.errors) ? msg.errors.filter((e): e is string => typeof e === 'string') : [];
  const detail =
    errors.join('; ') ||
    str(msg.result) ||
    (subtype && subtype !== 'success' ? subtype.replace(/_/g, ' ') : 'Claude Code reported an error');
  return [{ ...base, type: 'turn.end', reason: 'error', error: clipText(detail.trim(), 500) }];
}

function mapSystem(msg: Obj, ctx: SdkMapContext): NormalizedEvent[] {
  const base = { ref: { sessionId: ctx.sessionId }, at: timeOf(msg, ctx), source: 'sdk' as const };
  switch (msg.subtype) {
    case 'init': {
      const cwd = str(msg.cwd);
      const model = str(msg.model);
      const permissionMode = str(msg.permissionMode);
      const version = str(msg.claude_code_version);
      return [
        {
          ...base,
          type: 'session.meta',
          origin: 'office',
          entrypoint: 'sdk-ts',
          ...(cwd ? { cwd } : {}),
          ...(model ? { model } : {}),
          ...(permissionMode ? { permissionMode } : {}),
          ...(version ? { version } : {}),
          ...(ctx.meta.role ? { role: ctx.meta.role } : {}),
          ...(ctx.meta.displayName ? { displayName: ctx.meta.displayName } : {})
        }
      ];
    }
    case 'session_state_changed': {
      const state = str(msg.state);
      const prev = ctx.lastState;
      ctx.lastState = state;
      if (state === 'running' && (prev === undefined || prev === 'idle')) return [{ ...base, type: 'assistant.thinking' }];
      return [{ ...base, type: 'heartbeat' }];
    }
    case 'status': {
      const permissionMode = str(msg.permissionMode);
      if (permissionMode) return [{ ...base, type: 'session.meta', permissionMode }];
      return [{ ...base, type: 'heartbeat' }];
    }
    case 'api_retry':
    case 'compact_boundary':
      return [{ ...base, type: 'heartbeat' }];
    default:
      return [];
  }
}

/** Maps one SDK message. Never throws; unknown messages map to []. */
export function mapSdkMessage(msg: unknown, ctx: SdkMapContext): NormalizedEvent[] {
  try {
    if (!isObj(msg)) return [];
    switch (msg.type) {
      case 'assistant':
        return mapAssistant(msg, ctx);
      case 'user':
        return mapUser(msg, ctx);
      case 'result':
        return mapResult(msg, ctx);
      case 'system':
        return mapSystem(msg, ctx);
      case 'tool_progress':
        return [{ ref: refOf(msg, ctx), at: ctx.now(), source: 'sdk', type: 'heartbeat' }];
      default:
        return [];
    }
  } catch {
    return [];
  }
}

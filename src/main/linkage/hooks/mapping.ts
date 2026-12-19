/**
 * Pure mapping: Claude Code hook inputs (`*HookInput` in the Agent SDK's sdk.d.ts, 0.3.x) →
 * `NormalizedEvent`s with `source: 'hook'`, `ref.sessionId = session_id` and
 * `ref.subagentId = agent_id` when the hook fired inside a subagent.
 *
 *   SessionStart        → session.meta (sessionStart, cwd, permissionMode, model, title)
 *   UserPromptSubmit    → session.meta (cwd, permissionMode) + user.prompt when the person typed it
 *                         (`classifyPrompt`, docs/STATE-TABLE.md §4); otherwise heartbeat('alive'),
 *                         or heartbeat('unknown') for a source we do not recognise
 *   PreToolUse          → tool.start (+ todos for TodoWrite)
 *   PostToolUse         → tool.end
 *   PostToolUseFailure  → tool.end { isError: true, denied when the text says it was refused,
 *                         interrupted when `is_interrupt` (or the text) says the person stopped it }
 *   PermissionRequest   → waiting { reason: 'permission', certain: false } (a decision is needed;
 *                         another hook or rule may grant it without a dialog, so only a guess
 *                         until Notification `permission_prompt` confirms it)
 *   Notification        → waiting (permission / input / question: certain; a type we do not
 *                         know: a guess)
 *   PermissionDenied    → tool.end { isError: true, denied: true } (refused: not an error)
 *   Stop                → turn.end('stop_hook')
 *   StopFailure         → turn.end('error')
 *   SubagentStart       → subagent.meta (subagent ref)
 *   SubagentStop        → turn.end('stop_hook') for the subagent
 *   SessionEnd          → session.end
 *   PreCompact          → heartbeat('progress')
 *   others / malformed  → heartbeat('unknown')
 */
import type { AgentRef, NormalizedEvent, NormalizedEventBody } from '@shared/events';
import { isDeniedToolResult, isInterruptedToolResult, summarizeToolInput } from '@shared/tools';
import type { TodoItem, WaitingReason } from '@shared/types';
import { classifyPrompt } from '../../core/transcript/promptKind';

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}
function clip(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

/** TodoWrite's `todos` input, valid items only (content and activeForm <= 500 chars). */
export function sanitizeTodos(v: unknown): TodoItem[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: TodoItem[] = [];
  for (const t of v) {
    if (!isObj(t)) continue;
    const content = str(t.content);
    const status = t.status;
    if (!content || (status !== 'pending' && status !== 'in_progress' && status !== 'completed')) continue;
    const activeForm = str(t.activeForm);
    out.push({ content: clip(content, 500), status, ...(activeForm ? { activeForm: clip(activeForm, 500) } : {}) });
  }
  return out;
}

/** Text preview of a tool result (string or content blocks), whitespace collapsed, <= n chars. */
export function toolResultPreview(content: unknown, n = 200): string | undefined {
  let text: string | undefined;
  if (typeof content === 'string') text = content;
  else if (Array.isArray(content)) {
    text = content
      .map((b) => (isObj(b) && b.type === 'text' && typeof b.text === 'string' ? b.text : ''))
      .filter(Boolean)
      .join('\n');
  }
  if (!text) return undefined;
  const one = text.replace(/\s+/g, ' ').trim();
  return one ? clip(one, n) : undefined;
}

/** Waiting reason for a Notification hook (`notification_type` first, then the message text). */
export function notificationReason(type: string | undefined, message: string | undefined): WaitingReason | null {
  const t = (type ?? '').toLowerCase();
  if (t === 'auth_success') return null;
  if (t.includes('permission')) return 'permission';
  if (t.includes('elicitation') || t.includes('question')) return 'question';
  if (t.includes('idle') || t.includes('input')) return 'input';
  const m = (message ?? '').toLowerCase();
  if (/permission|approv/.test(m)) return 'permission';
  if (/waiting for (your )?input|needs your input|is waiting/.test(m)) return 'input';
  return 'unknown';
}

function preview(v: unknown): string | undefined {
  if (typeof v === 'string' || Array.isArray(v)) return toolResultPreview(v);
  if (isObj(v)) {
    for (const key of ['stdout', 'output', 'result', 'content', 'text', 'message']) {
      const p = toolResultPreview(v[key]);
      if (p) return p;
    }
    try {
      const json = JSON.stringify(v);
      return json && json !== '{}' ? clip(json, 200) : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** Maps one hook input. Returns [] for anything that is not a recognizable hook payload. */
export function mapHookInput(input: unknown, now: number): NormalizedEvent[] {
  if (!isObj(input)) return [];
  const sessionId = str(input.session_id);
  const event = str(input.hook_event_name);
  if (!sessionId || !event || sessionId.length > 200) return [];

  const agentId = str(input.agent_id);
  const ref: AgentRef = agentId ? { sessionId, subagentId: agentId } : { sessionId };
  const out: NormalizedEvent[] = [];
  const push = (body: NormalizedEventBody, r: AgentRef = ref): void => {
    out.push({ ref: r, at: now, source: 'hook', ...body } as NormalizedEvent);
  };
  const cwd = str(input.cwd);
  const permissionMode = str(input.permission_mode);
  const model = str(input.model);

  switch (event) {
    case 'SessionStart': {
      const title = str(input.session_title);
      push({
        type: 'session.meta',
        sessionStart: true,
        ...(cwd ? { cwd } : {}),
        ...(permissionMode ? { permissionMode } : {}),
        ...(model ? { model } : {}),
        ...(title ? { title: clip(title, 200) } : {})
      });
      break;
    }
    case 'UserPromptSubmit': {
      const prompt = str(input.prompt);
      const source = str(input.source);
      // only a prompt the person typed starts a turn; a wake-up, a system message or a slash
      // command proves the session is alive and nothing more; a prompt from a source we do not
      // recognise is not even evidence of work (docs/STATE-TABLE.md §4 row unknown), so it
      // carries no session details either (any event but an unknown one counts as activity)
      const kind = prompt ? classifyPrompt({ via: 'hook', text: prompt, ...(source ? { hookSource: source } : {}) }) : undefined;
      if (kind !== 'unknown' && !agentId && (cwd || permissionMode)) {
        push({ type: 'session.meta', ...(cwd ? { cwd } : {}), ...(permissionMode ? { permissionMode } : {}) });
      }
      if (kind === 'human') push({ type: 'user.prompt', text: prompt! });
      else push({ type: 'heartbeat', signal: kind === 'unknown' ? 'unknown' : 'alive' });
      break;
    }
    case 'PreToolUse': {
      const toolUseId = str(input.tool_use_id);
      const name = str(input.tool_name);
      if (!toolUseId || !name) {
        push({ type: 'heartbeat', signal: 'unknown' });
        break;
      }
      push({ type: 'tool.start', toolUseId, name, input: input.tool_input });
      if (name === 'TodoWrite' && isObj(input.tool_input)) {
        const todos = sanitizeTodos(input.tool_input.todos);
        if (todos) push({ type: 'todos', todos });
      }
      break;
    }
    case 'PostToolUse':
    case 'PostToolUseFailure': {
      const toolUseId = str(input.tool_use_id);
      if (!toolUseId) {
        push({ type: 'heartbeat', signal: 'unknown' });
        break;
      }
      const isError = event === 'PostToolUseFailure';
      const p = isError ? preview(input.error) : preview(input.tool_response);
      // a refusal is not a failure: the tool never ran (docs/STATE-TABLE.md row tool.deny)
      const denied = isError && p !== undefined && isDeniedToolResult(p);
      // nor is a call the person stopped (Esc); the hook says so in `is_interrupt`
      const interrupted = isError && !denied && (input.is_interrupt === true || (p !== undefined && isInterruptedToolResult(p)));
      push({
        type: 'tool.end',
        toolUseId,
        isError,
        ...(p ? { preview: p } : {}),
        ...(denied ? { denied: true } : {}),
        ...(interrupted ? { interrupted: true } : {})
      });
      break;
    }
    case 'PermissionRequest': {
      // installed only as an async command: observed, never answered. It fires whenever a
      // permission decision is needed, also when another PermissionRequest hook or a rule then
      // allows the call without any dialog: a guess, cleared by the next tool event and made
      // certain by Notification `permission_prompt` once the dialog shows. It carries no
      // tool_use_id (the registry pairs it with the open tool).
      const name = str(input.tool_name);
      const summary = name ? summarizeToolInput(name, input.tool_input) : undefined;
      const message = name ? (summary && summary !== name ? `${name}: ${summary}` : name) : undefined;
      push({
        type: 'waiting',
        reason: 'permission',
        certain: false,
        ...(message ? { message: clip(message, 300) } : {}),
        ...(name ? { tool: { name, ...(summary ? { summary } : {}) } } : {})
      });
      break;
    }
    case 'Notification': {
      const message = str(input.message);
      const reason = notificationReason(str(input.notification_type), message);
      // a notification of a kind we do not know is drawn as a guess, never as a certain wait
      if (reason === null) push({ type: 'heartbeat', signal: 'alive' });
      else push({ type: 'waiting', reason, certain: reason !== 'unknown', ...(message ? { message: clip(message, 300) } : {}) });
      break;
    }
    case 'PermissionDenied': {
      const toolUseId = str(input.tool_use_id);
      if (!toolUseId) push({ type: 'heartbeat', signal: 'unknown' });
      else push({ type: 'tool.end', toolUseId, isError: true, denied: true });
      break;
    }
    case 'Stop':
      push({ type: 'turn.end', reason: 'stop_hook' });
      break;
    case 'StopFailure': {
      const error = str(input.error_details) ?? str(input.error) ?? 'Claude Code stopped because of an error';
      push({ type: 'turn.end', reason: 'error', error: clip(error, 500) });
      break;
    }
    case 'SubagentStart': {
      const subagentType = str(input.agent_type);
      push({ type: 'subagent.meta', ...(subagentType ? { subagentType } : {}) });
      break;
    }
    case 'SubagentStop':
      push({ type: 'turn.end', reason: 'stop_hook' });
      break;
    case 'SessionEnd': {
      const reason = str(input.reason);
      push({ type: 'session.end', ...(reason ? { reason } : {}) });
      break;
    }
    case 'PreCompact':
      push({ type: 'heartbeat', signal: 'progress' });
      break;
    default:
      push({ type: 'heartbeat', signal: 'unknown' });
      break;
  }
  return out;
}

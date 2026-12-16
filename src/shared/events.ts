/**
 * Source-agnostic events consumed by the AgentRegistry (main process).
 * Produced by: TranscriptSource (jsonl), HookServer (http hooks), SdkRunner (Agent SDK), DemoSource.
 * Owned by the architect.
 */
import type {
  AgentOrigin,
  ApprovalRequest,
  TodoItem,
  TokenUsage,
  WaitingReason
} from './types';

export interface AgentRef {
  sessionId: string;
  /** set for subagents (agent-<subagentId>.jsonl) */
  subagentId?: string;
}

export type SourceKind = 'transcript' | 'hook' | 'sdk' | 'demo';

export interface EventBase {
  ref: AgentRef;
  /** epoch ms of the underlying record (record timestamp, not ingestion time) */
  at: number;
  source: SourceKind;
  /** replayed from existing file content at startup: rebuild state only, no feed/notifications */
  historical?: boolean;
  /** config dir the event came from (transcript source) */
  configDir?: string;
}

export type TurnEndReason =
  | 'end_turn'
  | 'interrupted'
  | 'error'
  | 'max_tokens'
  | 'stop_hook'
  | 'result'
  | 'other';

export type NormalizedEventBody =
  | {
      type: 'session.meta';
      cwd?: string;
      gitBranch?: string;
      model?: string;
      version?: string;
      entrypoint?: string;
      permissionMode?: string;
      title?: string;
      firstPrompt?: string;
      origin?: AgentOrigin;
      role?: string;
      displayName?: string;
      /**
       * (WP9) the session (re)started: the SessionStart hook (startup / resume / clear) or an
       * office dispatch / resume. With `user.prompt` the only thing that brings back an agent
       * whose session ended (docs/TRUST.md §2.2).
       */
      sessionStart?: boolean;
      /**
       * (WP9) office agents: whether the Claude Code process the office started is running
       * (bookkeeping from the dispatch runner, not evidence of work by itself).
       */
      processRunning?: boolean;
    }
  | {
      type: 'subagent.meta';
      /** subagent's own description (from the parent's Agent/Task tool input) */
      description?: string;
      subagentType?: string;
      /** tool_use id of the parent's Agent/Task call, when known */
      parentToolUseId?: string;
    }
  | { type: 'user.prompt'; text: string }
  | {
      type: 'assistant.thinking';
      /**
       * (WP8) the thinking text, when the record carries it (`block.thinking`, whitespace
       * collapsed, <= 1000 chars). Absent for redacted / omitted / empty thinking.
       */
      text?: string;
    }
  | { type: 'assistant.text'; text: string }
  | { type: 'tool.start'; toolUseId: string; name: string; input: unknown }
  | {
      type: 'tool.end';
      toolUseId: string;
      isError: boolean;
      preview?: string;
      /**
       * (WP9) the tool never ran: the user or a permission rule refused it (see
       * `isDeniedToolResult` in tools.ts). Implies `isError`.
       */
      denied?: boolean;
    }
  | { type: 'usage'; messageId: string; usage: TokenUsage; model?: string }
  | { type: 'turn.end'; reason: TurnEndReason; error?: string }
  | {
      type: 'waiting';
      reason: WaitingReason;
      message?: string;
      certain: boolean;
      approval?: ApprovalRequest;
    }
  | { type: 'waiting.cleared' }
  | { type: 'todos'; todos: TodoItem[] }
  | { type: 'session.end'; reason?: string }
  /** file grew / hook fired without semantic content: proves liveness */
  | { type: 'heartbeat' };

export type NormalizedEvent = EventBase & NormalizedEventBody;

export type NormalizedEventType = NormalizedEventBody['type'];

/** Stable AgentId for a ref. */
export function agentIdOf(ref: AgentRef): string {
  return ref.subagentId ? `${ref.sessionId}/${ref.subagentId}` : ref.sessionId;
}

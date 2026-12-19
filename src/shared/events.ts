/**
 * Source-agnostic events consumed by the AgentRegistry (main process).
 * Produced by: TranscriptSource (jsonl), HookServer (http hooks), DemoSource.
 * Owned by the architect.
 */
import type { AgentOrigin, TodoItem, TokenUsage, WaitingReason } from './types';

export interface AgentRef {
  sessionId: string;
  /** set for subagents (agent-<subagentId>.jsonl) */
  subagentId?: string;
}

export type SourceKind = 'transcript' | 'hook' | 'demo';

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
      /**
       * (WP9) the session (re)started: the SessionStart hook (startup / resume / clear). With
       * `user.prompt` the only thing that brings back an agent whose session ended
       * (docs/TRUST.md §2.2).
       */
      sessionStart?: boolean;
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
      /**
       * (v0.3.0) the person stopped it while it ran (Esc): not an error (docs/STATE-TABLE.md
       * principle 3). Implies `isError`.
       */
      interrupted?: boolean;
    }
  | { type: 'usage'; messageId: string; usage: TokenUsage; model?: string }
  | { type: 'turn.end'; reason: TurnEndReason; error?: string }
  | {
      type: 'waiting';
      reason: WaitingReason;
      message?: string;
      certain: boolean;
      /**
       * (v0.3.0) the tool the request is about, when the source names it but not its tool_use id
       * (hook PermissionRequest): its name and `summarizeToolInput` summary, to pair it with
       * the call it is about
       */
      tool?: { name: string; summary?: string };
    }
  | { type: 'waiting.cleared' }
  | { type: 'todos'; todos: TodoItem[] }
  | { type: 'session.end'; reason?: string }
  /** file grew / hook fired without semantic content: proves liveness */
  | {
      type: 'heartbeat';
      /**
       * (v0.3.0, docs/STATE-TABLE.md) what the signal says. 'progress' (the default when absent):
       * the session moved on (an API retry, a compaction) — it may clear a guessed wait. 'alive':
       * the process is alive and nothing more (records without content, a message the person did
       * not type) — no status change. 'unknown': a signal we cannot read — keeps the agent present
       * but is no evidence that it is working, and changes nothing else.
       */
      signal?: HeartbeatSignal;
    };

export type HeartbeatSignal = 'progress' | 'alive' | 'unknown';

export type NormalizedEvent = EventBase & NormalizedEventBody;

export type NormalizedEventType = NormalizedEventBody['type'];

/** Stable AgentId for a ref. */
export function agentIdOf(ref: AgentRef): string {
  return ref.subagentId ? `${ref.sessionId}/${ref.subagentId}` : ref.sessionId;
}

/**
 * Layer (a) of the state core — signal intake (docs/DESIGN.md §5.4, docs/STATE-TABLE.md §5).
 *
 * Every `NormalizedEvent` passes here before the per-session state machine sees it: it is
 * validated, given a time, marked live or replayed, and the rules about order and duplicates
 * are answered here — which signals may belong to the turn before the current prompt, which turn
 * end is a repeat, which prompt is the same prompt reported twice, which signal is too close to a
 * wait to clear it. What a prompt's source is (human / automation / …) was decided by the
 * session source before the event was made (`classifyPrompt`, behind `SessionSource`).
 *
 * PURE TS: functions of an event and the state they read; nothing here changes state.
 */
import type { NormalizedEvent, NormalizedEventType, SourceKind } from '@shared/events';
import type { AgentState, Live } from './agentState';
import { REGISTRY_TIMING } from './config';

/* ------------------------------------------------------------------------------------ */
/* admission                                                                            */
/* ------------------------------------------------------------------------------------ */

/**
 * A well-formed event with its time (the event's own, or `now` when it carries none) and whether it
 * happens now or is history being rebuilt. Undefined: not an event of any session.
 */
export function admit(e: NormalizedEvent, now: () => number): { ev: NormalizedEvent; at: number; live: Live } | undefined {
  if (!e || typeof e !== 'object' || !e.ref || typeof e.ref.sessionId !== 'string' || !e.ref.sessionId) return undefined;
  const at = typeof e.at === 'number' && Number.isFinite(e.at) ? e.at : now();
  const ev: NormalizedEvent = at === e.at ? e : { ...e, at };
  return { ev, at, live: !ev.historical };
}

/** May an event of this type bring a session (or subagent) into the office? */
export function createsAgent(type: NormalizedEventType): boolean {
  switch (type) {
    case 'session.end':
    case 'heartbeat':
    case 'waiting.cleared':
    case 'tool.end':
    case 'turn.end':
      return false;
    default:
      return true;
  }
}

/** (v0.3.0) a signal we cannot read: no evidence of anything but a live process */
export function isUnknownSignal(e: NormalizedEvent): boolean {
  return e.type === 'heartbeat' && e.signal === 'unknown';
}

/** (WP12) events that show the person at work on a given day */
export const ACTIVITY_EVENTS: ReadonlySet<NormalizedEventType> = new Set<NormalizedEventType>([
  'user.prompt',
  'assistant.text',
  'assistant.thinking',
  'tool.start',
  'tool.end',
  'turn.end'
]);

/* ------------------------------------------------------------------------------------ */
/* duplicates                                                                           */
/* ------------------------------------------------------------------------------------ */

/**
 * A prompt (trimmed `text`, non-empty) compared with the latest accepted one: the same prompt
 * reported by a second source (hook + transcript: the same text, or (v0.3.0) another source
 * within a few seconds whatever the text — raw input vs. the expanded message), an old prompt of
 * re-read history, or a new one.
 */
export function promptVerdict(a: AgentState, e: NormalizedEvent, text: string): 'duplicate' | 'stale' | 'new' {
  if (a.lastPromptAt === undefined) return 'new';
  const dt = Math.abs(e.at - a.lastPromptAt);
  const sameText = a.lastPromptText === text && dt <= REGISTRY_TIMING.promptDedupeMs;
  const otherSource = a.lastPromptSource !== undefined && a.lastPromptSource !== e.source && dt <= REGISTRY_TIMING.promptCrossSourceMs;
  if (sameText || otherSource) return 'duplicate';
  if (e.at < a.lastPromptAt - REGISTRY_TIMING.promptDedupeMs) return 'stale';
  return 'new';
}

/**
 * (v0.3.0) a hook turn end delivered twice (a hook installed twice, a retried request) after the
 * next prompt: the same source already ended the replaced turn less than a reorder window
 * before. (A real end of the new turn this early would be closed by the transcript's own end.)
 */
export function repeatsPreviousEnd(a: AgentState, e: NormalizedEvent): boolean {
  const p = a.prev;
  if (!p || e.source !== 'hook' || a.turnStartedAt === undefined || e.at >= a.turnStartedAt + REGISTRY_TIMING.reorderWindowMs) return false;
  const last = p.endedBy.get('hook');
  return last !== undefined && Math.abs(e.at - last) < REGISTRY_TIMING.reorderWindowMs;
}

/* ------------------------------------------------------------------------------------ */
/* order (the reorder window)                                                           */
/* ------------------------------------------------------------------------------------ */

/**
 * An activity event older than the moment the agent's last turn closed (or it went
 * offline) comes from a source lagging behind another one (e.g. the transcript poller
 * after a Stop hook). It must not reopen the turn.
 */
export function isStale(a: AgentState, at: number, source?: SourceKind): boolean {
  if (a.turnOpen) return false;
  if (a.status === 'offline') return at < a.statusSince;
  if (a.turnClosedAt === undefined) return false;
  // (v0.3.0) only the transcript is in order with itself: a hook signal, or one from another
  // source than the end, within the reorder window may belong to the turn that just ended
  const tolerance = source !== undefined && (source === 'hook' || source !== a.turnClosedBy) ? REGISTRY_TIMING.reorderWindowMs : 0;
  return at < a.turnClosedAt + tolerance;
}

/**
 * (v0.3.0) does a signal belong to the turn before the current prompt? The transcript is in
 * order: until it has reported the current prompt, its lines are the previous turn's (whatever
 * their clock says). Other sources by time.
 */
export function ofPreviousTurn(a: AgentState, source: SourceKind, at: number): boolean {
  const cur = a.work;
  if (!cur) return false;
  if (at < cur.startAt) return true;
  // (bounded by the reorder window: a transcript that never reports the prompt — classified
  // differently from the hook — must not send the whole new turn to the old one)
  return (
    source === 'transcript' &&
    a.prev !== undefined &&
    at < cur.startAt + REGISTRY_TIMING.reorderWindowMs &&
    (a.srcPromptSeq.transcript ?? 0) < a.promptSeq
  );
}

/** (v0.3.0) does this turn end belong to the turn the current prompt replaced? */
export function endsPreviousTurn(a: AgentState, e: NormalizedEvent): boolean {
  const p = a.prev;
  if (!p || a.turnStartedAt === undefined || p.endedBy.has(e.source)) return false;
  if (e.at >= a.turnStartedAt + REGISTRY_TIMING.reorderWindowMs) return false;
  // the transcript is in order: once it has reported the current prompt, its ends are this turn's
  if (e.source === 'transcript' && (a.srcPromptSeq.transcript ?? 0) >= a.promptSeq) return false;
  return true;
}

/**
 * (v0.3.0) The current wait holds off signals within the reorder window: a certain wait, and a
 * PermissionRequest guess (like a certain wait it is a hook signal with an arrival time).
 */
export function holdsWindow(a: AgentState): boolean {
  return a.status === 'waiting' && !!a.waiting && (!!a.waiting.certain || !!a.hookGuess);
}

/** (WP9) may `e` bring back an agent whose session ended? */
export function revivesEnded(a: AgentState, e: NormalizedEvent): boolean {
  if (a.endedAt === undefined || e.at < a.endedAt) return false;
  // (v0.3.0) a prompt within the reorder window of the end may have been typed before it
  if (e.type === 'user.prompt') {
    return a.kind === 'main' && typeof e.text === 'string' && e.text.trim().length > 0 && e.at >= a.endedAt + REGISTRY_TIMING.reorderWindowMs;
  }
  return e.type === 'session.meta' && e.sessionStart === true && a.kind === 'main';
}

/* ------------------------------------------------------------------------------------ */
/* the call a permission request names                                                  */
/* ------------------------------------------------------------------------------------ */

/** (v0.3.0) the tool a `waiting` event names (hook PermissionRequest), if well formed */
export function guessTool(t: unknown): { name: string; summary?: string } | undefined {
  if (!t || typeof t !== 'object') return undefined;
  const { name, summary } = t as { name?: unknown; summary?: unknown };
  if (typeof name !== 'string' || !name) return undefined;
  return typeof summary === 'string' && summary ? { name, summary } : { name };
}

/** (v0.3.0) a call is the one a PermissionRequest names: same tool, same input summary */
export function sameCall(t: { name: string; summary?: string }, tool: { name: string; summary?: string }): boolean {
  return t.name === tool.name && (tool.summary === undefined || t.summary === tool.summary);
}

/** (v0.3.0) a call of `tool` that ended within the reorder window before `at` */
export function recentlyEnded(a: AgentState, tool: { name: string; summary?: string }, at: number): boolean {
  for (const t of a.tools.values()) {
    if (t.endedAt !== undefined && at - t.endedAt < REGISTRY_TIMING.reorderWindowMs && sameCall(t, tool)) return true;
  }
  return false;
}

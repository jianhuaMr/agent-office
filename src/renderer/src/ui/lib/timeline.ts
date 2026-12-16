/** Timeline helpers (pure; unit-tested). */
import type { AgentSnapshot, TimelineEntry } from '@shared/types';

/** Newest error line of the timeline (an `error` entry or a failed tool call). */
export function latestError(entries: readonly TimelineEntry[] | null): string | undefined {
  if (!entries) return undefined;
  let best: TimelineEntry | undefined;
  for (const e of entries) {
    if ((e.kind === 'error' || e.tool?.isError) && e.text && (!best || e.at > best.at)) best = e;
  }
  return best?.text;
}

/**
 * (WP9) How a tool row of the timeline is drawn (docs/TRUST.md §2.4–§2.5):
 *  - 'running'   green ring and a ticking duration: the agent's current turn is live and fresh;
 *  - 'awaiting'  the tool the agent asks permission for: it has not started, so no ring and no
 *                ticking time — "等你授权" (or "可能在等你授权" for a guessed wait);
 *  - 'silent'    the turn is live but nothing has been heard for minutes (`unconfirmedSince`):
 *                grey, "no news since HH:MM" (the last evidence), no ticking time;
 *  - 'unfinished' the turn is over and the tool never got a result;
 *  - 'ended'     it has a result.
 */
export type ToolRowState = 'running' | 'awaiting' | 'silent' | 'unfinished' | 'ended';

export function toolRowState(
  tool: { endedAt?: number },
  opts: { active: boolean; unconfirmedSince?: number; awaitingApproval?: boolean }
): ToolRowState {
  if (tool.endedAt) return 'ended';
  if (!opts.active) return 'unfinished';
  if (opts.awaitingApproval) return 'awaiting';
  return opts.unconfirmedSince !== undefined ? 'silent' : 'running';
}

/**
 * The open tool an agent waiting for permission is asking about: the newest open tool of the live
 * turn (the one named by the approval request, when there is one). Undefined when not waiting for
 * permission. `entries` in any order.
 */
export function awaitingToolEntry(
  entries: readonly TimelineEntry[],
  agent: Pick<AgentSnapshot, 'status' | 'waiting' | 'turnStartedAt'>
): string | undefined {
  if (agent.status !== 'waiting' || agent.waiting?.reason !== 'permission') return undefined;
  const since = agent.turnStartedAt ?? 0;
  const want = agent.waiting.approval?.toolName;
  let best: TimelineEntry | undefined;
  for (const e of entries) {
    if (!e.tool || e.tool.endedAt || e.at < since) continue;
    if (want && e.tool.name !== want) continue;
    if (!best || e.at >= best.at) best = e;
  }
  return best?.id;
}

/**
 * The words after a tool that is not simply running or done: 等你授权 (a guess says so), "no news
 * since" the last evidence (`lastActivityAt`, not the moment we stopped trusting it), unfinished.
 */
export function toolRowNote(
  state: ToolRowState,
  agent: Pick<AgentSnapshot, 'lastActivityAt' | 'waiting'>
): { key: 'tl.awaitingApproval' | 'tl.maybeAwaitingApproval' | 'tl.noNewsSince' | 'tl.unfinished'; time?: number } | null {
  switch (state) {
    case 'awaiting':
      return { key: agent.waiting?.certain === false ? 'tl.maybeAwaitingApproval' : 'tl.awaitingApproval' };
    case 'silent':
      return { key: 'tl.noNewsSince', time: agent.lastActivityAt };
    case 'unfinished':
      return { key: 'tl.unfinished' };
    default:
      return null;
  }
}

/** (WP9) The message key of a status line: a guessed wait is worded as a guess, never as 等你处理. */
export function statusLineKey(e: Pick<TimelineEntry, 'status' | 'uncertain'>): 'tl.status' | 'tl.statusMaybe' {
  return e.uncertain && e.status === 'waiting' ? 'tl.statusMaybe' : 'tl.status';
}

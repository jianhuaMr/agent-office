/** Timeline helpers (pure; unit-tested). */
import type { TimelineEntry } from '@shared/types';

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
 *  - 'silent'    the turn is live but nothing has been heard for minutes (`unconfirmedSince`):
 *                grey, "no news since HH:MM", no ticking time — we cannot say it still runs;
 *  - 'unfinished' the turn is over and the tool never got a result;
 *  - 'ended'     it has a result.
 */
export type ToolRowState = 'running' | 'silent' | 'unfinished' | 'ended';

export function toolRowState(
  tool: { endedAt?: number },
  opts: { active: boolean; unconfirmedSince?: number }
): ToolRowState {
  if (tool.endedAt) return 'ended';
  if (!opts.active) return 'unfinished';
  return opts.unconfirmedSince !== undefined ? 'silent' : 'running';
}

/** (WP9) The message key of a status line: a guessed wait is worded as a guess, never as 等你处理. */
export function statusLineKey(e: Pick<TimelineEntry, 'status' | 'uncertain'>): 'tl.status' | 'tl.statusMaybe' {
  return e.uncertain && e.status === 'waiting' ? 'tl.statusMaybe' : 'tl.status';
}

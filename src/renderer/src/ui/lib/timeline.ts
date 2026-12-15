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

/**
 * (WP8) Widget HUD choices (WIDGET.md §2.1, §3). Pure, unit-tested:
 *   - which agents get one of the (at most 2) text bubbles at a time;
 *   - which agent the caption strip shows (rotation every 5 s, pinned while somebody needs me).
 */
import { ATTENTION_RANK, needsMe, type AttentionLevel } from '../../../../shared/attention';

export interface BubbleCandidate {
  id: string;
  level: AttentionLevel;
  /** when the level started (epoch ms or sim ms — only compared with each other) */
  since: number;
  /** `liveText.at` when the agent has live text */
  liveAt?: number;
  /** roster position (tie breaker) */
  order: number;
}

export const MAX_TEXT_BUBBLES = 2;

/**
 * At most `max` agents get a text bubble: needs-me agents first (most urgent level, then the one
 * waiting longest), then working agents whose live text changed most recently, then other working
 * agents (longest running first). Calm / delivered agents only keep their head icon.
 */
export function pickBubbles(cands: readonly BubbleCandidate[], max = MAX_TEXT_BUBBLES): string[] {
  const need = cands.filter((c) => needsMe(c.level));
  need.sort((a, b) => ATTENTION_RANK[a.level] - ATTENTION_RANK[b.level] || a.since - b.since || a.order - b.order);
  const out = need.slice(0, max).map((c) => c.id);
  if (out.length >= max) return out;
  const working = cands.filter((c) => c.level === 'working');
  working.sort((a, b) => {
    const la = a.liveAt ?? -Infinity;
    const lb = b.liveAt ?? -Infinity;
    if (la !== lb) return lb > la ? 1 : -1;
    return a.since - b.since || a.order - b.order;
  });
  for (const c of working) {
    if (out.length >= max) break;
    out.push(c.id);
  }
  return out;
}

export interface CaptionCandidate {
  id: string;
  level: AttentionLevel;
}

export const CAPTION_ROTATE_MS = 5000;

/**
 * Caption strip subject. `entries` come in roster order (most urgent first):
 *   - somebody needs me → pinned to the most urgent one (the first entry);
 *   - else working agents take turns, `CAPTION_ROTATE_MS` each, in roster order, together with
 *     agents whose state cannot be confirmed (WP9: never summed up as "everyone rests");
 *   - else delivered agents take turns the same way;
 *   - else null (the strip shows a calm summary).
 */
export class CaptionRotator {
  private current: string | null = null;
  private since = 0;
  private pinned = false;
  /** (v0.3.0) more than one subject takes turns: the caption changes at `nextAt` */
  private rotating = false;

  constructor(private readonly period = CAPTION_ROTATE_MS) {}

  pick(entries: readonly CaptionCandidate[], now: number): string | null {
    const first = entries[0];
    this.rotating = false;
    if (first && needsMe(first.level)) {
      if (!this.pinned || this.current !== first.id) this.since = now;
      this.current = first.id;
      this.pinned = true;
      return first.id;
    }
    const wasPinned = this.pinned;
    this.pinned = false;
    let pool = entries.filter((e) => e.level === 'working' || e.level === 'unconfirmed');
    if (pool.length === 0) pool = entries.filter((e) => e.level === 'delivered');
    if (pool.length === 0) {
      this.current = null;
      return null;
    }
    this.rotating = pool.length > 1;
    const i = this.current === null ? -1 : pool.findIndex((e) => e.id === this.current);
    if (i < 0 || wasPinned) {
      // nobody shown yet, the shown one is gone or no longer eligible, or a pin just ended
      this.current = pool[0]!.id;
      this.since = now;
    } else if (now - this.since >= this.period) {
      this.current = pool[(i + 1) % pool.length]!.id;
      this.since = now;
    }
    return this.current;
  }

  /** (v0.3.0) when (same clock as `pick`'s `now`) the next subject takes the strip; Infinity: no rotation */
  get nextAt(): number {
    return this.rotating ? this.since + this.period : Infinity;
  }

  /** for tests */
  get shownSince(): number {
    return this.since;
  }
}

/** (WP9) the colour of a hot "+N" chip: the most urgent folded level (TRUST.md §2.6) */
export type ChipHeat = 'waiting' | 'error' | 'maybeWaiting';

export interface FoldedCounts {
  hidden: number;
  waiting: number;
  error: number;
  maybe: number;
}

/**
 * (WP9) The island's "+N" chip, worded like the roster's "+N" line: certain waits, errors and
 * guessed waits apart ("+3 · 1 人等你 · 1 人出错 · 1 人可能在等你"); coloured by the most urgent
 * of them — amber for a certain wait, else red for an error, else pale amber for a guess; null =
 * a quiet chip (nobody folded needs the user).
 */
export function foldedChip(c: FoldedCounts, s: { foldedNeed(n: number): string; foldedError(n: number): string; foldedMaybe(n: number): string }): { text: string; heat: ChipHeat | null } {
  const parts = [`+${c.hidden}`];
  if (c.waiting > 0) parts.push(s.foldedNeed(c.waiting));
  if (c.error > 0) parts.push(s.foldedError(c.error));
  if (c.maybe > 0) parts.push(s.foldedMaybe(c.maybe));
  const heat: ChipHeat | null = c.waiting > 0 ? 'waiting' : c.error > 0 ? 'error' : c.maybe > 0 ? 'maybeWaiting' : null;
  return { text: parts.join(' · '), heat };
}

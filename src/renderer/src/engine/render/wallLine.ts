/**
 * (v0.3.0) The wall screen's second line (docs/OFFICE.md §8.3, docs/COLLAB.md §3): one sentence
 * about the user and the team right now, never a running total.
 *
 * In this order, the first that applies:
 * 1. back from an absence (about 20 s): "你不在时：完成 N · 等你 M" — the away summary's lists, the
 *    same ones the widget's "while you were away" card shows (shared `awayDigestIds`);
 * 2. working with a colleague: "我 ↔ 花花", with several the most recent one and "+N";
 * 3. a delivery with files verified on disk within the last hour: "刚完成：花花 · 对账表.xlsx";
 * 4. nothing (the line stays empty).
 */
import { workingWithLatest, type CollabView } from '../../../../shared/collab';
import type { AgentId } from '../../../../shared/types';
import { LEGEND_COLOR } from '../../../../shared/legend';
import type { SpaceStrings } from './spaceText';

export interface WallLine {
  text: string;
  color: string;
  kind: 'away' | 'withMe' | 'delivered';
}

/** the newest delivery with verified files a person on the floor made */
export interface WallDelivery {
  name: string;
  file: string;
  at: number;
}

export const WALL_TIMING = {
  /** the away summary stays on the wall this long after the return */
  awayMs: 20_000,
  /** a delivery is "just finished" this long */
  deliveredMs: 3_600_000
} as const;

/** a calm teal: working together is no call for attention (amber is only for "waiting for you") */
export const WITH_ME_COLOR = '#9fd6d2';
const AWAY_COLOR = '#d9d6e6';

/**
 * The line for the record as `collabView` shows it now. `nameOf`: a colleague's display name, or
 * null when the office does not show them (they are skipped).
 */
export function wallLine(view: CollabView, nameOf: (id: AgentId) => string | null, latest: WallDelivery | null, now: number, S: SpaceStrings): WallLine | null {
  const away = view.awaySummary;
  if (away?.away && now - (away.endAt ?? away.startAt) <= WALL_TIMING.awayMs) {
    return { kind: 'away', color: AWAY_COLOR, text: S.whileAway(away.away.finished.length, away.away.waiting.length) };
  }
  const names = workingWithLatest(view)
    .map(nameOf)
    .filter((n): n is string => n !== null);
  if (names.length > 0) {
    const more = names.length > 1 ? ` +${names.length - 1}` : '';
    return { kind: 'withMe', color: WITH_ME_COLOR, text: `${S.me} ↔ ${names[0]}${more}` };
  }
  if (latest && now - latest.at <= WALL_TIMING.deliveredMs) {
    return { kind: 'delivered', color: LEGEND_COLOR.delivered, text: `${S.justDone}${latest.name} · ${latest.file}` };
  }
  return null;
}

/** when the line next changes by itself (the away summary or the delivery runs out), or Infinity */
export function wallLineChangesAt(view: CollabView, latest: WallDelivery | null, now: number): number {
  let at = Infinity;
  const away = view.awaySummary;
  if (away?.away) {
    const end = (away.endAt ?? away.startAt) + WALL_TIMING.awayMs;
    if (end >= now) at = Math.min(at, end + 1);
  }
  if (latest) {
    const end = latest.at + WALL_TIMING.deliveredMs;
    if (end >= now) at = Math.min(at, end + 1);
  }
  return at;
}

/**
 * (WP11b) The meeting room is used only for real collaboration (docs/OFFICE.md §4), pure and
 * unit-tested:
 *
 * - trigger: one main agent has >= 2 subagents that are working or waiting (attention level) at
 *   the same time, and that lasts more than 5 s (no meeting for a blip);
 * - one meeting at a time: a second team keeps working at its desks;
 * - one subagent, or unrelated sessions, never meet (there is no evidence they exchange results).
 *
 * The whiteboard tells what the meeting is: the lead's title (else the first delegation), who
 * takes part and what each of them is doing, and the phase ("分头处理中 · 2/3 份已交回" → "汇总中").
 * It only says what the data says: "已交回" needs a real turn end; an intern that disappears
 * without one has "已离开"; every intern of the lead counts, with or without a chair.
 */
import { attentionOf, type AttentionLevel } from '../../../../shared/attention';
import type { AgentId, AgentSnapshot, Locale } from '../../../../shared/types';
import { clipUnits } from '../text';

/** the collaboration must last this long before the meeting starts */
export const MEETING_AFTER_MS = 5000;
/** interns working or waiting at once that make a meeting */
export const MEETING_MIN_INTERNS = 2;

/** an intern counts as collaborating while it works or waits (attention level) */
export function collaborating(level: AttentionLevel): boolean {
  return level === 'working' || level === 'waiting' || level === 'maybeWaiting';
}

/** a lead is in a turn: working (also unconfirmed) or waiting for the user */
export function leadBusy(s: AgentSnapshot | undefined): boolean {
  return !!s && (s.status === 'working' || s.status === 'waiting');
}

/** lead → its interns collaborating right now (only teams of >= MEETING_MIN_INTERNS) */
export function collaboratingTeams(list: readonly AgentSnapshot[]): Map<AgentId, AgentId[]> {
  const byId = new Map<AgentId, AgentSnapshot>();
  for (const a of list) byId.set(a.id, a);
  const teams = new Map<AgentId, AgentId[]>();
  for (const a of list) {
    if (a.kind !== 'subagent' || !a.parentId || !collaborating(attentionOf(a))) continue;
    const lead = byId.get(a.parentId);
    if (!lead || lead.kind === 'subagent' || !leadBusy(lead)) continue;
    const t = teams.get(lead.id);
    if (t) t.push(a.id);
    else teams.set(lead.id, [a.id]);
  }
  for (const [k, v] of teams) if (v.length < MEETING_MIN_INTERNS) teams.delete(k);
  return teams;
}

/** How long each team has been collaborating (sim clock); which one is due for the room. */
export class MeetingWatch {
  private readonly since = new Map<AgentId, number>();

  /** feed the teams collaborating right now (a team that stops starts over) */
  observe(teams: ReadonlyMap<AgentId, readonly AgentId[]>, now: number): void {
    for (const k of [...this.since.keys()]) if (!teams.has(k)) this.since.delete(k);
    for (const k of teams.keys()) if (!this.since.has(k)) this.since.set(k, now);
  }

  /** the team that has collaborated for MEETING_AFTER_MS, the longest-running first; else null */
  due(now: number): AgentId | null {
    let best: AgentId | null = null;
    let bestT = Infinity;
    for (const [k, t] of this.since) {
      if (now - t >= MEETING_AFTER_MS && t < bestT) {
        best = k;
        bestT = t;
      }
    }
    return best;
  }

  sinceOf(lead: AgentId): number | undefined {
    return this.since.get(lead);
  }

  clear(): void {
    this.since.clear();
  }
}

/** what a participant is doing, as the whiteboard says it */
export type RowState = 'returned' | 'working' | 'waiting' | 'maybe' | 'error' | 'unknown' | 'left';

export interface MeetingRow {
  id: AgentId;
  name: string;
  /** the delegation's description (the intern's title) */
  desc: string;
  state: RowState;
  /** sits (or is on the way to sit) at the meeting table; false = works at a desk outside */
  chair: boolean;
}

/** (WP11b) a report on the meeting table: one per intern that handed in, at the chair it used */
export interface MeetingReport {
  intern: AgentId;
  seat: string;
}

/** still doing their part (the split phase lasts while anyone is) */
export function activeRow(state: RowState): boolean {
  return state === 'working' || state === 'waiting' || state === 'maybe' || state === 'unknown';
}

/** someone of the meeting is still at work (the lead explains; else the lead reads the reports) */
export function stillAtWork(rows: readonly MeetingRow[]): boolean {
  for (const r of rows) if (activeRow(r.state)) return true;
  return false;
}

/**
 * A participant's state from its snapshot (`undefined` = gone). Only a real turn end (done, idle,
 * resting, a delivery) is a handed-in report, and it stays one when the intern then leaves. An
 * intern stuck in an error stays an error; one that disappears while working, waiting or
 * unconfirmed has left — that is not a report.
 */
export function rowState(snap: AgentSnapshot | undefined, prev: RowState): RowState {
  if (!snap || snap.status === 'offline') return prev === 'returned' || prev === 'error' ? prev : 'left';
  switch (attentionOf(snap)) {
    case 'waiting':
      return 'waiting';
    case 'maybeWaiting':
      return 'maybe';
    case 'error':
      return 'error';
    case 'unconfirmed':
      return 'unknown';
    case 'working':
      return 'working';
    default:
      return 'returned';
  }
}

export type BoardTone = 'ok' | 'muted' | 'wait' | 'maybe' | 'error';

export interface BoardRow {
  name: string;
  desc: string;
  mark: string;
  tone: BoardTone;
}

export interface MeetingBoardView {
  title: string;
  /** "3 位同事参与" */
  count: string;
  /** the rows to list, most urgent first (fold them with `foldBoard`) */
  rows: BoardRow[];
  /**
   * "+N 在工位": interns working at a desk outside the room (no chair), or null. An intern that
   * cannot be confirmed is never summed up here: it keeps its own "? 无法确认" row.
   */
  away: string | null;
  /** "还有 N 位" for N rows that do not fit */
  moreLabel(n: number): string;
  /** "分头处理中 · 2/3 份已交回" (· N 位无法确认) / "汇总中" (· N 位遇到困难 · N 位已离开) */
  phase: string;
  /** nobody is at work any more */
  summing: boolean;
}

interface BoardStrings {
  count(n: number): string;
  more(n: number): string;
  away(n: number): string;
  split(done: number, n: number): string;
  summing: string;
  stuck(n: number): string;
  left(n: number): string;
  unsure(n: number): string;
  fallbackTitle: string;
  marks: Record<RowState, string>;
}

const STRINGS: Record<Locale, BoardStrings> = {
  'zh-CN': {
    count: (n) => `${n} 位同事参与`,
    more: (n) => `还有 ${n} 位`,
    away: (n) => `+${n} 在工位`,
    split: (d, n) => `分头处理中 · ${d}/${n} 份已交回`,
    summing: '汇总中',
    stuck: (n) => `${n} 位遇到困难`,
    left: (n) => `${n} 位已离开`,
    unsure: (n) => `${n} 位无法确认`,
    fallbackTitle: '协作',
    marks: { returned: '✓ 已交回', working: '…', waiting: '举手', maybe: '举手？', error: '× 遇到困难', unknown: '? 无法确认', left: '? 已离开' }
  },
  en: {
    count: (n) => (n === 1 ? '1 person' : `${n} people`),
    more: (n) => `+${n} more`,
    away: (n) => `+${n} at their desks`,
    split: (d, n) => `In parallel · ${d}/${n} handed in`,
    summing: 'Summing up',
    stuck: (n) => `${n} stuck`,
    left: (n) => `${n} left`,
    unsure: (n) => `${n} unconfirmed`,
    fallbackTitle: 'Team work',
    marks: { returned: '✓ handed in', working: '…', waiting: 'hand up', maybe: 'hand up?', error: '× stuck', unknown: '? unsure', left: '? left' }
  }
};

const TONE: Record<RowState, BoardTone> = { returned: 'ok', working: 'muted', waiting: 'wait', maybe: 'maybe', error: 'error', unknown: 'muted', left: 'muted' };

/** order on the board: whoever needs the user first, the finished last */
const URGENCY: Record<RowState, number> = { waiting: 0, error: 1, maybe: 2, unknown: 3, working: 4, left: 5, returned: 6 };

/** title units on the board (≈ 13 CJK characters) */
export const BOARD_TITLE_UNITS = 26;
const NAME_UNITS = 8;
const DESC_UNITS = 22;

/**
 * The whiteboard (docs/OFFICE.md §4). `title`: the lead's title for this turn, else the first
 * delegation's description. Every intern of the lead counts in "N 位同事参与" and in k/n; interns
 * at work at a desk outside the room (no chair) are one line, "+N 在工位", unless they need the
 * user. The phase stays "分头处理中" while anyone still works, waits or cannot be confirmed; then
 * "汇总中", naming who got stuck or left.
 */
export function meetingBoard(title: string | undefined, rows: readonly MeetingRow[], locale: Locale): MeetingBoardView {
  const S = STRINGS[locale] ?? STRINGS['zh-CN'];
  const n = rows.length;
  let done = 0;
  let active = 0;
  let stuck = 0;
  let left = 0;
  let away = 0;
  let unsure = 0;
  const listed: MeetingRow[] = [];
  for (const r of rows) {
    if (r.state === 'returned') done++;
    else if (r.state === 'error') stuck++;
    else if (r.state === 'left') left++;
    else if (r.state === 'unknown') unsure++;
    if (activeRow(r.state)) active++;
    // only interns seen at work are summed up as "at their desks"; an unconfirmed one keeps its row
    if (!r.chair && r.state === 'working') away++;
    else listed.push(r);
  }
  // most urgent first; join order among equals (sort is stable)
  listed.sort((a, b) => URGENCY[a.state] - URGENCY[b.state]);
  const raw = title?.trim() || rows.find((r) => r.desc.trim())?.desc || S.fallbackTitle;
  const summing = n > 0 && active === 0;
  let phase = unsure > 0 ? `${S.split(done, n)} · ${S.unsure(unsure)}` : S.split(done, n);
  if (summing) {
    const parts = [S.summing];
    if (stuck > 0) parts.push(S.stuck(stuck));
    if (left > 0) parts.push(S.left(left));
    phase = parts.join(' · ');
  }
  return {
    title: clipUnits(raw, BOARD_TITLE_UNITS),
    count: S.count(n),
    rows: listed.map((r) => ({ name: clipUnits(r.name, NAME_UNITS), desc: clipUnits(r.desc, DESC_UNITS), mark: S.marks[r.state], tone: TONE[r.state] })),
    away: away > 0 ? S.away(away) : null,
    moreLabel: S.more,
    phase,
    summing
  };
}

/** The rows that fit `maxRows` lines: all of them, or the first maxRows - 1 and "还有 N 位". */
export function foldBoard(v: MeetingBoardView, maxRows: number): { rows: BoardRow[]; more: string | null } {
  const n = v.rows.length;
  if (n <= maxRows) return { rows: v.rows, more: null };
  if (maxRows <= 0) return { rows: [], more: null };
  // one line only: the most urgent row, no room to say how many more
  if (maxRows === 1) return { rows: v.rows.slice(0, 1), more: null };
  return { rows: v.rows.slice(0, maxRows - 1), more: v.moreLabel(n - (maxRows - 1)) };
}

/** (WP11b) where the report of an intern without a chair lies: stacked at the lead's end of the table */
export const REPORT_STACK = 'meeting:stack';

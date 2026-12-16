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
export type RowState = 'returned' | 'working' | 'waiting' | 'maybe' | 'error' | 'unknown';

export interface MeetingRow {
  id: AgentId;
  name: string;
  /** the delegation's description (the intern's title) */
  desc: string;
  state: RowState;
}

/**
 * A participant's state from its snapshot (`undefined` = gone). An intern that finished (or left)
 * has handed its report in — unless it was stuck in an error when it left: that stays an error.
 */
export function rowState(snap: AgentSnapshot | undefined, prev: RowState): RowState {
  if (!snap || snap.status === 'offline') return prev === 'error' ? 'error' : 'returned';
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
  /** "3 位员工参与" */
  count: string;
  rows: BoardRow[];
  /** rows not shown (the board has room for `maxRows`) */
  more: string | null;
  /** "分头处理中 · 2/3 份已交回" / "汇总中" */
  phase: string;
  /** all reports are in */
  summing: boolean;
}

interface BoardStrings {
  count(n: number): string;
  more(n: number): string;
  split(done: number, n: number): string;
  summing: string;
  fallbackTitle: string;
  marks: Record<RowState, string>;
}

const STRINGS: Record<Locale, BoardStrings> = {
  'zh-CN': {
    count: (n) => `${n} 位员工参与`,
    more: (n) => `还有 ${n} 位`,
    split: (d, n) => `分头处理中 · ${d}/${n} 份已交回`,
    summing: '汇总中',
    fallbackTitle: '协作',
    marks: { returned: '✓ 已交回', working: '…', waiting: '举手', maybe: '举手？', error: '× 遇到困难', unknown: '? 无法确认' }
  },
  en: {
    count: (n) => (n === 1 ? '1 person' : `${n} people`),
    more: (n) => `+${n} more`,
    split: (d, n) => `In parallel · ${d}/${n} handed in`,
    summing: 'Summing up',
    fallbackTitle: 'Team work',
    marks: { returned: '✓ handed in', working: '…', waiting: 'hand up', maybe: 'hand up?', error: '× stuck', unknown: '? unsure' }
  }
};

const TONE: Record<RowState, BoardTone> = { returned: 'ok', working: 'muted', waiting: 'wait', maybe: 'maybe', error: 'error', unknown: 'muted' };

/** title units on the board (≈ 13 CJK characters) */
export const BOARD_TITLE_UNITS = 26;
const NAME_UNITS = 8;
const DESC_UNITS = 22;

/**
 * The whiteboard (docs/OFFICE.md §4). `title`: the lead's title for this turn, else the first
 * delegation's description. The meeting only exists while the lead is in its turn, so once every
 * report is in the phase reads "汇总中" (the lead sums up).
 */
export function meetingBoard(title: string | undefined, rows: readonly MeetingRow[], locale: Locale, maxRows = 4): MeetingBoardView {
  const S = STRINGS[locale] ?? STRINGS['zh-CN'];
  const n = rows.length;
  let done = 0;
  for (const r of rows) if (r.state === 'returned') done++;
  const raw = title?.trim() || rows.find((r) => r.desc.trim())?.desc || S.fallbackTitle;
  const shown = n > maxRows ? maxRows - 1 : n;
  const out: BoardRow[] = [];
  for (let i = 0; i < shown; i++) {
    const r = rows[i]!;
    out.push({ name: clipUnits(r.name, NAME_UNITS), desc: clipUnits(r.desc, DESC_UNITS), mark: S.marks[r.state], tone: TONE[r.state] });
  }
  const summing = n > 0 && done === n;
  return {
    title: clipUnits(raw, BOARD_TITLE_UNITS),
    count: S.count(n),
    rows: out,
    more: n > shown ? S.more(n - shown) : null,
    phase: summing ? S.summing : S.split(done, n),
    summing
  };
}

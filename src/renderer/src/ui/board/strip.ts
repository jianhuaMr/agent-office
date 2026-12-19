/**
 * The board's read-only strip (docs/BOARD.md §5): who needs the user, who is working, who just
 * finished. Pure, unit-tested; only data the renderer already has (agents, the feed it received,
 * the staff directory), worded with the widget's status helpers so a guess stays a guess.
 *
 * A status board, not a scoreboard: no totals, no "delivered today" counters, no ranking. Nothing
 * here marks anything as seen — a delivery stays "to review" however long the board shows it.
 *
 * Demo people (origin 'demo', invented) are marked on their row (`demo`, the widget's "演示" word)
 * and the board shows a demo badge while any are present (`demoCount`), as the top bar and the
 * widget do: an invented "needs you" must never read like a real one.
 */
import { buildRoster, type AttentionLevel, type RosterEntry } from '@shared/attention';
import type { StaffDirectory } from '@shared/staff';
import type { AgentId, AgentSnapshot, FeedItem, Locale } from '@shared/types';
import { translate } from '../../i18n';
import { departmentById } from '../../store/staff';
import { levelWord, shortDuration, statusLine } from '../widget/model';

/** a finished turn counts as "just finished" this long (ms) */
export const JUST_FINISHED_MS = 30 * 60_000;

export type StripGroupKey = 'needs' | 'busy' | 'done';
export const STRIP_GROUPS: readonly StripGroupKey[] = ['needs', 'busy', 'done'];

export interface StripRow {
  /** agent id (React key) */
  id: string;
  name: string;
  /** department (project) */
  dept: string;
  /** the attention level the row shows; 'finished' = a turn that ended, nothing unseen */
  tone: AttentionLevel | 'finished';
  /** short level word ("可能在等你", "交付待看"); empty when the group says it all */
  tag: string;
  line: string;
  time: string;
  /** an invented demo person (origin 'demo'): the row says so */
  demo: boolean;
}

export interface StripGroup {
  key: StripGroupKey;
  rows: StripRow[];
  /** rows that did not fit ("+N", shown next to the group's title) */
  more: number;
}

export interface StripModel {
  /** nobody in the office and nothing finished lately: one plain line instead of the groups */
  empty: boolean;
  groups: StripGroup[];
}

export interface StripInput {
  agents: Record<AgentId, AgentSnapshot> | readonly AgentSnapshot[];
  feed: readonly FeedItem[];
  staff: StaffDirectory | null;
  now: number;
  locale: Locale;
  /** rows per group that fit the band (the rest is "+N") */
  maxRows: number;
}

function deptOf(a: AgentSnapshot, staff: StaffDirectory | null): string {
  return departmentById(staff, a.departmentId)?.name ?? a.project.name;
}

/**
 * Minute-grained durations ("3分", "1时5分", under a minute "不到1分"): the board's clock ticks once a
 * minute, so it never shows a seconds count that stands still.
 */
export function boardDuration(ms: number, locale: Locale): string {
  return ms < 60_000 ? translate(locale, 'board.underMinute') : shortDuration(ms, locale);
}

/** The row's time, worded as the widget's cards word it ("等了3分", "5分前"). */
export function boardTime(e: Pick<RosterEntry, 'level' | 'agent' | 'since'>, now: number, locale: Locale): string {
  const a = e.agent;
  switch (e.level) {
    case 'waiting':
    case 'maybeWaiting':
    case 'error':
      return translate(locale, 'wdg.waited', { time: boardDuration(now - e.since, locale) });
    case 'delivered':
      return translate(locale, 'wdg.ago', { time: boardDuration(now - (a.delivery?.at ?? e.since), locale) });
    case 'working':
      return boardDuration(now - (a.turnStartedAt ?? a.statusSince), locale);
    case 'unconfirmed':
      return translate(locale, 'wdg.silent', { time: boardDuration(now - a.lastActivityAt, locale) });
    default:
      return '';
  }
}

function rowOf(e: RosterEntry, input: StripInput, withTag: boolean): StripRow {
  const { now, locale } = input;
  return {
    id: e.agent.id,
    name: e.agent.displayName,
    dept: deptOf(e.agent, input.staff),
    tone: e.level,
    tag: withTag ? levelWord(e, locale) : '',
    line: statusLine(e, now, locale),
    time: boardTime(e, now, locale),
    demo: e.agent.origin === 'demo'
  };
}

/** Demo people in the office (the board's demo badge; counted like the widget's and the top bar's). */
export function demoCount(agents: Record<AgentId, AgentSnapshot> | readonly AgentSnapshot[]): number {
  const list = Array.isArray(agents) ? (agents as readonly AgentSnapshot[]) : Object.values(agents);
  return buildRoster(list).filter((e) => e.agent.origin === 'demo').length;
}

function personKey(a: Pick<AgentSnapshot, 'id' | 'staffId'>): string {
  return a.staffId ? `s:${a.staffId}` : `a:${a.id}`;
}

function fit(key: StripGroupKey, rows: StripRow[], maxRows: number): StripGroup {
  const max = Math.max(1, Math.floor(Number.isFinite(maxRows) ? maxRows : 1));
  return rows.length <= max ? { key, rows, more: 0 } : { key, rows: rows.slice(0, max), more: rows.length - max };
}

export function buildStrip(input: StripInput): StripModel {
  const list = Array.isArray(input.agents) ? (input.agents as readonly AgentSnapshot[]) : Object.values(input.agents);
  const byId = new Map(list.map((a) => [a.id, a]));
  const roster = buildRoster(list);
  const seen = new Set<string>();
  const take = (e: RosterEntry): boolean => {
    const k = personKey(e.agent);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  };

  // certain waits and errors first, then guessed waits (the roster's order), each with its word
  const needs = roster.filter((e) => e.level === 'waiting' || e.level === 'error' || e.level === 'maybeWaiting').filter(take);
  // working first; "cannot tell right now" after, saying so
  const busy = [...roster.filter((e) => e.level === 'working'), ...roster.filter((e) => e.level === 'unconfirmed')].filter(take);
  // deliveries not looked at yet (most recent first), then turns that ended in the last 30 min
  const done: StripRow[] = roster
    .filter((e) => e.level === 'delivered')
    .filter(take)
    .map((e) => rowOf(e, input, true));
  const feed = [...input.feed].filter((f) => f.kind === 'finished' && input.now - f.at <= JUST_FINISHED_MS && f.at <= input.now + 60_000);
  feed.sort((a, b) => b.at - a.at);
  for (const f of feed) {
    const a = byId.get(f.agentId);
    if (a?.kind === 'subagent') continue;
    const k = a ? personKey(a) : `a:${f.agentId}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const title = typeof f.params?.title === 'string' && f.params.title.trim() ? f.params.title.trim() : '';
    done.push({
      id: f.agentId,
      name: a?.displayName ?? f.agentName,
      dept: a ? deptOf(a, input.staff) : '',
      tone: 'finished',
      tag: '',
      line: title ? translate(input.locale, 'wdg.doneTitle', { title }) : translate(input.locale, 'board.finished'),
      time: translate(input.locale, 'wdg.ago', { time: boardDuration(input.now - f.at, input.locale) }),
      demo: a?.origin === 'demo'
    });
  }

  const empty = roster.length === 0 && done.length === 0;
  return {
    empty,
    groups: [
      fit(
        'needs',
        needs.map((e) => rowOf(e, input, true)),
        input.maxRows
      ),
      fit(
        'busy',
        busy.map((e) => rowOf(e, input, e.level === 'unconfirmed')),
        input.maxRows
      ),
      fit('done', done, input.maxRows)
    ]
  };
}

/** Rows that fit a band of `height` CSS px (header + rows of `rowH`), at least 1. */
export function rowsThatFit(height: number, headerH: number, rowH: number): number {
  return Math.max(1, Math.floor((height - headerH) / rowH));
}

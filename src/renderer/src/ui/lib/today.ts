/**
 * (v0.3.0) 【今天】: what the person and the colleagues did together today (and yesterday), in
 * plain words, newest first — "10:42 你交代给 阿蓝 · 财务", "11:05 阿蓝 来找你确认（已同意）",
 * "11:30 阿蓝 交付了 季度分析.pptx". Made from the collaboration record only, read through
 * `collabView` (docs/COLLAB.md): nothing here works out a moment by itself, it only words the
 * record's moments. No counts, no totals, no streaks. Pure (unit-tested).
 *
 * - a request (asksMe) and how it ended (approved / longRun / notApproved / requestGone) are one
 *   line: "来找你确认（已同意）"; the outcome is the last one the record holds for that colleague
 *   before their next request; an open one reads "在等你"
 * - an outcome without its request (pruned from the record) is not shown on its own
 * - the away summary is the wall screen's and the widget's, not a moment between two people
 * - demo moments say so
 */
import { collabView, type CollabKind, type CollabMoment, type CollabState } from '@shared/collab';
import type { AgentId, AgentSnapshot, Locale } from '@shared/types';
import { translate, type MessageKey } from '../../i18n';
import { formatClock } from '../../i18n/format';

export interface TodayRow {
  id: string;
  at: number;
  /** HH:MM, local */
  time: string;
  /** the colleague (selectable when still in the office) */
  agentId: AgentId | null;
  text: string;
  demo: boolean;
}

export interface TodayList {
  today: TodayRow[];
  yesterday: TodayRow[];
}

/** How a kind appears in the list: its own line, the outcome of a request's line, or not at all. */
const ROLE: Record<CollabKind, 'line' | 'outcome' | 'none'> = {
  handover: 'line',
  asksMe: 'line',
  delivery: 'line',
  workingWith: 'line',
  approved: 'outcome',
  longRun: 'outcome',
  notApproved: 'outcome',
  requestGone: 'outcome',
  awaySummary: 'none'
};

/** Local midnight of the day `at` falls on. */
export function startOfLocalDay(at: number): number {
  const d = new Date(at);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function buildToday(
  state: CollabState | undefined,
  now: number,
  agents: Readonly<Record<AgentId, AgentSnapshot>>,
  locale: Locale
): TodayList {
  const history = collabView(state, now).history;
  const todayStart = startOfLocalDay(now);
  const yesterdayStart = startOfLocalDay(todayStart - 1);
  const tr = (key: MessageKey, params?: Record<string, string | number>): string => translate(locale, key, params);

  const nameOf = (id: AgentId | null): string => (id ? agents[id]?.displayName : undefined) ?? tr('today.someone');
  const projectOf = (id: AgentId | null): string | undefined => (id ? agents[id]?.project.name : undefined) || undefined;

  /** the outcome of the request `ask`: the last outcome of that colleague before their next request */
  const outcomeOf = (ask: CollabMoment, index: number): CollabMoment | undefined => {
    let found: CollabMoment | undefined;
    for (let i = index + 1; i < history.length; i++) {
      const m = history[i]!;
      if (m.agentId !== ask.agentId) continue;
      const role = ROLE[m.kind];
      if (role === 'line' && m.kind === ask.kind) break; // the next request
      if (role === 'outcome') found = m;
    }
    return found;
  };

  /** a request: what was asked, and how it ended */
  const requestLine = (m: CollabMoment, index: number): string => {
    const name = nameOf(m.agentId);
    const asked = tr(m.reason === 'question' ? 'today.line.question' : 'today.line.permission', { name });
    const outcome = outcomeOf(m, index);
    let how: string | undefined;
    if (outcome) how = tr(`today.outcome.${outcome.kind}${outcome.kind === 'approved' && m.reason === 'question' ? 'Answer' : ''}` as MessageKey);
    else if (m.endAt === undefined) how = tr('today.outcome.open');
    return how ? tr('today.withOutcome', { line: asked, outcome: how }) : asked;
  };

  /** the words of each kind that has a line of its own (keys spelled as properties, see ROLE) */
  const LINE: Partial<Record<CollabKind, (m: CollabMoment, index: number) => string>> = {
    handover: (m) => {
      const name = nameOf(m.agentId);
      const project = projectOf(m.agentId);
      return project ? tr('today.line.handoverIn', { name, project }) : tr('today.line.handover', { name });
    },
    asksMe: requestLine,
    delivery: (m) => {
      const name = nameOf(m.agentId);
      const d = m.agentId ? agents[m.agentId]?.delivery : undefined;
      const file = d && d.at === m.startAt ? d.items?.[0]?.name : undefined;
      return file ? tr('today.line.deliveryFile', { name, file }) : tr('today.line.delivery', { name });
    },
    workingWith: (m) => tr('today.line.workingWith', { name: nameOf(m.agentId) })
  };

  const today: TodayRow[] = [];
  const yesterday: TodayRow[] = [];
  history.forEach((m, index) => {
    const line = ROLE[m.kind] === 'line' ? LINE[m.kind] : undefined;
    if (!line || m.startAt < yesterdayStart || m.startAt > now + 60_000) return;
    const demo = m.demo === true;
    const text = line(m, index);
    const row: TodayRow = {
      id: m.id,
      at: m.startAt,
      time: formatClock(m.startAt),
      agentId: m.agentId,
      text: demo ? tr('today.demo', { line: text }) : text,
      demo
    };
    (m.startAt >= todayStart ? today : yesterday).push(row);
  });
  const newestFirst = (a: TodayRow, b: TodayRow): number => b.at - a.at;
  return { today: today.sort(newestFirst), yesterday: yesterday.sort(newestFirst) };
}

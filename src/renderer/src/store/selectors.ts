/**
 * Derived data for the agent list (pure; unit-tested).
 */
import { attentionOf, buildRoster, countAttention, type AttentionLevel, type RosterEntry } from '@shared/attention';
import type { DepartmentInfo, DepartmentTheme, StaffDirectory } from '@shared/staff';
import { statusLabel } from '@shared/tools';
import type { AgentId, AgentSnapshot, Locale } from '@shared/types';
import { translate } from '../i18n';
import { agentPhrase } from '../i18n/agentText';
import { departmentById, staffOfAgent } from './staff';

export const OFFLINE_GROUP = '__offline__';

export interface ListRow {
  agent: AgentSnapshot;
  /** 1 = subagent shown under its parent */
  depth: 0 | 1;
}

export interface ListGroup {
  key: string;
  /** department name (else the project name); empty for the offline group (UI renders a localized title) */
  name: string;
  /** the folders of the agents in it, one per line (tooltip) */
  cwd: string;
  /** (v0.2.0) the department's theme (its icon); undefined = no department known, a plain folder */
  theme?: DepartmentTheme;
  offline: boolean;
  rows: ListRow[];
  /** (WP9) by attention level (TRUST.md §2.4): working for real (not "unconfirmed") */
  working: number;
  /** certain waits only */
  waiting: number;
  /** guessed waits, counted apart (light amber) */
  maybe: number;
  /** errored (red) */
  error: number;
  /** working by the last evidence, but silent for minutes (grey; never counted as working) */
  unconfirmed: number;
}

export function matchesQuery(a: AgentSnapshot, query: string, locale: Locale): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const hay = [
    a.displayName,
    a.title,
    a.role,
    a.project.name,
    a.project.gitBranch,
    a.currentTool?.summary,
    a.currentTool?.name,
    agentPhrase(a, locale)
  ];
  return hay.some((s) => typeof s === 'string' && s.toLowerCase().includes(q));
}

/**
 * Group agents by department (first-seen order; by project when the directory does not know the
 * agent yet), subagents directly under their parent, offline agents in a trailing "clocked out
 * today" group. A renamed department renames its group; the folders go to the tooltip.
 */
export function buildGroups(
  agents: Record<AgentId, AgentSnapshot>,
  order: AgentId[],
  query: string,
  locale: Locale,
  dir: StaffDirectory | null = null
): ListGroup[] {
  const list = order.map((id) => agents[id]).filter((a): a is AgentSnapshot => !!a);
  const deptOf = (a: AgentSnapshot): DepartmentInfo | undefined => departmentById(dir, a.departmentId ?? staffOfAgent(dir, a)?.departmentId);
  const visible = list.filter((a) => matchesQuery(a, query, locale) || matchesQuery({ ...a, project: { ...a.project, name: deptOf(a)?.name ?? '' } }, query, locale));
  const visibleIds = new Set(visible.map((a) => a.id));

  const groups = new Map<string, ListGroup>();
  const offline: ListGroup = { key: OFFLINE_GROUP, name: '', cwd: '', offline: true, rows: [], working: 0, waiting: 0, maybe: 0, error: 0, unconfirmed: 0 };
  const groupOf = (a: AgentSnapshot): ListGroup => {
    if (a.status === 'offline') return offline;
    const d = deptOf(a);
    const key = d ? `dept:${d.id}` : a.project.key;
    let g = groups.get(key);
    if (!g) {
      g = d
        ? { key, name: d.name, cwd: '', theme: d.theme, offline: false, rows: [], working: 0, waiting: 0, maybe: 0, error: 0, unconfirmed: 0 }
        : { key, name: a.project.name, cwd: '', offline: false, rows: [], working: 0, waiting: 0, maybe: 0, error: 0, unconfirmed: 0 };
      groups.set(key, g);
    }
    return g;
  };

  const childrenOf = new Map<AgentId, AgentSnapshot[]>();
  for (const a of visible) {
    if (a.kind !== 'subagent' || !a.parentId) continue;
    const parent = agents[a.parentId];
    // nest only when the parent row is shown in the same group
    if (!parent || !visibleIds.has(parent.id) || groupOf(parent) !== groupOf(a)) continue;
    const arr = childrenOf.get(a.parentId) ?? [];
    arr.push(a);
    childrenOf.set(a.parentId, arr);
  }
  const nested = new Set<AgentId>();
  for (const kids of childrenOf.values()) for (const k of kids) nested.add(k.id);

  for (const a of visible) {
    if (nested.has(a.id)) continue;
    const g = groupOf(a);
    g.rows.push({ agent: a, depth: 0 });
    for (const child of childrenOf.get(a.id) ?? []) g.rows.push({ agent: child, depth: 1 });
  }

  const result = [...groups.values()].filter((g) => g.rows.length > 0);
  // (v0.2.0) badges count like the top bar (TRUST.md §2.6): a lead and their interns are one person
  for (const g of result) {
    g.cwd = [...new Set(g.rows.map((r) => r.agent.project.cwd))].join('\n');
    const c = countAttention(buildRoster(g.rows.map((r) => r.agent)));
    g.working = c.working;
    g.waiting = c.waiting;
    g.maybe = c.maybeWaiting;
    g.error = c.error;
    g.unconfirmed = c.unconfirmed;
  }
  if (offline.rows.length > 0) result.push(offline);
  return result;
}

/** Ids in display order, skipping collapsed groups (for keyboard navigation). */
export function navigableIds(groups: ListGroup[], collapsed: Record<string, boolean>): AgentId[] {
  const ids: AgentId[] = [];
  for (const g of groups) {
    if (collapsed[g.key]) continue;
    for (const r of g.rows) ids.push(r.agent.id);
  }
  return ids;
}

/** Agents the office should show as present (for the empty state). */
export function presentCount(agents: Record<AgentId, AgentSnapshot>): number {
  let n = 0;
  for (const a of Object.values(agents)) if (a.status !== 'offline') n += 1;
  return n;
}

/** First waiting agent in display order. */
export function firstWaiting(agents: Record<AgentId, AgentSnapshot>, order: AgentId[]): AgentId | null {
  for (const id of order) if (agents[id]?.status === 'waiting') return id;
  return null;
}

/**
 * (v0.2.0) The top bar counts the way the info screen, the widget and the tray do (TRUST.md §2.6):
 * `countAttention(buildRoster(...))`, a lead and their interns are one person.
 */
export function officeRoster(agents: Record<AgentId, AgentSnapshot>): RosterEntry[] {
  return buildRoster(Object.values(agents));
}

/**
 * The person a top-bar counter jumps to: the first entry at exactly that level, in roster order
 * (waited longest first); the intern who made the lead wait, when it was them.
 */
export function firstAtLevel(roster: readonly RosterEntry[], level: AttentionLevel): AgentId | null {
  const e = roster.find((x) => x.level === level);
  return e ? (e.urgentChild?.id ?? e.agent.id) : null;
}

/**
 * (WP9) The legend look of an agent in the office (`st-…` class): its attention level, the same
 * one the widget draws (TRUST.md §2.6) — a guessed wait is light amber, "unconfirmed" grey, an
 * unseen delivery blue (also when the agent is idle or resting), and a finished turn the user has
 * already seen is calm, not "just finished".
 */
export type LegendTone = AttentionLevel;

export function toneOf(a: AgentSnapshot): LegendTone {
  return attentionOf(a);
}

/** The status word for that look: "可能在等你" / "暂时无法确认" / "交付待看" / "休息中" / "空闲" … */
export function toneLabel(a: AgentSnapshot, locale: Locale): string {
  const level = attentionOf(a);
  switch (level) {
    case 'maybeWaiting':
    case 'unconfirmed':
    case 'delivered':
      return translate(locale, `wdg.level.${level}`);
    case 'calm':
      return a.status === 'resting' ? statusLabel('resting', locale) : translate(locale, 'wdg.level.calm');
    default:
      return statusLabel(a.status, locale);
  }
}

/**
 * Derived data for the agent list (pure; unit-tested).
 */
import { attentionOf } from '@shared/attention';
import type { AgentId, AgentSnapshot, Locale } from '@shared/types';
import { agentPhrase } from '../i18n/agentText';

export const OFFLINE_GROUP = '__offline__';

export interface ListRow {
  agent: AgentSnapshot;
  /** 1 = subagent shown under its parent */
  depth: 0 | 1;
}

export interface ListGroup {
  key: string;
  /** project name; empty for the offline group (UI renders a localized title) */
  name: string;
  /** project cwd (tooltip) */
  cwd: string;
  offline: boolean;
  rows: ListRow[];
  working: number;
  waiting: number;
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
 * Group agents by project (first-seen order), subagents directly under their parent,
 * offline agents in a trailing "clocked out today" group.
 */
export function buildGroups(
  agents: Record<AgentId, AgentSnapshot>,
  order: AgentId[],
  query: string,
  locale: Locale
): ListGroup[] {
  const list = order.map((id) => agents[id]).filter((a): a is AgentSnapshot => !!a);
  const visible = list.filter((a) => matchesQuery(a, query, locale));
  const visibleIds = new Set(visible.map((a) => a.id));

  const groups = new Map<string, ListGroup>();
  const offline: ListGroup = { key: OFFLINE_GROUP, name: '', cwd: '', offline: true, rows: [], working: 0, waiting: 0 };
  const groupOf = (a: AgentSnapshot): ListGroup => {
    if (a.status === 'offline') return offline;
    let g = groups.get(a.project.key);
    if (!g) {
      g = { key: a.project.key, name: a.project.name, cwd: a.project.cwd, offline: false, rows: [], working: 0, waiting: 0 };
      groups.set(a.project.key, g);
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
  for (const g of result) {
    for (const r of g.rows) {
      if (r.agent.status === 'working') g.working += 1;
      else if (r.agent.status === 'waiting') g.waiting += 1;
    }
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

/** (WP9) top-bar counters by attention level: certain and guessed waits apart (TRUST.md §2.4) */
export interface LevelCounters {
  working: number;
  waiting: number;
  maybeWaiting: number;
  unconfirmed: number;
  idle: number;
}

export function levelCounters(agents: Record<AgentId, AgentSnapshot>): LevelCounters {
  const c: LevelCounters = { working: 0, waiting: 0, maybeWaiting: 0, unconfirmed: 0, idle: 0 };
  for (const a of Object.values(agents)) {
    switch (attentionOf(a)) {
      case 'working':
        c.working++;
        break;
      case 'waiting':
        c.waiting++;
        break;
      case 'maybeWaiting':
        c.maybeWaiting++;
        break;
      case 'unconfirmed':
        c.unconfirmed++;
        break;
      case 'delivered':
      case 'calm':
        c.idle++;
        break;
      default:
        break;
    }
  }
  return c;
}

/**
 * (WP9) CSS tone of an agent in the office (`st-…`): its status, except the two looks that only
 * exist as attention levels — a guessed wait ('maybeWaiting') and 'unconfirmed'.
 */
export function toneOf(a: AgentSnapshot): AgentSnapshot['status'] | 'maybeWaiting' | 'unconfirmed' {
  if (a.status === 'waiting' && a.waiting && !a.waiting.certain) return 'maybeWaiting';
  if (a.status === 'working' && a.unconfirmedSince !== undefined) return 'unconfirmed';
  return a.status;
}

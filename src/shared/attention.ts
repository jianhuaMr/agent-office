/**
 * "Who needs me?" — the attention model shared by the widget (all forms), the tray and the
 * office. Owned by the architect. Pure functions, no Electron / DOM.
 *
 * One rule set, so every surface agrees on who is shown first and how they are drawn:
 *
 *   rank  level           meaning                                         pose in the widget
 *   0     'waiting'       certainly waiting for the user (hook / SDK)     raises a hand, "!"
 *   1     'error'         last turn failed; stopped until the user acts   sweats, red "×"
 *   2     'maybeWaiting'  heuristically waiting (no hooks)                raises a hand, "?"
 *   3     'delivered'     finished a turn the user has not looked at yet  holds a document
 *   4     'unconfirmed'   (WP9) working, but no fresh evidence            sits still, grey "?"
 *   5     'working'       thinking or running a tool                      works at the desk
 *   6     'calm'          idle / resting, nothing unseen                  idle life / sleeps
 *   7     'offline'       left the office                                 (not shown)
 *
 * "Needs me" = rank <= 2. A subagent never has its own entry in the widget: its level rolls up
 * to its parent (a subagent's permission prompt shows up in the parent's terminal).
 *
 * (WP9, docs/TRUST.md §2.3–§2.4) 'unconfirmed' never counts as "needs me": it says "we cannot
 * tell right now", not "come and look". 'maybeWaiting' stays a guess: every user-facing count
 * keeps it apart from the certain 'waiting'.
 */
import type { AgentId, AgentSnapshot } from './types';

export type AttentionLevel =
  | 'waiting'
  | 'error'
  | 'maybeWaiting'
  | 'delivered'
  | 'unconfirmed'
  | 'working'
  | 'calm'
  | 'offline';

export const ATTENTION_RANK: Record<AttentionLevel, number> = {
  waiting: 0,
  error: 1,
  maybeWaiting: 2,
  delivered: 3,
  unconfirmed: 4,
  working: 5,
  calm: 6,
  offline: 7
};

/** Attention level of one agent, ignoring its subagents. */
export function attentionOf(a: AgentSnapshot): AttentionLevel {
  switch (a.status) {
    case 'offline':
      return 'offline';
    case 'waiting':
      return a.waiting?.certain === false ? 'maybeWaiting' : 'waiting';
    case 'error':
      return 'error';
    case 'working':
      return a.unconfirmedSince !== undefined ? 'unconfirmed' : 'working';
    case 'done':
    case 'idle':
    case 'resting':
      return a.delivery ? 'delivered' : 'calm';
  }
}

export function needsMe(level: AttentionLevel): boolean {
  return ATTENTION_RANK[level] <= ATTENTION_RANK.maybeWaiting;
}

function moreUrgent(a: AttentionLevel, b: AttentionLevel): AttentionLevel {
  return ATTENTION_RANK[a] <= ATTENTION_RANK[b] ? a : b;
}

/** One main agent as the widget shows it: its own level merged with its subagents'. */
export interface RosterEntry {
  agent: AgentSnapshot;
  /** most urgent of the agent's own level and its present subagents' levels */
  level: AttentionLevel;
  /** present (non-offline) subagents */
  children: AgentSnapshot[];
  /** the subagent that made `level` more urgent than the agent's own, if any */
  urgentChild?: AgentSnapshot;
  /** epoch ms used to order entries of the same level (see `compareRoster`) */
  since: number;
}

/**
 * Main agents with their subagents rolled up, offline ones dropped, ordered by `compareRoster`.
 * A subagent whose parent is unknown / offline becomes its own entry (never lost).
 */
export function buildRoster(agents: readonly AgentSnapshot[]): RosterEntry[] {
  const byId = new Map<AgentId, AgentSnapshot>();
  for (const a of agents) byId.set(a.id, a);
  const children = new Map<AgentId, AgentSnapshot[]>();
  const tops: AgentSnapshot[] = [];
  for (const a of agents) {
    if (a.status === 'offline') continue;
    const parent = a.kind === 'subagent' && a.parentId ? byId.get(a.parentId) : undefined;
    if (parent && parent.status !== 'offline') {
      const list = children.get(parent.id) ?? [];
      list.push(a);
      children.set(parent.id, list);
    } else {
      tops.push(a);
    }
  }
  const entries = tops.map((agent): RosterEntry => {
    const kids = children.get(agent.id) ?? [];
    let level = attentionOf(agent);
    let urgentChild: AgentSnapshot | undefined;
    for (const k of kids) {
      const kl = attentionOf(k);
      // only "needs me" levels of a subagent escalate the parent
      if (needsMe(kl) && moreUrgent(kl, level) === kl && kl !== level) {
        level = kl;
        urgentChild = k;
      }
    }
    const ref = urgentChild ?? agent;
    const since = levelSince(level, ref);
    return { agent, level, children: kids, urgentChild, since };
  });
  return entries.sort(compareRoster);
}

/**
 * Epoch ms a level started for `a`, the snapshot the level comes from: the delivery time for
 * 'delivered', the moment the evidence went stale for 'unconfirmed', else `statusSince`.
 */
export function levelSince(level: AttentionLevel, a: AgentSnapshot): number {
  if (level === 'delivered') return a.delivery?.at ?? a.statusSince;
  if (level === 'unconfirmed') return a.unconfirmedSince ?? a.statusSince;
  return a.statusSince;
}

/**
 * Order: rank; then within a level —
 *   waiting / maybeWaiting / error : waited longest first (oldest `since`)
 *   delivered                      : most recent delivery first
 *   unconfirmed                    : unconfirmed longest first (oldest `since`)
 *   working                        : longest-running turn first (oldest `since`)
 *   calm                           : most recently active first
 * then display name, then id (stable).
 */
export function compareRoster(a: RosterEntry, b: RosterEntry): number {
  const r = ATTENTION_RANK[a.level] - ATTENTION_RANK[b.level];
  if (r !== 0) return r;
  let d = 0;
  if (a.level === 'delivered') d = b.since - a.since;
  else if (a.level === 'calm') d = b.agent.lastActivityAt - a.agent.lastActivityAt;
  else d = a.since - b.since;
  if (d !== 0) return d;
  const n = a.agent.displayName.localeCompare(b.agent.displayName);
  return n !== 0 ? n : a.agent.id < b.agent.id ? -1 : a.agent.id > b.agent.id ? 1 : 0;
}

export interface AttentionCounts {
  waiting: number;
  error: number;
  maybeWaiting: number;
  delivered: number;
  unconfirmed: number;
  working: number;
  calm: number;
  /** waiting + error + maybeWaiting (show `waiting` and `maybeWaiting` apart, TRUST.md §2.4) */
  needsMe: number;
  /** present main entries */
  total: number;
}

/** Counts over roster entries (main agents, subagents rolled up). */
export function countAttention(entries: readonly RosterEntry[]): AttentionCounts {
  const c: AttentionCounts = { waiting: 0, error: 0, maybeWaiting: 0, delivered: 0, unconfirmed: 0, working: 0, calm: 0, needsMe: 0, total: 0 };
  for (const e of entries) {
    if (e.level === 'offline') continue;
    c[e.level] += 1;
    c.total += 1;
    if (needsMe(e.level)) c.needsMe += 1;
  }
  return c;
}

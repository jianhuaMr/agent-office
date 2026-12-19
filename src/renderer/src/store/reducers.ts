/**
 * Pure state transitions for the renderer store (no React, no zustand, no DOM) — unit-tested.
 */
import type { CollabState } from '@shared/collab';
import type { AgentId, AgentSnapshot, AgentsUpdate, FeedItem, OfficeStats } from '@shared/types';

export const FEED_LIMIT = 200;
export const TOAST_LIMIT = 3;

export interface AgentsSlice {
  agents: Record<AgentId, AgentSnapshot>;
  /** stable display order: first-seen order, removed ids dropped */
  order: AgentId[];
  stats: OfficeStats;
  /** last applied `AgentsUpdate.seq` (-1 = nothing applied yet) */
  seq: number;
  /**
   * (v0.3.0) the collaboration record as last sent (an update carries it only when it changed);
   * read it only through `collabView` (src/shared/collab.ts)
   */
  collab?: CollabState;
}

export function emptyStats(): OfficeStats {
  return {
    working: 0,
    waiting: 0,
    idle: 0,
    offline: 0,
    total: 0,
    today: {
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      toolCalls: 0,
      sessions: 0,
      edits: 0,
      commands: 0
    }
  };
}

export function initialAgentsSlice(): AgentsSlice {
  return { agents: {}, order: [], stats: emptyStats(), seq: -1 };
}

/**
 * Apply an `AgentsUpdate`. Updates whose `seq` is not newer than the last applied one are
 * stale and ignored (the same slice object is returned so callers can detect it).
 * Order of application: `full` (replace) → `upserts` → `removed`.
 */
export function applyAgentsUpdate(prev: AgentsSlice, u: AgentsUpdate): AgentsSlice {
  if (u.seq <= prev.seq) return prev;
  let agents: Record<AgentId, AgentSnapshot>;
  let order: AgentId[];
  if (u.full) {
    agents = {};
    for (const a of u.full) agents[a.id] = a;
    // keep the previous relative order of agents that survive, append newcomers
    order = prev.order.filter((id) => id in agents);
    const seen = new Set(order);
    for (const a of u.full) {
      if (!seen.has(a.id)) {
        seen.add(a.id);
        order.push(a.id);
      }
    }
  } else {
    agents = { ...prev.agents };
    order = prev.order.slice();
  }
  for (const a of u.upserts ?? []) {
    if (!(a.id in agents)) order.push(a.id);
    agents[a.id] = a;
  }
  if (u.removed && u.removed.length > 0) {
    for (const id of u.removed) delete agents[id];
    order = order.filter((id) => id in agents);
  }
  const collab = u.collab ?? prev.collab;
  return { agents, order, stats: u.stats, seq: u.seq, ...(collab ? { collab } : {}) };
}

export interface SelectionState {
  selectedId: AgentId | null;
  followId: AgentId | null;
}

/** Drop selection / follow targets that no longer exist. Returns `sel` itself if unchanged. */
export function reconcileSelection(sel: SelectionState, agents: Record<AgentId, AgentSnapshot>): SelectionState {
  const selectedId = sel.selectedId && sel.selectedId in agents ? sel.selectedId : null;
  const followId = sel.followId && sel.followId in agents ? sel.followId : null;
  return selectedId === sel.selectedId && followId === sel.followId ? sel : { selectedId, followId };
}

/** Newest first, de-duplicated by id, capped to `limit`. */
export function pushFeed(feed: FeedItem[], item: FeedItem, limit = FEED_LIMIT): FeedItem[] {
  const rest = feed.filter((f) => f.id !== item.id);
  rest.unshift(item);
  return rest.length > limit ? rest.slice(0, limit) : rest;
}

/** Newest first; at most `limit` (oldest dropped). */
export function pushCapped<T extends { id: string }>(list: T[], item: T, limit: number): T[] {
  const next = [item, ...list.filter((x) => x.id !== item.id)];
  return next.length > limit ? next.slice(0, limit) : next;
}

/** The previous/next id in `ids` relative to `current` (wraps around). */
export function neighborId(ids: AgentId[], current: AgentId | null, dir: 1 | -1): AgentId | null {
  if (ids.length === 0) return null;
  const i = current ? ids.indexOf(current) : -1;
  if (i < 0) return dir === 1 ? (ids[0] ?? null) : (ids[ids.length - 1] ?? null);
  return ids[(i + dir + ids.length) % ids.length] ?? null;
}

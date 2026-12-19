/**
 * State machine, status primitives: the moves every handler is made of (set a status, go offline
 * or come back, open / close a turn, keep the activity in step with the open tools), the freshness
 * of the evidence ("unconfirmed", docs/TRUST.md §2.3) and the linking of subagents to the call that
 * started them. PURE TS.
 */
import type { NormalizedEventType } from '@shared/events';
import type { AgentActivity, AgentStatus, ToolCall } from '@shared/types';
import { newWork, type AgentState, type Delegation, type Live } from '../agentState';
import { REGISTRY_TIMING } from '../config';
import { clip } from '../helpers';
import { RegistryStore } from './store';

/** (WP9) activities whose tools may run for many minutes without any transcript growth */
export const LONG_ACTIVITIES: ReadonlySet<AgentActivity> = new Set(['running', 'browsing', 'delegating']);

export class StatusLayer extends RegistryStore {
  /** newest evidence of an agent: its own, or any present subagent's */
  protected evidenceAt(a: AgentState): number {
    let t = a.lastActivityAt;
    if (a.kind === 'main') {
      for (const c of this.agents.values()) {
        if (c.parentId === a.id && c.status !== 'offline' && c.lastActivityAt > t) t = c.lastActivityAt;
      }
    }
    return t;
  }

  /** how long a working agent may go without evidence before it is 'unconfirmed' */
  protected staleAfterMs(a: AgentState): number {
    for (const t of a.open.values()) if (LONG_ACTIVITIES.has(t.activity)) return REGISTRY_TIMING.unconfirmedLongToolMs;
    return REGISTRY_TIMING.unconfirmedMs;
  }

  /** set / clear `unconfirmedSince` for `now` (TRUST.md §2.3) */
  protected refreshUnconfirmed(a: AgentState, now: number): void {
    let next: number | undefined;
    if (a.status === 'working') {
      const evidence = this.evidenceAt(a);
      const limit = this.staleAfterMs(a);
      if (now - evidence >= limit) next = evidence + limit;
      // (v0.3.0) an unanswered request that may be running now: unconfirmed whatever else arrives
      if (a.longRun && (next === undefined || a.longRun.since < next)) next = a.longRun.since;
    }
    if (next !== a.unconfirmedSince) {
      a.unconfirmedSince = next;
      this.markDirty(a);
    }
  }

  protected clearUnconfirmedIfFresh(a: AgentState): void {
    if (a.unconfirmedSince === undefined) return;
    if (a.status === 'working' && a.longRun) return;
    if (a.status !== 'working' || this.evidenceAt(a) + this.staleAfterMs(a) > a.unconfirmedSince) {
      a.unconfirmedSince = undefined;
      this.markDirty(a);
    }
  }

  protected bumpActivity(a: AgentState, at: number, type: NormalizedEventType): void {
    if (at > a.lastActivityAt) a.lastActivityAt = at;
    if (at < a.createdAt) a.createdAt = at;
    a.lastSemantic = type;
  }

  protected reviveIfOffline(a: AgentState, at: number, live: Live): boolean {
    if (a.status !== 'offline') return false;
    a.endedAt = undefined;
    a.status = 'idle';
    a.statusSince = at;
    a.turnOpen = false;
    // back in the office: who it is now is settled before any feed item names it
    if (live) this.identifyArriving(a);
    return true;
  }

  protected openTurnIfClosed(a: AgentState, at: number): void {
    if (a.turnOpen) return;
    a.turnOpen = true;
    a.turnStartedAt = at;
    // a turn without a prompt continues the current unit of work (late block, auto-continuation)
    if (!a.work) a.work = newWork(at);
  }

  protected closeOpenTools(a: AgentState): void {
    a.open.clear();
    a.toolInputs.clear();
    a.currentTool = undefined;
  }

  protected syncActivityFromOpenTools(a: AgentState): void {
    let last: ToolCall | undefined;
    for (const t of a.open.values()) last = t;
    if (last) {
      a.currentTool = last;
      a.activity = last.activity;
    } else {
      a.currentTool = undefined;
      a.activity = 'thinking';
    }
  }

  protected setStatus(
    a: AgentState,
    status: AgentStatus,
    at: number,
    _live: Live,
    timelineText?: string,
    skipTimeline = false
  ): void {
    if (a.status === status) return;
    a.status = status;
    a.statusSince = at;
    if (status !== 'working') {
      a.unconfirmedSince = undefined;
      a.longRun = undefined;
    }
    if (status !== 'working' && status !== 'waiting') a.activity = 'none';
    // the error is history once the agent does something again (going offline keeps it)
    if (status !== 'error' && status !== 'offline') a.lastError = undefined;
    if (!skipTimeline && (status === 'done' || status === 'resting' || status === 'offline')) {
      this.addTimeline(a, 'status', timelineText ?? status, at, undefined, status);
    }
  }

  protected goOffline(a: AgentState, at: number, live: Live): void {
    if (a.status === 'offline') return;
    a.turnOpen = false;
    a.turnClosedAt = Math.max(a.turnClosedAt ?? at, at);
    this.closeOpenTools(a);
    this.collab.waitGone(a, 'went.offline', at, undefined, live);
    a.waiting = undefined;
    a.waitToolId = undefined;
    a.guessFeed = undefined;
    a.delivery = undefined; // an agent that leaves takes its unseen delivery with it
    a.pendingDeliveryAt = undefined;
    this.setStatus(a, 'offline', at, live);
    a.activity = 'none';
    this.markDirty(a);
    if (live) this.feed(a, 'left', 'info', at, a.project.name ? { project: a.project.name } : {});
    // children leave with their parent
    if (a.kind === 'main') {
      for (const c of this.agents.values()) {
        if (c.parentId === a.id && c.status !== 'offline') this.goOffline(c, at, live);
      }
    }
  }

  /** (WP9) the session ended: the agent and its subagents stay gone (see `endedAt`) */
  protected markEnded(a: AgentState, at: number): void {
    a.endedAt = at;
    if (a.kind !== 'main') return;
    for (const c of this.agents.values()) if (c.parentId === a.id) c.endedAt = at;
  }

  protected link(child: AgentState): void {
    if (child.kind !== 'subagent' || !child.parentId || child.linkedToolUseId) return;
    const parent = this.agents.get(child.parentId);
    if (!parent) return;
    let d: Delegation | undefined;
    if (child.parentToolUseId) {
      d = parent.delegations.find((x) => x.toolUseId === child.parentToolUseId);
      if (d?.childId && d.childId !== child.id) d = undefined;
    } else {
      // fallback: the parent's most recent unmatched Agent/Task call that started before the child
      for (let i = parent.delegations.length - 1; i >= 0; i--) {
        const x = parent.delegations[i];
        if (x && !x.childId && x.at <= child.createdAt + 2_000) {
          d = x;
          break;
        }
      }
    }
    if (!d) return;
    d.childId = child.id;
    child.linkedToolUseId = d.toolUseId;
    if (!child.title && d.description) child.title = clip(d.description, 200);
    if (!child.description && d.description) child.description = clip(d.description, 200);
    if (!child.role && d.subagentType) child.role = d.subagentType;
    this.markDirty(child);
  }

  protected unlink(child: AgentState): void {
    if (!child.parentId || !child.linkedToolUseId) return;
    const parent = this.agents.get(child.parentId);
    const d = parent?.delegations.find((x) => x.toolUseId === child.linkedToolUseId);
    if (d && d.childId === child.id) delete d.childId;
    child.linkedToolUseId = undefined;
  }

  protected linkChildrenOf(parent: AgentState): void {
    const children = [...this.agents.values()]
      .filter((c) => c.parentId === parent.id && !c.linkedToolUseId)
      .sort((x, y) => x.createdAt - y.createdAt);
    // explicit ids first, then time-based pairing
    for (const c of children) if (c.parentToolUseId) this.link(c);
    for (const c of children) if (!c.parentToolUseId) this.link(c);
  }
}

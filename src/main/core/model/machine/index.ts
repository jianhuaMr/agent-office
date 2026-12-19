/**
 * Layer (b) of the state core — the per-session state machine (docs/STATE-TABLE.md is its only
 * rule book). `apply` routes one admitted event to the handler of its row; `applyTimers` moves
 * sessions along with time (done → idle → resting → offline, guessed permission waits,
 * "unconfirmed", removal). The handlers live in the layers below (see store.ts). PURE TS.
 */
import { agentIdOf, type NormalizedEvent } from '@shared/events';
import type { Live } from '../agentState';
import { DELIVERY_KEEP_MS, REGISTRY_TIMING } from '../config';
import { ACTIVITY_EVENTS, admit, createsAgent, isUnknownSignal, revivesEnded } from '../intake';
import { LifecycleLayer } from './lifecycle';

export class SessionMachine extends LifecycleLayer {
  protected apply(e: NormalizedEvent): void {
    const admitted = admit(e, () => this.clock());
    if (!admitted) return;
    const { ev, at, live } = admitted;
    if (ev.source === 'hook') {
      const prev = this.hookSeen.get(ev.ref.sessionId) ?? 0;
      this.hookSeen.set(ev.ref.sessionId, Math.max(prev, at));
    }

    const id = agentIdOf(ev.ref);
    let a = this.agents.get(id);
    let created = false;
    if (!a) {
      if (!createsAgent(ev.type)) return;
      // (WP9) a session that ended does not grow new subagents (late lines of a killed CLI)
      if (ev.ref.subagentId && this.agents.get(ev.ref.sessionId)?.endedAt !== undefined) return;
      a = this.createAgent(ev);
      created = true;
    }

    // (v0.2.0) a session that ended before the app (re)started: end it where it ended
    this.applyPersistedEnd(a, ev.at);
    if (at > a.lastSeenAt) a.lastSeenAt = at;
    // (WP9) ended means ended: only a later prompt / session start brings the agent back; any
    // other late event may record usage and history, never reopen a turn or change the status
    if (a.endedAt !== undefined && !revivesEnded(a, ev)) {
      this.recordAfterEnd(a, ev, live);
      if (ev.configDir && !a.configDir) a.configDir = ev.configDir;
      this.markDirty(a);
      return;
    }

    switch (ev.type) {
      case 'session.meta':
        this.onSessionMeta(a, ev, live);
        break;
      case 'subagent.meta':
        this.onSubagentMeta(a, ev);
        break;
      case 'user.prompt':
        this.onPrompt(a, ev, live);
        break;
      case 'assistant.thinking':
      case 'assistant.text':
        this.onAssistant(a, ev, live);
        break;
      case 'tool.start':
        this.onToolStart(a, ev, live);
        break;
      case 'tool.end':
        this.onToolEnd(a, ev, live);
        break;
      case 'usage':
        this.onUsage(a, ev);
        break;
      case 'turn.end':
        this.onTurnEnd(a, ev, live);
        break;
      case 'waiting':
        this.onWaiting(a, ev, live);
        break;
      case 'waiting.cleared':
        this.onWaitingCleared(a, ev);
        break;
      case 'todos':
        this.onTodos(a, ev);
        break;
      case 'session.end':
        this.onSessionEnd(a, ev, live);
        break;
      case 'heartbeat':
        this.onHeartbeat(a, ev);
        break;
      default:
        break;
    }

    // (WP9) every event of the session is evidence it is alive (TRUST.md §2.3) — except its end
    // and (v0.3.0) a signal we cannot read (docs/STATE-TABLE.md row unknown)
    if (ev.type !== 'session.end' && !isUnknownSignal(ev) && at > a.lastActivityAt) {
      a.lastActivityAt = at;
    }
    if (ev.configDir && !a.configDir) a.configDir = ev.configDir;
    // (WP12) the staff directory: work days, and the persistent identity of a live agent (before
    // its arrival is announced, so the feed already says who it is)
    if (this.staff && a.origin !== 'demo') {
      if (ACTIVITY_EVENTS.has(ev.type)) this.staffCall(() => this.staff!.activity(a!.id, at));
      if (!a.identity && live) this.identifyArriving(a);
    }
    if (created) this.afterCreate(a, live, ev);
    // fresh evidence clears "unconfirmed" at once (for the agent and its parent: a subagent at
    // work means its parent is waiting for it)
    this.clearUnconfirmedIfFresh(a);
    if (a.parentId) {
      const parent = this.agents.get(a.parentId);
      if (parent) this.clearUnconfirmedIfFresh(parent);
    }
    this.markDirty(a);
  }

  protected applyTimers(now: number, live: Live): void {
    const th = this.thresholds;
    const doneMs = th.doneHoldSeconds * 1000;
    const restMs = th.restingAfterMinutes * 60_000;
    const activeMs = th.activeWindowMinutes * 60_000;
    const historyMs = th.historyHours * 3_600_000;
    // Transitions whose threshold was crossed long ago are catch-up (state rebuilt from
    // history, a newly discovered file, ...): apply them silently.
    const liveAt = (crossing: number): Live => live && now - crossing <= REGISTRY_TIMING.catchUpMs;

    // parents first so their children can follow them offline in the same pass
    const ordered = [...this.agents.values()].sort((x, y) => (x.kind === y.kind ? 0 : x.kind === 'main' ? -1 : 1));
    for (const a of ordered) {
      if (!this.agents.has(a.id)) continue;
      const idleFor = now - a.lastActivityAt;

      if (a.status === 'offline') {
        if (idleFor >= historyMs) this.removeAgent(a.id);
        continue;
      }

      // (v0.3.0) a PermissionRequest guess still standing after a reorder window is announced
      // (as a guess: never notified, see onWaiting)
      if (a.guessFeed && now >= a.guessFeed.at + REGISTRY_TIMING.reorderWindowMs) {
        const g = a.guessFeed;
        a.guessFeed = undefined;
        if (a.status === 'waiting' && a.waiting?.certain === false) this.feed(a, 'waiting', 'warning', g.at, g.params);
      }

      // an unseen delivery expires after DELIVERY_KEEP_HOURS
      const keptAt = a.delivery?.at ?? a.pendingDeliveryAt;
      const keepUntil = keptAt !== undefined ? keptAt + DELIVERY_KEEP_MS : undefined;
      if (a.delivery && now - a.delivery.at >= DELIVERY_KEEP_MS) {
        a.delivery = undefined;
        this.markDirty(a);
      }

      // offline without activity (a certain wait keeps its seat longer: the user may be away;
      // so does an unseen delivery, until it expires)
      // (v0.3.0) so does a request now "maybe running" (row wait.long): the dialog may still be open
      const offlineMs =
        (a.status === 'waiting' && a.waiting?.certain) || a.longRun ? Math.max(REGISTRY_TIMING.certainWaitOfflineMinMs, activeMs * 4) : activeMs;
      // (v0.3.0) signals we cannot read keep a live session present (but never "working")
      let offlineAt = Math.max(a.lastActivityAt, a.lastSeenAt) + offlineMs;
      if (keepUntil !== undefined) offlineAt = Math.max(offlineAt, keepUntil);
      if (now >= offlineAt) {
        const crossing = Math.min(now, offlineAt);
        this.goOffline(a, crossing, liveAt(crossing));
        if (idleFor >= historyMs) this.removeAgent(a.id);
        continue;
      }

      if (a.kind === 'subagent') {
        const parent = a.parentId ? this.agents.get(a.parentId) : undefined;
        if (parent && parent.status === 'offline') {
          const crossing = Math.max(parent.statusSince, a.lastActivityAt);
          this.goOffline(a, Math.min(now, crossing), liveAt(crossing));
          continue;
        }
        if (
          (a.status === 'done' || a.status === 'idle' || a.status === 'resting' || a.status === 'error') &&
          idleFor >= REGISTRY_TIMING.subagentOfflineMs
        ) {
          const crossing = Math.min(now, a.lastActivityAt + REGISTRY_TIMING.subagentOfflineMs);
          this.goOffline(a, crossing, liveAt(crossing));
          continue;
        }
      }

      if (a.status === 'done' && now - a.statusSince >= doneMs) {
        this.setStatus(a, 'idle', Math.min(now, a.statusSince + doneMs), live);
        this.markDirty(a);
      }
      if (a.status === 'idle' && idleFor >= restMs) {
        this.setStatus(a, 'resting', Math.min(now, a.lastActivityAt + restMs), live);
        this.markDirty(a);
      }
      if (a.status === 'working') this.applyPermissionHeuristic(a, now, live);
      // (v0.3.0) a certain wait unanswered for a minute on a call that may run long: maybe running
      else if (a.status === 'waiting') this.applyLongRun(a, now, live);
      this.refreshUnconfirmed(a, now);
    }
    // (v0.3.0) layer (c): a back-and-forth fades
    this.collab.tick(now);
  }
}

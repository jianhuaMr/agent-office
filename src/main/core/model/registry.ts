/**
 * AgentRegistry — turns `NormalizedEvent`s (transcript, hooks, demo) into `AgentSnapshot`s,
 * timelines, feed items and office stats. This file is the public face; the work is done in
 * layers (docs/DESIGN.md §5.4):
 *
 *   signal intake              intake.ts      admit, order, de-duplicate (reorder window)
 *   per-session state machine  machine/*.ts   follows docs/STATE-TABLE.md
 *   collaboration record       collab.ts      what happened between the person and a colleague
 *   view model                 view.ts        snapshots, stats, presence for the windows
 *
 * PURE TS: no Node/Electron imports (the renderer may reuse this module for browser
 * simulations). Time comes from the injected clock (`now`) and timer functions.
 */
import type { AgentId, AgentsUpdate, AgentSnapshot, FeedItem, Locale, TimelineEntry } from '@shared/types';
import type { NormalizedEvent } from '@shared/events';
import type { DeliveryItem } from '@shared/delivery';
import { awayDigestIds, type CollabState } from '@shared/collab';
import type { AgentState } from './agentState';
import { DEFAULT_THRESHOLDS, SEEN_DELIVERY_OPEN_MS, type RegistryThresholds } from './config';
import type { AgentIdentity, AgentPresence } from './identity';
import { uniqueDisplayName } from './names';
import { SessionMachine } from './machine';

export {
  DEFAULT_THRESHOLDS,
  DELIVERY_FILES_MAX,
  DELIVERY_KEEP_MS,
  DELIVERY_SUMMARY_MAX,
  DELIVERY_TEXT_MAX,
  LIVE_TEXT_MAX,
  REGISTRY_TIMING,
  SEEN_DELIVERY_OPEN_MS,
  type AgentRegistryOptions,
  type DeliveryAcks,
  type RegistryThresholds,
  type TimerFns
} from './config';
export { deliverySummary, localMidnight, projectFromCwd } from './helpers';

export class AgentRegistry extends SessionMachine {
  /* --------------------------------- public API --------------------------------- */

  ingest(e: NormalizedEvent): void {
    this.feedBuffer = [];
    try {
      this.ensureDay(this.clock());
      this.apply(e);
    } catch (err) {
      // never let a malformed event break the pipeline
      console.warn('[registry] failed to ingest event', e?.type, err);
    }
    const items = this.feedBuffer;
    this.feedBuffer = null;
    for (const item of items) this.emitFeed(item);
  }

  ingestMany(es: readonly NormalizedEvent[]): void {
    for (const e of es) this.ingest(e);
  }

  /** Periodic timers (done->idle->resting->offline, waiting heuristic, removal, midnight). */
  tick(now: number = this.clock()): void {
    this.feedBuffer = [];
    try {
      this.ensureDay(now);
      this.applyTimers(now, this.initialLoaded);
    } catch (err) {
      console.warn('[registry] tick failed', err);
    }
    const items = this.feedBuffer;
    this.feedBuffer = null;
    for (const item of items) this.emitFeed(item);
  }

  /** Historical replay done: apply thresholds to rebuilt state (silently) and go live. */
  finishInitialLoad(now: number = this.clock()): void {
    this.ensureDay(now);
    // sessions whose replay stopped before their persisted end: they ended (TRUST.md §2.2)
    for (const a of [...this.agents.values()]) this.applyPersistedEnd(a, Number.POSITIVE_INFINITY);
    this.applyTimers(now, false);
    this.initialLoaded = true;
    // (WP10) deliveries of the replay, verified only now and only where it matters: the latest
    // unit of work of each agent (shown if still due), earlier ones only to record them (staff)
    const deferred = [...this.deferredPublish];
    this.deferredPublish.clear();
    for (const [a, list] of deferred) {
      if (this.agents.get(a.id) !== a) continue;
      a.pendingDeliveryAt = undefined;
      list.forEach((x, i) => this.publishWork(a, x.w, x.revision, i < list.length - 1));
    }
    for (const a of this.agents.values()) this.markDirty(a);
  }

  get isInitialLoadDone(): boolean {
    return this.initialLoaded;
  }

  list(): AgentSnapshot[] {
    return [...this.agents.values()].map((a) => this.snapshot(a));
  }

  get(id: AgentId): AgentSnapshot | undefined {
    const a = this.agents.get(id);
    return a ? this.snapshot(a) : undefined;
  }

  timeline(id: AgentId): TimelineEntry[] {
    const a = this.agents.get(id);
    return a ? a.timeline.map((t) => ({ ...t, ...(t.tool ? { tool: { ...t.tool } } : {}) })) : [];
  }

  fullUpdate(): AgentsUpdate {
    return { seq: this.seq, full: this.list(), stats: this.stats(), collab: this.collab.state() };
  }

  /** (v0.3.0) the collaboration record (docs/COLLAB.md); read it through `collabView` */
  collabState(): CollabState {
    return this.collab.state();
  }

  /**
   * (v0.3.0) Whether the person is at the computer ("computer in use", from the shell; undefined:
   * cannot tell). Only the "我" seat and the away summary use it; it never says anything about
   * the colleagues' work.
   */
  setMePresent(present: boolean | undefined, at: number = this.clock()): void {
    this.collab.setPresence(present, at, (since) => awayDigestIds(this.list(), since));
  }

  onUpdate(cb: (u: AgentsUpdate) => void): () => void {
    this.updateListeners.add(cb);
    return () => {
      this.updateListeners.delete(cb);
    };
  }

  onFeed(cb: (f: FeedItem) => void): () => void {
    this.feedListeners.add(cb);
    return () => {
      this.feedListeners.delete(cb);
    };
  }

  setThresholds(t: Partial<RegistryThresholds>): void {
    const next = { ...this.thresholds };
    for (const k of Object.keys(DEFAULT_THRESHOLDS) as (keyof RegistryThresholds)[]) {
      const v = t[k];
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) next[k] = v;
    }
    this.thresholds = next;
  }

  getThresholds(): RegistryThresholds {
    return { ...this.thresholds };
  }

  setLocale(locale: Locale): void {
    if (locale === this.locale) return;
    this.locale = locale;
    // re-generate in arrival order, keeping names unique (nicknames are fixed)
    const taken = new Set<string>();
    for (const a of this.agents.values()) {
      const fixed = this.nicknames[a.id];
      if (fixed) taken.add(fixed);
    }
    for (const a of this.agents.values()) {
      a.generatedName = uniqueDisplayName(a.id, locale, taken);
      taken.add(a.generatedName);
      this.markDirty(a);
    }
  }

  setNicknames(nicknames: Record<string, string>): void {
    const prev = this.nicknames;
    this.nicknames = { ...nicknames };
    for (const a of this.agents.values()) {
      if (prev[a.id] !== this.nicknames[a.id]) this.markDirty(a);
    }
  }

  /**
   * (WP8) The user has seen `id`'s delivery ('all' = every agent's): clear it and remember the
   * acknowledgement (persisted for non-demo agents). Returns the ids whose delivery was cleared.
   * (v0.2.0) `seenAt` = the `Delivery.at` the user saw: a newer delivery (arrived after the
   * renderer's snapshot) is left unseen. acks.json records the cleared turn's end (`d.at`), never
   * "now", so a later turn of the session is never marked seen by accident.
   */
  acknowledge(id: AgentId | 'all', seenAt?: number): AgentId[] {
    const now = this.clock();
    for (const [k, v] of this.seenDeliveries) if (now - v.seenAt >= SEEN_DELIVERY_OPEN_MS) this.seenDeliveries.delete(k);
    const targets = id === 'all' ? [...this.agents.values()] : [this.agents.get(id)].filter((a): a is AgentState => !!a);
    const out: AgentId[] = [];
    for (const a of targets) {
      const d = a.delivery;
      if (!d) continue;
      if (seenAt !== undefined && d.at > seenAt) continue;
      a.delivery = undefined;
      this.seenDeliveries.set(a.id, { at: d.at, seenAt: now, items: d.items ? [...d.items] : [], demo: a.origin === 'demo' });
      // exactly the cleared turn: isAcked compares a replayed turn's end with `<=`, so it stays seen,
      // while a later turn (even one still being verified) is not marked seen by accident
      this.recordAck(a, d.at);
      this.markDirty(a);
      out.push(a.id);
    }
    return out;
  }

  /**
   * (WP10) The verified files `delivery:open` accepts for agent `id`: its current delivery, plus
   * the one last acknowledged — until the agent has a newer delivery or `SEEN_DELIVERY_OPEN_MS`
   * has passed since (docs/OFFICE.md §2.5). Undefined: an unknown agent with nothing seen.
   */
  deliveryFiles(id: AgentId): { items: DeliveryItem[]; demo: boolean } | undefined {
    const a = this.agents.get(id);
    const seen = this.seenDeliveries.get(id);
    if (seen && (this.clock() - seen.seenAt >= SEEN_DELIVERY_OPEN_MS || (a?.delivery !== undefined && a.delivery.at > seen.at))) {
      this.seenDeliveries.delete(id);
      return this.deliveryFiles(id);
    }
    if (!a && !seen) return undefined;
    return { items: [...(a?.delivery?.items ?? []), ...(seen?.items ?? [])], demo: a?.origin === 'demo' || seen?.demo === true };
  }

  /**
   * (WP12) Set (or clear) the persistent identity of an agent: its name, seed, staffId and
   * departmentId in snapshots and feed items. Called by the staff directory.
   */
  setIdentity(id: AgentId, identity: AgentIdentity | undefined): void {
    const a = this.agents.get(id);
    if (!a) return;
    const prev = a.identity;
    if (
      prev === identity ||
      (prev &&
        identity &&
        prev.staffId === identity.staffId &&
        prev.departmentId === identity.departmentId &&
        prev.name === identity.name &&
        prev.seed === identity.seed)
    ) {
      return;
    }
    if (identity) a.identity = { ...identity };
    else a.identity = undefined;
    this.markDirty(a);
  }

  /** (WP12) Light view of every agent (binding decisions of the staff directory). */
  presence(): AgentPresence[] {
    return [...this.agents.values()].map((a) => this.presenceOf(a));
  }

  /** (WP10) Resolves once every delivery verification started so far has finished. */
  async whenSettled(): Promise<void> {
    await Promise.all([...this.agents.values()].map((a) => a.verifyChain ?? Promise.resolve()));
  }

  /** Remove agents matching a predicate (e.g. a config dir was removed from settings). */
  removeWhere(pred: (a: AgentSnapshot) => boolean): AgentId[] {
    const out: AgentId[] = [];
    for (const a of [...this.agents.values()]) {
      if (pred(this.snapshot(a))) {
        this.removeAgent(a.id);
        out.push(a.id);
      }
    }
    return out;
  }

  /** Stop timers, drop listeners. */
  dispose(): void {
    if (this.flushHandle !== undefined) this.timers.clearTimeout(this.flushHandle);
    this.flushHandle = undefined;
    this.updateListeners.clear();
    this.feedListeners.clear();
  }
}

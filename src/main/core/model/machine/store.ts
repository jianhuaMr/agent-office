/**
 * The bottom of the per-session state machine: what every layer above shares — the sessions, the
 * collaborators (acks, staff directory, delivery verifier), today's totals, and the outputs
 * (timeline entries, feed items, throttled `AgentsUpdate`s built by the view model).
 *
 * The state machine is split over a chain of small classes, each adding one concern:
 * RegistryStore → StatusLayer → WorkLayer → WaitLayer → ToolLayer → TurnLayer → LifecycleLayer →
 * SessionMachine → AgentRegistry (public API). PURE TS.
 */
import type {
  AgentId,
  AgentSnapshot,
  AgentsUpdate,
  AgentStatus,
  FeedItem,
  FeedKind,
  Locale,
  OfficeStats,
  TimelineEntry,
  TimelineKind,
  ToolCall
} from '@shared/types';
import type { DeliveryItem } from '@shared/delivery';
import type { AgentState, TurnWork } from '../agentState';
import { DEFAULT_THRESHOLDS, type AgentRegistryOptions, type DeliveryAcks, type RegistryThresholds, type TimerFns } from '../config';
import { clipLine, localMidnight, nextLocalMidnight, zeroUsage } from '../helpers';
import type { DeliveryVerifier, StaffHooks } from '../identity';
import { CollabRecorder } from '../collab';
import { feedText, presenceOf, snapshotOf, statsOf } from '../view';
import { CLAUDE_CODE_DIALECT } from '../../sources/claudeCodeDialect';
import type { SourceDialect } from '../../sources/sessionSource';
import type { AgentPresence } from '../identity';

export class RegistryStore {
  protected readonly clock: () => number;
  protected readonly platform: string;
  protected readonly updateIntervalMs: number;
  protected readonly timers: TimerFns;
  protected readonly timelineLimit: number;
  protected readonly acks?: DeliveryAcks;
  protected readonly staff?: StaffHooks;
  protected readonly verifier?: DeliveryVerifier;
  /** what the session source's tool names and permission modes mean */
  protected readonly dialect: SourceDialect;

  protected locale: Locale;
  protected thresholds: RegistryThresholds;
  protected nicknames: Record<string, string>;

  protected readonly agents = new Map<AgentId, AgentState>();
  /** (v0.3.0) layer (c): the collaboration record, made from the transitions reported to it */
  protected readonly collab = new CollabRecorder(
    () => this.clock(),
    () => {
      this.collabDirty = true;
      this.scheduleFlush();
    }
  );
  /** sessionId -> last time a hook event was seen */
  protected readonly hookSeen = new Map<string, number>();

  protected initialLoaded = false;
  /** (WP10) units of work that ended during the history replay, verified after it */
  protected readonly deferredPublish = new Map<AgentState, { w: TurnWork; revision: boolean }[]>();
  /** (WP10) the delivery each agent had when last acknowledged: its files stay openable (§2.5) */
  protected readonly seenDeliveries = new Map<AgentId, { at: number; seenAt: number; items: DeliveryItem[]; demo: boolean }>();

  /* update throttling */
  protected seq = 0;
  protected readonly dirty = new Set<AgentId>();
  protected readonly removed = new Set<AgentId>();
  protected statsDirty = false;
  /** (v0.3.0) the collaboration record changed since the last update */
  protected collabDirty = false;
  protected flushHandle: unknown = undefined;
  protected lastFlushAt = Number.NEGATIVE_INFINITY;
  protected readonly updateListeners = new Set<(u: AgentsUpdate) => void>();
  protected readonly feedListeners = new Set<(f: FeedItem) => void>();
  protected feedSeq = 0;
  /** feed items produced while applying one event (emitted afterwards, `arrived` first) */
  protected feedBuffer: FeedItem[] | null = null;

  /* today stats */
  protected day = { start: 0, next: 0 };
  protected today = {
    usage: zeroUsage(),
    toolCalls: 0,
    edits: 0,
    commands: 0,
    deliveries: 0,
    sessions: new Set<string>()
  };

  constructor(opts: AgentRegistryOptions = {}) {
    this.clock = opts.now ?? (() => Date.now());
    this.platform = opts.platform ?? 'linux';
    this.dialect = opts.dialect ?? CLAUDE_CODE_DIALECT;
    this.updateIntervalMs = opts.updateIntervalMs ?? 100;
    this.timers = opts.timers ?? {
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
    };
    this.timelineLimit = opts.timelineLimit ?? 300;
    if (opts.acks) this.acks = opts.acks;
    if (opts.staff) this.staff = opts.staff;
    if (opts.verifyDelivery) this.verifier = opts.verifyDelivery;
    this.locale = opts.locale ?? 'zh-CN';
    this.thresholds = { ...DEFAULT_THRESHOLDS, ...(opts.thresholds ?? {}) };
    this.nicknames = { ...(opts.nicknames ?? {}) };
    this.resetDay(this.clock());
  }

  /** Emit pending changes now (normally throttled to <= 10Hz). */
  flushUpdates(): void {
    if (this.flushHandle !== undefined) {
      this.timers.clearTimeout(this.flushHandle);
      this.flushHandle = undefined;
    }
    if (this.dirty.size === 0 && this.removed.size === 0 && !this.statsDirty && !this.collabDirty) return;
    const upserts: AgentSnapshot[] = [];
    for (const id of this.dirty) {
      const a = this.agents.get(id);
      if (a) upserts.push(this.snapshot(a));
    }
    const removed = [...this.removed].filter((id) => !this.agents.has(id));
    this.dirty.clear();
    this.removed.clear();
    this.statsDirty = false;
    const collabChanged = this.collabDirty;
    this.collabDirty = false;
    this.seq++;
    this.lastFlushAt = this.clock();
    const update: AgentsUpdate = { seq: this.seq, stats: this.stats() };
    if (upserts.length) update.upserts = upserts;
    if (removed.length) update.removed = removed;
    if (collabChanged) update.collab = this.collab.state();
    for (const cb of [...this.updateListeners]) {
      try {
        cb(update);
      } catch (err) {
        console.warn('[registry] update listener failed', err);
      }
    }
  }

  /** (WP12) the light view of an agent the staff directory binds people with */
  protected presenceOf(a: AgentState): AgentPresence {
    return presenceOf(a, this.nameOf(a), this.nicknames[a.id] ?? a.generatedName);
  }

  protected identifyNow(a: AgentState, arriving = false): void {
    this.staffCall(() => {
      const id = this.staff!.identify(this.presenceOf(a), arriving);
      if (id) a.identity = { ...id };
      else if (arriving) a.identity = undefined; // not decided yet: no person is better than a wrong one
    });
  }

  /**
   * (WP12) The one entry for "who is this" when an agent comes into the office (first event of
   * a live agent, or back from offline): asked before anything about it is announced, so every
   * feed item and notification names the person it is finally bound to.
   */
  protected identifyArriving(a: AgentState): void {
    if (this.staff && a.origin !== 'demo' && this.initialLoaded && a.status !== 'offline') this.identifyNow(a, true);
  }

  /** a failing staff directory must never break the event pipeline */
  protected staffCall(fn: () => void): void {
    try {
      fn();
    } catch (err) {
      console.warn('[registry] staff directory call failed', err);
    }
  }

  /** (WP8) persist "turns of `a` ending at or before `at` are seen / finished" (not for demo agents) */
  protected recordAck(a: AgentState, at: number): void {
    if (!this.acks || a.origin === 'demo') return;
    try {
      this.acks.record(a.ref.sessionId, at);
    } catch (err) {
      console.warn('[registry] cannot record acknowledgement', err);
    }
  }

  /** (WP8) the user already saw this turn (acks.json, or it ended before the first run) */
  protected isAcked(a: AgentState, at: number): boolean {
    if (a.origin === 'demo' || !this.acks) return false;
    try {
      return this.acks.isAcked(a.ref.sessionId, at);
    } catch (err) {
      console.warn('[registry] cannot read acknowledgements', err);
      return false;
    }
  }

  protected feedArrived(a: AgentState, at: number, first = false): void {
    this.feed(a, 'arrived', 'info', at, a.project.name ? { project: a.project.name } : {}, first);
  }

  protected countSession(a: AgentState, at: number): void {
    if (a.kind !== 'main' || at < this.day.start) return;
    if (!this.today.sessions.has(a.ref.sessionId)) {
      this.today.sessions.add(a.ref.sessionId);
      this.statsDirty = true;
    }
  }

  protected removeAgent(id: AgentId): void {
    const a = this.agents.get(id);
    if (!a) return;
    this.agents.delete(id);
    this.dirty.delete(id);
    this.removed.add(id);
    this.statsDirty = true;
    this.collab.forget(id, this.clock());
    if (a.parentId) {
      const parent = this.agents.get(a.parentId);
      const d = parent?.delegations.find((x) => x.childId === id);
      if (d) delete d.childId;
    }
    this.scheduleFlush();
  }

  /* --------------------------------- today stats --------------------------------- */

  protected resetDay(now: number): void {
    this.day = { start: localMidnight(now), next: nextLocalMidnight(now) };
    this.today = { usage: zeroUsage(), toolCalls: 0, edits: 0, commands: 0, deliveries: 0, sessions: new Set() };
  }

  protected ensureDay(now: number): void {
    if (now >= this.day.next || now < this.day.start - 3_600_000) {
      this.resetDay(now);
      this.statsDirty = true;
      this.scheduleFlush();
    }
  }

  protected addTimeline(
    a: AgentState,
    kind: TimelineKind,
    text: string,
    at: number,
    tool?: ToolCall,
    status?: AgentStatus,
    uncertain = false
  ): void {
    const entry: TimelineEntry = { id: `${a.id}#${++a.timelineSeq}`, at, kind, text };
    if (tool) entry.tool = { ...tool };
    if (status) entry.status = status;
    if (uncertain) entry.uncertain = true;
    a.timeline.push(entry);
    if (a.timeline.length > this.timelineLimit) a.timeline.splice(0, a.timeline.length - this.timelineLimit);
  }

  protected updateToolTimeline(a: AgentState, t: ToolCall, preview?: string): void {
    for (let i = a.timeline.length - 1; i >= 0; i--) {
      const entry = a.timeline[i];
      if (entry && entry.kind === 'tool' && entry.tool?.id === t.id) {
        const next: TimelineEntry = { ...entry, tool: { ...t } };
        if (t.isError && preview) next.text = `${entry.text} — ${clipLine(preview, 160)}`;
        a.timeline[i] = next;
        return;
      }
    }
  }

  protected feed(
    a: AgentState,
    kind: FeedKind,
    level: FeedItem['level'],
    at: number,
    params: Record<string, string | number>,
    first = false
  ): void {
    const name = this.nameOf(a);
    const item: FeedItem = {
      id: `feed-${++this.feedSeq}`,
      at,
      agentId: a.id,
      agentName: name,
      level,
      kind,
      text: feedText(kind, name, params),
      params
    };
    if (this.feedBuffer) {
      if (first) this.feedBuffer.unshift(item);
      else this.feedBuffer.push(item);
    } else {
      this.emitFeed(item);
    }
  }

  protected emitFeed(item: FeedItem): void {
    for (const cb of [...this.feedListeners]) {
      try {
        cb(item);
      } catch (err) {
        console.warn('[registry] feed listener failed', err);
      }
    }
  }

  /* -------------------------------- snapshots -------------------------------- */

  protected nameOf(a: AgentState): string {
    return a.identity?.name ?? this.nicknames[a.id] ?? a.generatedName;
  }

  /** Names in use by the agents present (generated + effective), for unique generated names. */
  protected takenNames(): Set<string> {
    const taken = new Set<string>();
    for (const a of this.agents.values()) {
      taken.add(a.generatedName);
      taken.add(this.nameOf(a));
    }
    return taken;
  }

  protected markDirty(a: AgentState): void {
    a.snapCache = undefined;
    if (this.agents.has(a.id)) this.dirty.add(a.id);
    this.scheduleFlush();
  }

  protected scheduleFlush(): void {
    if (this.flushHandle !== undefined) return;
    const elapsed = this.clock() - this.lastFlushAt;
    const delay = Math.max(0, Math.min(this.updateIntervalMs, this.updateIntervalMs - elapsed));
    this.flushHandle = this.timers.setTimeout(() => {
      this.flushHandle = undefined;
      this.flushUpdates();
    }, delay);
  }

  stats(): OfficeStats {
    return statsOf(this.agents.values(), this.today);
  }

  protected snapshot(a: AgentState): AgentSnapshot {
    return snapshotOf(a, this.nameOf(a));
  }
}

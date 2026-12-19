/**
 * AgentRegistry — the state machine that turns `NormalizedEvent`s (transcript, hooks,
 * SDK, demo) into `AgentSnapshot`s, timelines, feed items and office stats.
 *
 * PURE TS: no Node/Electron imports (the renderer may reuse this module for browser
 * simulations). Time comes from the injected clock (`now`) and timer functions.
 *
 * See docs/DESIGN.md §4.3 (status table) and §5.4 (registry rules).
 */
import { agentIdOf, type AgentRef, type NormalizedEvent, type NormalizedEventType, type SourceKind } from '@shared/events';
import { classifyTool, isInterruptedToolResult, mayNeedPermission, summarizeToolInput } from '@shared/tools';
import type {
  AgentActivity,
  AgentCounters,
  AgentId,
  AgentKind,
  AgentOrigin,
  AgentsUpdate,
  AgentSnapshot,
  AgentStatus,
  Delivery,
  FeedItem,
  FeedKind,
  LiveText,
  Locale,
  OfficeStats,
  ProjectInfo,
  TimelineEntry,
  TimelineKind,
  TodoItem,
  TokenUsage,
  ToolCall,
  WaitingInfo,
  WaitingReason
} from '@shared/types';
import { DELIVERY_KEEP_HOURS } from '@shared/types';
import { deliveryKindOf, KIND_PRIORITY, primaryKind, type DeliveryItem } from '@shared/delivery';
import { demoPath } from '@shared/demoStaff';
import { collectCandidates, replyPaths, shellCommandPaths, writeToolPath, type DeliveryCandidate } from '../delivery/candidates';
import type { AgentIdentity, AgentPresence, DeliveryVerifier, StaffHooks } from './identity';
import { hash32, uniqueDisplayName } from './names';

/* ------------------------------------------------------------------------------------ */
/* options / constants                                                                  */
/* ------------------------------------------------------------------------------------ */

export interface RegistryThresholds {
  /** done -> idle */
  doneHoldSeconds: number;
  /** idle -> resting (measured from the last activity) */
  restingAfterMinutes: number;
  /** any status -> offline without activity */
  activeWindowMinutes: number;
  /** offline agents older than this are removed */
  historyHours: number;
}

export const DEFAULT_THRESHOLDS: RegistryThresholds = {
  doneHoldSeconds: 20,
  restingAfterMinutes: 5,
  activeWindowMinutes: 30,
  historyHours: 24
};

/** Fixed timing rules (ms). Exported for tests and documentation. */
export const REGISTRY_TIMING = {
  /** heuristic permission wait for tools that may need permission */
  permissionWaitMs: 8_000,
  /** same, in `auto` permission mode (a classifier decides first) */
  autoModePermissionWaitMs: 45_000,
  /** heuristics are disabled for sessions that produced hook events within this window */
  hookSuppressMs: 10 * 60_000,
  /** identical prompts within this window are the same prompt reported by two sources */
  promptDedupeMs: 10_000,
  /**
   * (v0.3.0) prompts from two different sources this close are the same prompt, whatever their
   * text (the hook has the raw input, the transcript the expanded message)
   */
  promptCrossSourceMs: 3_000,
  /**
   * (v0.3.0, docs/STATE-TABLE.md §5) signals closer than this may arrive in either order (hook
   * events carry their arrival time and race each other; transcript records carry their own
   * clock): such a signal never clears a certain wait, reopens a closed turn or closes the next one.
   */
  reorderWindowMs: 2_000,
  /** a subagent leaves this long after its final turn.end without further growth */
  subagentOfflineMs: 15_000,
  /**
   * a CERTAIN wait (hook Notification, AskUserQuestion) keeps the agent in
   * the office for max(this, 4 × activeWindowMinutes) — the user may just be away
   */
  certainWaitOfflineMinMs: 120 * 60_000,
  /** `finished` feed items only for turns at least this long */
  finishedMinMs: 5_000,
  /** `tool` feed items (writing) at most once per agent per window */
  toolFeedMs: 5_000,
  /** timer transitions whose threshold was crossed longer ago than this produce no feed */
  catchUpMs: 10_000,
  /**
   * (WP9) a working agent without new evidence for this long is 'unconfirmed' (thinking, or a
   * tool that is normally quick) …
   */
  unconfirmedMs: 3 * 60_000,
  /** … or this long while a tool that may legitimately run long is open (running / browsing / delegating) */
  unconfirmedLongToolMs: 10 * 60_000
} as const;

/** (WP9) activities whose tools may run for many minutes without any transcript growth */
const LONG_ACTIVITIES: ReadonlySet<AgentActivity> = new Set(['running', 'browsing', 'delegating']);

export interface TimerFns {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface AgentRegistryOptions {
  /** injected clock (epoch ms) */
  now?: () => number;
  locale?: Locale;
  thresholds?: Partial<RegistryThresholds>;
  /** custom names by AgentId (settings.nicknames) */
  nicknames?: Record<string, string>;
  /** process.platform of the machine the cwd paths come from (win32 -> case-insensitive keys) */
  platform?: string;
  /** min interval between `onUpdate` emissions (default 100ms = 10Hz) */
  updateIntervalMs?: number;
  /** timer functions used for update throttling (default: global setTimeout/clearTimeout) */
  timers?: TimerFns;
  /** timeline ring buffer size per agent (default 300) */
  timelineLimit?: number;
  /**
   * (WP8) persisted acknowledgements (`acks.json`): turns already seen don't become deliveries
   * again when history is replayed, and `acknowledge()` records what the user saw. Not
   * consulted for demo agents.
   */
  acks?: DeliveryAcks;
  /**
   * (WP12) The staff directory: persistent identities (name, seed, staffId, departmentId) and
   * the per-person statistics. Not consulted for demo agents.
   */
  staff?: StaffHooks;
  /**
   * (WP10) Verifies delivery candidates on disk at the end of a turn. Without it (unit tests,
   * renderer simulations) deliveries carry no items. Not used for demo agents.
   */
  verifyDelivery?: DeliveryVerifier;
}

/** (WP8) What the registry needs from the acknowledgement store (see core/acks.ts). */
export interface DeliveryAcks {
  /** a turn of `sessionId` that ended at `endedAt` was already seen by the user */
  isAcked(sessionId: string, endedAt: number): boolean;
  /** the user saw `sessionId`'s turns up to `at` */
  record(sessionId: string, at: number): void;
  /** (v0.2.0) when `sessionId` ended, as persisted (transcripts carry no session end) */
  endedAt?(sessionId: string): number | undefined;
  /** (v0.2.0) persist that `sessionId` ended at `at` */
  recordEnded?(sessionId: string, at: number): void;
}

/** (WP8) limits of the widget data fields */
export const LIVE_TEXT_MAX = 240;
export const DELIVERY_SUMMARY_MAX = 200;
export const DELIVERY_FILES_MAX = 5;
/** (WP10) `Delivery.text`: the final reply in full, up to this many chars */
export const DELIVERY_TEXT_MAX = 4000;
/** (WP10) candidate paths remembered per unit of work and source */
const WORK_CANDIDATES_MAX = 200;
export const DELIVERY_KEEP_MS = DELIVERY_KEEP_HOURS * 3_600_000;
/** (WP10) how long the files of an acknowledged delivery stay openable from its card (§2.5) */
export const SEEN_DELIVERY_OPEN_MS = 12 * 3_600_000;

/* ------------------------------------------------------------------------------------ */
/* small helpers                                                                        */
/* ------------------------------------------------------------------------------------ */

const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
const DELEGATION_TOOLS = new Set(['Agent', 'Task']);
const TODO_STATUSES = new Set(['pending', 'in_progress', 'completed']);

function clip(s: string, n: number): string {
  const t = s.trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

function clipLine(s: string, n: number): string {
  return clip(s.replace(/\s+/g, ' '), n);
}

/** Basename of a file path (either separator). */
function baseName(p: string): string {
  const parts = p.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? p;
}

/** File a writing tool touches (Edit / Write / MultiEdit: file_path, NotebookEdit: notebook_path). */
function editedFile(name: string, input: unknown): string | undefined {
  if (!EDIT_TOOLS.has(name) || !input || typeof input !== 'object') return undefined;
  const r = input as Record<string, unknown>;
  const p = str(r.file_path) ?? str(r.notebook_path) ?? str(r.path);
  return p ? baseName(p.trim()) : undefined;
}

/** Non-empty lines of an assistant text without markdown line markers (headings, bullets, fences). */
function plainLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|>\s*)/, '').trim())
    .filter((l) => l.length > 0 && !/^(?:```.*|~~~.*|---+|\*\*\*+)$/.test(l));
}

/** The first lines of the final assistant message, as one line (<= DELIVERY_SUMMARY_MAX). */
export function deliverySummary(text: string): string | undefined {
  const one = plainLines(text).slice(0, 3).join(' ').replace(/\s+/g, ' ').trim();
  return one ? clip(one, DELIVERY_SUMMARY_MAX) : undefined;
}

function zeroUsage(): TokenUsage {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
}

function addUsage(into: TokenUsage, u: TokenUsage): void {
  into.input += safeNum(u.input);
  into.output += safeNum(u.output);
  into.cacheRead += safeNum(u.cacheRead);
  into.cacheWrite += safeNum(u.cacheWrite);
}

function safeNum(n: unknown): number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v : undefined;
}

/** Local midnight (start of the day containing `t`). */
export function localMidnight(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function nextLocalMidnight(t: number): number {
  const d = new Date(localMidnight(t));
  d.setDate(d.getDate() + 1);
  return d.getTime();
}

/** Normalize a cwd into ProjectInfo (key: no trailing slash; on win32 lower-case, backslashes only). */
export function projectFromCwd(cwd: string, platform = 'linux'): ProjectInfo {
  let c = cwd.trim();
  while (c.length > 1 && /[\\/]$/.test(c) && !/^[A-Za-z]:[\\/]$/.test(c)) c = c.slice(0, -1);
  const key = platform === 'win32' ? c.replace(/\//g, '\\').toLowerCase() : c;
  const parts = c.split(/[\\/]+/).filter(Boolean);
  const name = parts[parts.length - 1] ?? c;
  return { key, cwd: c, name };
}

/** FIFO-bounded set (for idempotency bookkeeping). */
class BoundedSet {
  private readonly set = new Set<string>();
  constructor(private readonly max: number) {}
  has(v: string): boolean {
    return this.set.has(v);
  }
  delete(v: string): void {
    this.set.delete(v);
  }
  add(v: string): void {
    if (this.set.has(v)) return;
    this.set.add(v);
    if (this.set.size > this.max) {
      const first = this.set.values().next();
      if (!first.done) this.set.delete(first.value);
    }
  }
}

/* ------------------------------------------------------------------------------------ */
/* internal state                                                                       */
/* ------------------------------------------------------------------------------------ */

interface EarlyEnd {
  at: number;
  isError: boolean;
  denied: boolean;
  interrupted: boolean;
  preview?: string;
}

interface Delegation {
  toolUseId: string;
  at: number;
  description?: string;
  subagentType?: string;
  childId?: AgentId;
}

/** (WP8) What happened since the last user prompt (the unit of work a delivery reports). */
interface TurnWork {
  /** epoch ms the work started (the prompt, or the first activity of a turn without one) */
  startAt: number;
  edits: number;
  commands: number;
  /** basenames, most recent first, distinct, <= DELIVERY_FILES_MAX */
  files: string[];
  /** latest assistant text of this work */
  text?: string;
  textAt?: number;
  /** a delivery (and today's count) was produced for this work already */
  delivered: boolean;
  /** (WP10) targets of successful write tools (path as written -> tool end time) */
  writes: Map<string, number>;
  /** (WP10) document paths in successful shell commands (path as written -> tool end time) */
  commandPaths: Map<string, number>;
  /** (WP10) event time of the normal turn end that delivered (or tried to) */
  endedAt?: number;
  /** (WP10) the turn ended with neither a written file nor a reply yet (the reply may follow) */
  emptyEnd?: boolean;
  /** (WP10) verification runs started for this work (a newer one supersedes older ones) */
  verifyGen: number;
  /** (WP10) end time of the delivery of this work last shown */
  publishedAt?: number;
}

/**
 * (v0.3.0, docs/STATE-TABLE.md §5) The unit of work a new prompt replaced, kept so that signals of
 * that turn arriving after the prompt (its end, its late reply, its last tool results) settle it
 * instead of the new turn.
 */
interface PrevTurn {
  work: TurnWork;
  /** epoch ms the replaced turn started */
  startedAt: number;
  /** event time of the prompt that replaced it (or of the session end that cut it) */
  replacedAt: number;
  /** no end of the replaced turn has been seen yet */
  open: boolean;
  /** sources that reported its end, with the time of that end */
  endedBy: Map<SourceKind, number>;
}

interface AgentState {
  id: AgentId;
  ref: AgentRef;
  kind: AgentKind;
  origin: AgentOrigin;
  parentId?: AgentId;
  generatedName: string;
  avatarSeed: number;
  role?: string;
  project: ProjectInfo;
  title?: string;
  firstPrompt?: string;
  lastPrompt?: string;
  lastText?: string;
  model?: string;
  permissionMode?: string;
  status: AgentStatus;
  activity: AgentActivity;
  statusSince: number;
  currentTool?: ToolCall;
  waiting?: WaitingInfo;
  /** event time the current waiting started (events older than this don't clear it) */
  waitingSince: number;
  /** message of the error that ended the last turn; cleared when the agent becomes active again */
  lastError?: string;
  todos?: TodoItem[];
  usage: TokenUsage;
  counters: AgentCounters;
  createdAt: number;
  lastActivityAt: number;
  turnStartedAt?: number;
  turnOpen: boolean;
  /** event time the last turn was closed (turn.end / session.end / inactivity) */
  turnClosedAt?: number;
  /** (v0.3.0) the source of the signal that closed it */
  turnClosedBy?: SourceKind;
  /** (v0.3.0) sources that reported the end of the current / last turn, with the time of that end */
  turnEndedBy: Map<SourceKind, number>;
  /** (v0.3.0) the replaced unit of work, see PrevTurn */
  prev?: PrevTurn;
  /** (v0.3.0) human prompts accepted so far, and the latest one each source reported */
  promptSeq: number;
  srcPromptSeq: Partial<Record<SourceKind, number>>;
  lastPromptSource?: SourceKind;
  /** (v0.3.0) the tool a certain wait is about (its end resolves the wait), when known */
  waitToolId?: string;
  /**
   * (v0.3.0) newest signal of any kind, including ones we cannot read: keeps the agent present,
   * while only `lastActivityAt` (understood evidence) says it is working
   */
  lastSeenAt: number;
  /**
   * (WP9) Event time the session ENDED (session.end: the SessionEnd hook) — as opposed to going
   * offline for inactivity. While set, only a later
   * `user.prompt` or a session (re)start brings the agent back (docs/TRUST.md §2.2).
   */
  endedAt?: number;
  /** (v0.2.0) the persisted session end (acks.json `ended`) this agent already went through */
  endApplied?: number;
  /** (WP9) see AgentSnapshot.unconfirmedSince */
  unconfirmedSince?: number;
  claudeVersion?: string;
  entrypoint?: string;
  configDir?: string;
  /** (WP8) see AgentSnapshot.liveText */
  liveText?: LiveText;
  /** (WP8) see AgentSnapshot.delivery */
  delivery?: Delivery;
  /** (WP8) current unit of work (since the last prompt) */
  work?: TurnWork;
  /** (WP12) the persistent person this agent is (see StaffHooks) */
  identity?: AgentIdentity;
  /** (WP10) a verified delivery is on its way (end time): keeps the agent like a delivery does */
  pendingDeliveryAt?: number;
  /**
   * (v0.3.0) the feed item of a PermissionRequest guess, held for one reorder window: the dialog
   * notice that confirms it usually comes milliseconds later (and may overtake it), and an
   * allowed call clears it as fast. Fed only if the guess is still standing (applyTimers).
   */
  guessFeed?: { at: number; params: Record<string, string | number> };
  /**
   * (v0.3.0) the current wait is a PermissionRequest guess (hook), about this tool when named.
   * Like a certain wait it is a signal with an arrival time, so signals within the reorder window
   * may predate it and do not clear it (see `holdsWindow`). Only meaningful while `waiting` is
   * set; every `setWaiting` rewrites it.
   */
  hookGuess?: { tool?: { name: string; summary?: string } };
  /** (WP10) verifications of this agent run one after another (stats stay in turn order) */
  verifyChain?: Promise<void>;

  /* bookkeeping */
  tools: Map<string, ToolCall>;
  open: Map<string, ToolCall>;
  knownToolIds: BoundedSet;
  /**
   * Recently ended tool ids, including ends of tools we never saw start: async command hooks can
   * deliver PostToolUse before PreToolUse for a fast tool, and that late start must not reopen it.
   */
  endedToolIds: BoundedSet;
  /**
   * (WP9) Results of tools whose end arrived before their start (async hooks): applied when the
   * start shows up, so the tool still counts once it is known to have succeeded.
   */
  earlyEnds: Map<string, EarlyEnd>;
  /**
   * (v0.3.0) recent ended tools counted in `counters.errors`: a later report of the same end
   * that says it was refused or stopped takes the error back (hook first, transcript later)
   */
  erroredToolIds: BoundedSet;
  /** (WP9) input of open tools, to count their edits / files once they succeed */
  toolInputs: Map<string, unknown>;
  /** (v0.3.0) the unit of work each recent tool call belongs to (its result counts there) */
  toolWork: Map<string, TurnWork>;
  usageIds: BoundedSet;
  lastPromptText?: string;
  lastPromptAt?: number;
  lastSemantic?: NormalizedEventType;
  timeline: TimelineEntry[];
  timelineSeq: number;
  lastTimelineText?: { text: string; at: number };
  delegations: Delegation[];
  /** subagent: parent's Agent/Task tool_use id this child is linked to */
  linkedToolUseId?: string;
  /** subagent: tool_use id from subagent.meta */
  parentToolUseId?: string;
  description?: string;
  lastToolFeedAt: number;
  snapCache?: AgentSnapshot;
}

type Live = boolean;

/* ------------------------------------------------------------------------------------ */
/* registry                                                                             */
/* ------------------------------------------------------------------------------------ */

export class AgentRegistry {
  private readonly clock: () => number;
  private readonly platform: string;
  private readonly updateIntervalMs: number;
  private readonly timers: TimerFns;
  private readonly timelineLimit: number;
  private readonly acks?: DeliveryAcks;
  private readonly staff?: StaffHooks;
  private readonly verifier?: DeliveryVerifier;

  private locale: Locale;
  private thresholds: RegistryThresholds;
  private nicknames: Record<string, string>;

  private readonly agents = new Map<AgentId, AgentState>();
  /** sessionId -> last time a hook event was seen */
  private readonly hookSeen = new Map<string, number>();

  private initialLoaded = false;
  /** (WP10) units of work that ended during the history replay, verified after it */
  private readonly deferredPublish = new Map<AgentState, { w: TurnWork; revision: boolean }[]>();
  /** (WP10) the delivery each agent had when last acknowledged: its files stay openable (§2.5) */
  private readonly seenDeliveries = new Map<AgentId, { at: number; seenAt: number; items: DeliveryItem[]; demo: boolean }>();

  /* update throttling */
  private seq = 0;
  private readonly dirty = new Set<AgentId>();
  private readonly removed = new Set<AgentId>();
  private statsDirty = false;
  private flushHandle: unknown = undefined;
  private lastFlushAt = Number.NEGATIVE_INFINITY;
  private readonly updateListeners = new Set<(u: AgentsUpdate) => void>();
  private readonly feedListeners = new Set<(f: FeedItem) => void>();
  private feedSeq = 0;
  /** feed items produced while applying one event (emitted afterwards, `arrived` first) */
  private feedBuffer: FeedItem[] | null = null;

  /* today stats */
  private day = { start: 0, next: 0 };
  private today = {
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

  stats(): OfficeStats {
    const s: OfficeStats = {
      working: 0,
      waiting: 0,
      idle: 0,
      offline: 0,
      total: 0,
      today: {
        usage: { ...this.today.usage },
        toolCalls: this.today.toolCalls,
        sessions: this.today.sessions.size,
        edits: this.today.edits,
        commands: this.today.commands,
        deliveries: this.today.deliveries
      }
    };
    for (const a of this.agents.values()) {
      s.total++;
      switch (a.status) {
        case 'working':
          s.working++;
          break;
        case 'waiting':
          s.waiting++;
          break;
        case 'done':
        case 'idle':
        case 'resting':
          s.idle++;
          break;
        case 'offline':
          s.offline++;
          break;
        default:
          break;
      }
    }
    return s;
  }

  fullUpdate(): AgentsUpdate {
    return { seq: this.seq, full: this.list(), stats: this.stats() };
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

  /** Emit pending changes now (normally throttled to <= 10Hz). */
  flushUpdates(): void {
    if (this.flushHandle !== undefined) {
      this.timers.clearTimeout(this.flushHandle);
      this.flushHandle = undefined;
    }
    if (this.dirty.size === 0 && this.removed.size === 0 && !this.statsDirty) return;
    const upserts: AgentSnapshot[] = [];
    for (const id of this.dirty) {
      const a = this.agents.get(id);
      if (a) upserts.push(this.snapshot(a));
    }
    const removed = [...this.removed].filter((id) => !this.agents.has(id));
    this.dirty.clear();
    this.removed.clear();
    this.statsDirty = false;
    this.seq++;
    this.lastFlushAt = this.clock();
    const update: AgentsUpdate = { seq: this.seq, stats: this.stats() };
    if (upserts.length) update.upserts = upserts;
    if (removed.length) update.removed = removed;
    for (const cb of [...this.updateListeners]) {
      try {
        cb(update);
      } catch (err) {
        console.warn('[registry] update listener failed', err);
      }
    }
  }

  /** Stop timers, drop listeners. */
  dispose(): void {
    if (this.flushHandle !== undefined) this.timers.clearTimeout(this.flushHandle);
    this.flushHandle = undefined;
    this.updateListeners.clear();
    this.feedListeners.clear();
  }

  /* ------------------------------- event handling ------------------------------- */

  private apply(e: NormalizedEvent): void {
    if (!e || typeof e !== 'object' || !e.ref || typeof e.ref.sessionId !== 'string' || !e.ref.sessionId) return;
    const at = typeof e.at === 'number' && Number.isFinite(e.at) ? e.at : this.clock();
    const ev: NormalizedEvent = at === e.at ? e : { ...e, at };
    const live: Live = !ev.historical;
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
    if (a.endedAt !== undefined && !this.revivesEnded(a, ev)) {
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

  /* ------------------------------ (WP12) identity ------------------------------ */

  private presenceOf(a: AgentState): AgentPresence {
    const p: AgentPresence = {
      id: a.id,
      kind: a.kind,
      origin: a.origin,
      status: a.status,
      createdAt: a.createdAt,
      lastActivityAt: a.lastActivityAt,
      cwd: a.project.cwd,
      avatarSeed: a.avatarSeed,
      displayName: this.nameOf(a),
      baseName: this.nicknames[a.id] ?? a.generatedName
    };
    if (a.role) p.role = a.role;
    if (a.parentId) p.parentId = a.parentId;
    if (a.identity) p.identity = { ...a.identity };
    return p;
  }

  private identifyNow(a: AgentState, arriving = false): void {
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
  private identifyArriving(a: AgentState): void {
    if (this.staff && a.origin !== 'demo' && this.initialLoaded && a.status !== 'offline') this.identifyNow(a, true);
  }

  /** a failing staff directory must never break the event pipeline */
  private staffCall(fn: () => void): void {
    try {
      fn();
    } catch (err) {
      console.warn('[registry] staff directory call failed', err);
    }
  }

  /* ------------------------------ (WP9) evidence ------------------------------ */

  /** newest evidence of an agent: its own, or any present subagent's */
  private evidenceAt(a: AgentState): number {
    let t = a.lastActivityAt;
    if (a.kind === 'main') {
      for (const c of this.agents.values()) {
        if (c.parentId === a.id && c.status !== 'offline' && c.lastActivityAt > t) t = c.lastActivityAt;
      }
    }
    return t;
  }

  /** how long a working agent may go without evidence before it is 'unconfirmed' */
  private staleAfterMs(a: AgentState): number {
    for (const t of a.open.values()) if (LONG_ACTIVITIES.has(t.activity)) return REGISTRY_TIMING.unconfirmedLongToolMs;
    return REGISTRY_TIMING.unconfirmedMs;
  }

  /** set / clear `unconfirmedSince` for `now` (TRUST.md §2.3) */
  private refreshUnconfirmed(a: AgentState, now: number): void {
    let next: number | undefined;
    if (a.status === 'working') {
      const evidence = this.evidenceAt(a);
      const limit = this.staleAfterMs(a);
      if (now - evidence >= limit) next = evidence + limit;
    }
    if (next !== a.unconfirmedSince) {
      a.unconfirmedSince = next;
      this.markDirty(a);
    }
  }

  private clearUnconfirmedIfFresh(a: AgentState): void {
    if (a.unconfirmedSince === undefined) return;
    if (a.status !== 'working' || this.evidenceAt(a) + this.staleAfterMs(a) > a.unconfirmedSince) {
      a.unconfirmedSince = undefined;
      this.markDirty(a);
    }
  }

  private createAgent(e: NormalizedEvent): AgentState {
    const id = agentIdOf(e.ref);
    const isSub = !!e.ref.subagentId;
    const parentId = isSub ? e.ref.sessionId : undefined;
    const parent = parentId ? this.agents.get(parentId) : undefined;
    let origin: AgentOrigin = e.source === 'demo' ? 'demo' : 'cli';
    if (parent) origin = parent.origin;
    const a: AgentState = {
      id,
      ref: { sessionId: e.ref.sessionId, ...(e.ref.subagentId ? { subagentId: e.ref.subagentId } : {}) },
      kind: isSub ? 'subagent' : 'main',
      origin,
      ...(parentId ? { parentId } : {}),
      generatedName: uniqueDisplayName(id, this.locale, this.takenNames()),
      avatarSeed: hash32(id),
      project: parent ? { ...parent.project } : { key: '', cwd: '', name: '' },
      status: e.type === 'subagent.meta' ? 'working' : 'idle',
      activity: e.type === 'subagent.meta' ? 'thinking' : 'none',
      statusSince: e.at,
      waitingSince: 0,
      usage: zeroUsage(),
      counters: { toolCalls: 0, edits: 0, commands: 0, errors: 0, turns: 0 },
      createdAt: e.at,
      lastActivityAt: e.at,
      lastSeenAt: e.at,
      turnOpen: e.type === 'subagent.meta',
      turnEndedBy: new Map(),
      promptSeq: 0,
      srcPromptSeq: {},
      tools: new Map(),
      open: new Map(),
      knownToolIds: new BoundedSet(5000),
      endedToolIds: new BoundedSet(64),
      earlyEnds: new Map(),
      erroredToolIds: new BoundedSet(64),
      toolInputs: new Map(),
      toolWork: new Map(),
      usageIds: new BoundedSet(5000),
      timeline: [],
      timelineSeq: 0,
      delegations: [],
      lastToolFeedAt: Number.NEGATIVE_INFINITY,
      ...(e.configDir ? { configDir: e.configDir } : {})
    };
    if (a.turnOpen) a.turnStartedAt = e.at;
    this.agents.set(id, a);
    return a;
  }

  private afterCreate(a: AgentState, live: Live, e: NormalizedEvent): void {
    if (a.kind === 'subagent') this.link(a);
    if (a.kind === 'subagent' && a.parentId) {
      const parent = this.agents.get(a.parentId);
      if (parent) {
        const desc = a.description ?? a.title;
        this.addTimeline(parent, 'subagent', `${this.nameOf(a)}${desc ? `: ${clipLine(desc, 160)}` : ''}`, e.at);
        if (live) {
          this.feed(parent, 'subagent', 'info', e.at, {
            child: this.nameOf(a),
            ...(desc ? { description: clipLine(desc, 160) } : {})
          });
        }
        this.markDirty(parent);
      }
    }
    if (live && a.status !== 'offline') this.feedArrived(a, e.at, true);
  }

  /** (WP9) may `e` bring back an agent whose session ended? */
  private revivesEnded(a: AgentState, e: NormalizedEvent): boolean {
    if (a.endedAt === undefined || e.at < a.endedAt) return false;
    // (v0.3.0) a prompt within the reorder window of the end may have been typed before it
    if (e.type === 'user.prompt') {
      return a.kind === 'main' && typeof e.text === 'string' && e.text.trim().length > 0 && e.at >= a.endedAt + REGISTRY_TIMING.reorderWindowMs;
    }
    return e.type === 'session.meta' && e.sessionStart === true && a.kind === 'main';
  }

  /** (WP9) what a late event of an ended session may still do: usage, metadata, history */
  private recordAfterEnd(a: AgentState, e: NormalizedEvent, live: Live): void {
    switch (e.type) {
      case 'usage':
        this.onUsage(a, e);
        break;
      case 'session.meta':
        this.onSessionMeta(a, e, live);
        break;
      case 'subagent.meta':
        this.onSubagentMeta(a, e);
        break;
      case 'todos':
        this.onTodos(a, e);
        break;
      case 'tool.end':
        // the outcome of a call we know (e.g. approved just before the end): settle it, no status
        this.onToolEnd(a, e, live);
        break;
      case 'assistant.text': {
        const text = typeof e.text === 'string' ? e.text.trim() : '';
        if (!text) break;
        this.addTimeline(a, 'text', clip(text, 300), e.at);
        // (v0.3.0) the reply of the last turn, read after the session end overtook it: it counts
        // for that turn as it would have in order (STATE-TABLE §5)
        if (a.endedAt !== undefined && e.at < a.endedAt + REGISTRY_TIMING.reorderWindowMs) this.updateWorkText(a, text, e.at, e.source);
        break;
      }
      case 'turn.end':
        // (v0.3.0) the end of the turn that was running when the session ended, arriving just
        // after the end: settle that turn (counts, history, feed), no status change
        if (a.prev?.open && a.endedAt !== undefined && e.at < a.endedAt + REGISTRY_TIMING.reorderWindowMs && !a.prev.endedBy.has(e.source)) {
          this.settlePrevious(a, e, live);
        }
        break;
      default:
        // thinking, tool.start, waiting, heartbeat, …: nothing to show for an ended session
        break;
    }
  }

  private onSessionMeta(a: AgentState, e: Extract<NormalizedEvent, { type: 'session.meta' }>, live: Live = false): void {
    if (str(e.cwd)) {
      const p = projectFromCwd(e.cwd as string, this.platform);
      const branch = a.project.gitBranch;
      a.project = { ...p, ...(branch ? { gitBranch: branch } : {}) };
    }
    if (typeof e.gitBranch === 'string') {
      if (e.gitBranch) a.project.gitBranch = e.gitBranch;
      else delete a.project.gitBranch;
    }
    if (str(e.model)) a.model = e.model;
    if (str(e.version)) a.claudeVersion = e.version;
    if (str(e.entrypoint)) a.entrypoint = e.entrypoint;
    if (str(e.permissionMode)) a.permissionMode = e.permissionMode;
    if (str(e.title)) a.title = clip(e.title as string, 200);
    if (str(e.firstPrompt) && !a.firstPrompt) a.firstPrompt = clip(e.firstPrompt as string, 500);
    const origin = e.origin ?? (e.source === 'demo' ? 'demo' : undefined);
    if (origin) this.mergeOrigin(a, origin);
    // (WP9) the session (re)started (SessionStart hook: startup / resume / clear): it is back
    if (e.sessionStart === true && a.kind === 'main' && a.status === 'offline' && e.at >= a.statusSince) {
      a.endedAt = undefined;
      this.bumpActivity(a, e.at, 'session.meta');
      this.reviveIfOffline(a, e.at, live);
      if (live) this.feedArrived(a, e.at, true);
    }
  }

  private mergeOrigin(a: AgentState, origin: AgentOrigin): void {
    // a demo agent stays a demo agent
    if (origin === 'demo' || a.origin !== 'demo') a.origin = origin;
  }

  private onSubagentMeta(a: AgentState, e: Extract<NormalizedEvent, { type: 'subagent.meta' }>): void {
    if (a.kind !== 'subagent') return;
    if (str(e.description)) {
      a.description = clip(e.description as string, 200);
      a.title = a.description;
    }
    if (str(e.subagentType)) a.role = e.subagentType;
    if (str(e.parentToolUseId) && a.parentToolUseId !== e.parentToolUseId) {
      a.parentToolUseId = e.parentToolUseId;
      if (a.linkedToolUseId && a.linkedToolUseId !== e.parentToolUseId) this.unlink(a);
    }
    this.link(a);
  }

  private onPrompt(a: AgentState, e: Extract<NormalizedEvent, { type: 'user.prompt' }>, live: Live): void {
    const text = typeof e.text === 'string' ? e.text.trim() : '';
    if (!text) return;
    if (a.lastPromptAt !== undefined) {
      // same prompt reported by two sources (hook + transcript): the same text, or (v0.3.0) another
      // source within a few seconds whatever the text (raw input vs. the expanded message)
      const dt = Math.abs(e.at - a.lastPromptAt);
      const sameText = a.lastPromptText === text && dt <= REGISTRY_TIMING.promptDedupeMs;
      const otherSource = a.lastPromptSource !== undefined && a.lastPromptSource !== e.source && dt <= REGISTRY_TIMING.promptCrossSourceMs;
      if (sameText || otherSource) {
        a.srcPromptSeq[e.source] = a.promptSeq;
        return;
      }
      // stale prompt (older than the latest known one): re-read history, ignore
      if (e.at < a.lastPromptAt - REGISTRY_TIMING.promptDedupeMs) return;
    }
    this.bumpActivity(a, e.at, 'user.prompt');
    const revived = this.reviveIfOffline(a, e.at, live);
    this.clearWaiting(a, e, 'always');
    this.closeOpenTools(a);
    // (v0.3.0) the replaced unit of work: its end / late reply may still arrive (STATE-TABLE §5)
    if (a.work && a.kind === 'main') {
      a.prev = { work: a.work, startedAt: a.turnStartedAt ?? a.work.startAt, replacedAt: e.at, open: a.turnOpen, endedBy: new Map(a.turnEndedBy) };
    }
    a.turnEndedBy = new Map();
    a.turnOpen = true;
    a.turnStartedAt = e.at;
    a.counters.turns++;
    a.promptSeq++;
    a.srcPromptSeq[e.source] = a.promptSeq;
    a.lastPromptSource = e.source;
    a.lastPrompt = clip(text, 500);
    a.lastPromptText = text;
    a.lastPromptAt = e.at;
    // a new prompt starts a new unit of work: the user has seen the previous result (in the terminal)
    a.work = newWork(e.at);
    a.liveText = undefined;
    a.delivery = undefined;
    a.pendingDeliveryAt = undefined;
    if (!a.firstPrompt) a.firstPrompt = clip(text, 500);
    this.setStatus(a, 'working', e.at, live);
    a.activity = 'thinking';
    this.addTimeline(a, 'prompt', clip(text, 300), e.at);
    this.countSession(a, e.at);
    if (live) {
      if (revived) this.feedArrived(a, e.at, true);
      this.feed(a, 'prompt', 'info', e.at, { text: clipLine(text, 120) });
    }
  }

  private onAssistant(
    a: AgentState,
    e: Extract<NormalizedEvent, { type: 'assistant.thinking' } | { type: 'assistant.text' }>,
    live: Live
  ): void {
    const stale = this.isStale(a, e.at, e.source);
    this.bumpActivity(a, e.at, e.type);
    const revived = stale ? false : this.reviveIfOffline(a, e.at, live);
    if (!stale) {
      this.clearWaiting(a, e, 'movedOn');
      this.openTurnIfClosed(a, e.at);
    }
    this.updateLiveText(a, e);
    if (e.type === 'assistant.text') {
      const text = typeof e.text === 'string' ? e.text.trim() : '';
      if (text) {
        this.updateWorkText(a, text, e.at, e.source);
        a.lastText = clip(text, 500);
        const prev = a.lastTimelineText;
        if (!prev || prev.text !== text || Math.abs(prev.at - e.at) > REGISTRY_TIMING.promptDedupeMs) {
          this.addTimeline(a, 'text', clip(text, 300), e.at);
          a.lastTimelineText = { text, at: e.at };
        }
      }
    }
    if (!stale && a.status !== 'waiting') {
      this.setStatus(a, 'working', e.at, live);
      this.syncActivityFromOpenTools(a);
    }
    this.countSession(a, e.at);
    if (live && revived) this.feedArrived(a, e.at, true);
  }

  private onToolStart(a: AgentState, e: Extract<NormalizedEvent, { type: 'tool.start' }>, live: Live): void {
    const id = typeof e.toolUseId === 'string' ? e.toolUseId : '';
    const name = typeof e.name === 'string' && e.name ? e.name : 'unknown';
    if (!id || a.knownToolIds.has(id)) return; // idempotent across sources
    a.knownToolIds.add(id);
    // already ended (async hooks: PostToolUse can overtake PreToolUse) → record it as a finished
    // call (so it counts exactly as if the events had come in order), but never open it
    if (a.endedToolIds.has(id)) {
      const end = a.earlyEnds.get(id);
      a.earlyEnds.delete(id);
      if (end) this.recordFinishedTool(a, id, name, e, end, live);
      // (v0.3.0) a PermissionRequest guess about this very call: it was decided (it ended)
      const g = a.hookGuess?.tool;
      if (end && g && a.status === 'waiting' && a.waiting?.certain === false && a.waitToolId === undefined && sameCall(a.tools.get(id) ?? { name, summary: summarizeToolInput(name, e.input) }, g)) {
        this.clearWaiting(a, { ...e, at: Math.max(e.at, a.waitingSince) }, 'always');
      }
      return;
    }
    // a lagging source reporting a tool of an already closed turn: (v0.3.0) record the call (it
    // counts, its result settles it), never reopen the turn
    if (this.isStale(a, e.at, e.source)) {
      if (a.status !== 'offline') {
        this.addTool(a, id, name, e);
        a.toolInputs.set(id, e.input);
        this.noteDelegation(a, id, name, e);
      }
      return;
    }
    this.bumpActivity(a, e.at, 'tool.start');
    const revived = this.reviveIfOffline(a, e.at, live);
    // (v0.3.0) a tool that starts within the reorder window of a certain wait may have started
    // before it (async hooks race): it does not clear the wait, it is what the wait is about
    const beforeWait = this.holdsWindow(a) && e.at < a.waitingSince + REGISTRY_TIMING.reorderWindowMs;
    if (!beforeWait) this.clearWaiting(a, e, 'movedOn');
    this.openTurnIfClosed(a, e.at);

    const tool = this.addTool(a, id, name, e);
    a.open.set(id, tool);
    a.toolInputs.set(id, e.input);
    a.currentTool = tool;
    const activity = tool.activity;
    this.noteDelegation(a, id, name, e);

    if (name === 'AskUserQuestion') {
      // the CLI shows the question and blocks until the user answers
      this.setWaiting(a, { reason: 'question', certain: true, message: tool.summary }, e.at, live, name, id);
    } else if (a.status !== 'waiting') {
      this.setStatus(a, 'working', e.at, live);
      a.activity = activity;
    } else if (beforeWait) {
      const g = a.waiting?.certain ? undefined : a.hookGuess?.tool;
      if (a.waitToolId === undefined && (!g || sameCall(tool, g))) a.waitToolId = id;
      this.syncActivityFromOpenTools(a);
    }

    // (WP9) no "edited X" here: the tool has only been proposed (it may still await permission,
    // be refused or fail). The edit feed and the counts follow a successful tool.end.
    if (live && revived) this.feedArrived(a, e.at, true);
  }

  /** an Agent / Task call: remember it to link the subagent it starts */
  private noteDelegation(a: AgentState, id: string, name: string, e: Extract<NormalizedEvent, { type: 'tool.start' }>): void {
    if (!DELEGATION_TOOLS.has(name)) return;
    const input = (e.input && typeof e.input === 'object' ? e.input : {}) as Record<string, unknown>;
    const d: Delegation = { toolUseId: id, at: e.at };
    const desc = str(input.description);
    const type = str(input.subagent_type);
    if (desc) d.description = desc;
    if (type) d.subagentType = type;
    a.delegations.push(d);
    if (a.delegations.length > 100) a.delegations.shift();
    this.linkChildrenOf(a);
  }

  /** (WP9) a tool call record: attempts count at start (`toolCalls`), timeline entry */
  private addTool(a: AgentState, id: string, name: string, e: Extract<NormalizedEvent, { type: 'tool.start' }>): ToolCall {
    const activity = classifyTool(name);
    const tool: ToolCall = { id, name, activity, summary: summarizeToolInput(name, e.input), startedAt: e.at };
    a.tools.set(id, tool);
    // (v0.3.0) its result counts in the unit of work it started in, even if it arrives after the
    // next prompt
    const work = this.ofPreviousTurn(a, e.source, e.at) ? a.prev?.work : a.work;
    if (work) a.toolWork.set(id, work);
    if (a.tools.size > 400) {
      const first = a.tools.keys().next();
      if (!first.done && !a.open.has(first.value)) {
        a.tools.delete(first.value);
        a.toolWork.delete(first.value);
      }
    }
    a.counters.toolCalls++;
    if (e.at >= this.day.start) {
      this.today.toolCalls++;
      this.statsDirty = true;
    }
    this.countSession(a, e.at);
    this.addTimeline(a, 'tool', `${name}${tool.summary && tool.summary !== name ? ` ${tool.summary}` : ''}`, e.at, tool);
    return tool;
  }

  /** (WP9) a tool whose end arrived before its start: record and settle it, state unchanged */
  private recordFinishedTool(
    a: AgentState,
    id: string,
    name: string,
    e: Extract<NormalizedEvent, { type: 'tool.start' }>,
    end: EarlyEnd,
    live: Live
  ): void {
    if (e.at > a.lastActivityAt) a.lastActivityAt = e.at;
    const tool = this.addTool(a, id, name, e);
    this.settleTool(a, tool, e.input, end.at, end.isError, end.denied, end.interrupted, end.preview, live);
  }

  /**
   * (WP9) Mark a tool ended. Only a success counts as an edit / command and enters the unit of
   * work (delivery files) and today's stats; only a successful write produces "edited X".
   */
  private settleTool(
    a: AgentState,
    t: ToolCall,
    input: unknown,
    at: number,
    isError: boolean,
    denied: boolean,
    interrupted: boolean,
    preview: string | undefined,
    live: Live
  ): void {
    t.endedAt = at;
    t.isError = isError || denied;
    if (denied) t.denied = true;
    a.open.delete(t.id);
    a.toolInputs.delete(t.id);
    // (v0.3.0) a call the person stopped (Esc while it ran) is not an error either
    // (docs/STATE-TABLE.md principle 3); it stays "did not succeed"
    const stopped = interrupted || (preview !== undefined && isInterruptedToolResult(preview));
    if (t.isError && !denied && !stopped) {
      a.counters.errors++;
      a.erroredToolIds.add(t.id);
    }
    this.updateToolTimeline(a, t, denied ? undefined : preview);
    const work = a.toolWork.get(t.id) ?? a.work;
    a.toolWork.delete(t.id);
    if (t.isError) return;
    if (t.activity === 'writing') a.counters.edits++;
    if (t.activity === 'running') a.counters.commands++;
    this.addToolToWork(a, t.name, t.activity, input, at, work);
    // (v0.3.0) the result of a turn that already ended (its end overtook it): that turn's delivery
    // includes it, as it would have in order
    if (work && work.endedAt !== undefined && a.kind === 'main') this.reconsiderEndedWork(a, work);
    if (at >= this.day.start && (t.activity === 'writing' || t.activity === 'running')) {
      if (t.activity === 'writing') this.today.edits++;
      else this.today.commands++;
      this.statsDirty = true;
    }
    if (live && t.activity === 'writing' && at - a.lastToolFeedAt >= REGISTRY_TIMING.toolFeedMs) {
      a.lastToolFeedAt = at;
      this.feed(a, 'tool', 'info', at, { tool: t.name, summary: t.summary, activity: t.activity });
    }
  }

  private onToolEnd(a: AgentState, e: Extract<NormalizedEvent, { type: 'tool.end' }>, live: Live): void {
    const denied = e.denied === true;
    const interrupted = e.interrupted === true || (e.isError && e.preview !== undefined && isInterruptedToolResult(e.preview));
    const t = a.tools.get(e.toolUseId);
    if (typeof e.toolUseId === 'string' && e.toolUseId) {
      a.endedToolIds.add(e.toolUseId);
      // its start may still come (async hooks): keep the result for it
      if (!t && !a.knownToolIds.has(e.toolUseId)) {
        const early = a.earlyEnds.get(e.toolUseId);
        if (early) {
          // (v0.3.0) a second report of the same end: a refusal or a stop corrects a failure,
          // never the reverse
          if (denied && early.isError && !early.denied) early.denied = true;
          if (interrupted && early.isError && !early.denied) early.interrupted = true;
        } else {
          a.earlyEnds.set(e.toolUseId, { at: e.at, isError: !!e.isError, denied, interrupted, ...(e.preview ? { preview: e.preview } : {}) });
        }
        if (a.earlyEnds.size > 64) {
          const first = a.earlyEnds.keys().next();
          if (!first.done) a.earlyEnds.delete(first.value);
        }
      }
    }
    if (!t) return; // unknown (its start may still come)
    if (t.endedAt !== undefined) {
      // (v0.3.0) already ended: a refusal or a stop reported after a failure (hook first,
      // transcript later) corrects it — neither is an error (docs/STATE-TABLE.md rows tool.deny,
      // interrupt)
      if (denied && t.isError && !t.denied) {
        t.denied = true;
        this.updateToolTimeline(a, t);
      }
      if ((denied || interrupted) && a.erroredToolIds.has(t.id)) {
        a.erroredToolIds.delete(t.id);
        a.counters.errors = Math.max(0, a.counters.errors - 1);
      }
      return;
    }
    this.settleTool(a, t, a.toolInputs.get(t.id), e.at, !!e.isError, denied, interrupted, e.preview, live);
    if (a.status === 'offline') return;
    this.bumpActivity(a, e.at, 'tool.end');
    // the end of the call the wait is about resolves it, whatever the clocks say (a transcript
    // record can carry a time before a hook that arrived late)
    if (t.id === a.waitToolId && a.waiting) this.clearWaiting(a, { ...e, at: Math.max(e.at, a.waitingSince) }, 'always');
    else this.clearWaiting(a, e, 'movedOn');
    if (a.currentTool?.id === t.id) a.currentTool = undefined;
    if (a.turnOpen && (a.status === 'working' || a.status === 'waiting')) {
      if (a.status !== 'waiting') this.setStatus(a, 'working', e.at, false);
      this.syncActivityFromOpenTools(a);
    } else if (!a.turnOpen) {
      a.currentTool = undefined;
    }
  }

  private onUsage(a: AgentState, e: Extract<NormalizedEvent, { type: 'usage' }>): void {
    const mid = typeof e.messageId === 'string' ? e.messageId : '';
    if (!mid || a.usageIds.has(mid)) return;
    a.usageIds.add(mid);
    if (!e.usage || typeof e.usage !== 'object') return;
    addUsage(a.usage, e.usage);
    if (str(e.model)) a.model = e.model;
    if (e.at >= this.day.start) {
      addUsage(this.today.usage, e.usage);
      this.statsDirty = true;
    }
  }

  private onTurnEnd(a: AgentState, e: Extract<NormalizedEvent, { type: 'turn.end' }>, live: Live): void {
    if (a.status === 'offline') return;
    // (v0.3.0) the end of the turn a new prompt replaced, arriving after it: it settles that turn
    // and leaves the new one open (docs/STATE-TABLE.md §5); a second delivery of that end changes nothing
    if (this.repeatsPreviousEnd(a, e)) return;
    if (this.endsPreviousTurn(a, e)) {
      this.settlePrevious(a, e, live);
      return;
    }
    a.turnEndedBy.set(e.source, e.at);
    if (!a.turnOpen && a.status !== 'working' && a.status !== 'waiting') return; // already ended
    this.bumpActivity(a, e.at, 'turn.end');
    a.turnOpen = false;
    a.turnClosedAt = e.at;
    a.turnClosedBy = e.source;
    this.closeOpenTools(a);
    a.waiting = undefined;
    a.waitToolId = undefined;
    a.guessFeed = undefined;
    const isError = e.reason === 'error';
    const interrupted = e.reason === 'interrupted';
    if (isError) a.counters.errors++;
    if (interrupted) {
      // (v0.3.0) an interruption is neither an error nor "just finished": back to idle at once
      this.addTimeline(a, 'status', 'done (interrupted)', e.at, undefined, 'done');
      this.setStatus(a, 'idle', e.at, live);
    } else {
      this.setStatus(a, isError ? 'error' : 'done', e.at, live, isError ? undefined : `done (${e.reason})`);
    }
    a.activity = 'none';
    if (isError) {
      const msg = clipLine(e.error ?? 'error', 300);
      a.lastError = msg;
      this.addTimeline(a, 'error', msg, e.at);
      if (live) this.feed(a, 'error', 'error', e.at, { message: msg });
    } else if (live && e.reason !== 'interrupted' && a.turnStartedAt !== undefined) {
      const dur = e.at - a.turnStartedAt;
      if (dur >= REGISTRY_TIMING.finishedMinMs) {
        this.feed(a, 'finished', 'success', e.at, {
          durationSec: Math.round(dur / 1000),
          ...(a.title ? { title: clipLine(a.title, 120) } : {})
        });
      }
    }
    if (!isError && e.reason !== 'interrupted') {
      this.deliver(a, e.at);
      // (WP12) an intern handing in its report: one more task in its profile
      if (a.kind === 'subagent' && a.origin !== 'demo' && this.staff) {
        const staff = this.staff;
        this.staffCall(() => {
          if (staff.wantsTurn(a.id, e.at)) staff.turnDone({ agentId: a.id, kind: 'subagent', endedAt: e.at, deliveryKind: 'note' });
        });
      }
    }
  }

  /**
   * (WP8) A turn of a main agent ended normally: it now "holds a document" until the user has
   * seen it. Subagents never deliver (their report belongs to the parent's turn). Turns the user
   * already saw (acks.json / before the first run) or older than DELIVERY_KEEP_HOURS still count
   * for today's total but produce no delivery.
   *
   * (WP10) Only a turn that wrote a file successfully or answered in words delivers. Its files are
   * verified on disk first (docs/OFFICE.md §2.4); the delivery is published once, when the
   * verification is done (<= 1 s), never as an empty one that changes afterwards.
   */
  private deliver(a: AgentState, at: number, work?: TurnWork, recordOnly = false): void {
    if (a.kind !== 'main') return;
    const w = work ?? a.work ?? (a.work = newWork(a.turnStartedAt ?? at));
    w.endedAt = at;
    if (!w.text && w.files.length === 0 && w.writes.size === 0) {
      // nothing to show yet; a reply that arrives late (transcript behind the Stop hook) delivers
      w.emptyEnd = true;
      return;
    }
    w.emptyEnd = false;
    if (!w.delivered) {
      w.delivered = true;
      if (at >= this.day.start) {
        this.today.deliveries++;
        this.statsDirty = true;
      }
    }
    this.publishWork(a, w, false, recordOnly);
  }

  /**
   * (v0.3.0) A unit of work that already ended got something late (its reply, a tool result that
   * the end overtook): deliver it now if it had nothing to show, else build its delivery again. A
   * replaced unit of work (a new prompt came since) is recorded only, as in order it would have
   * been shown and then put away by the new prompt.
   */
  private reconsiderEndedWork(a: AgentState, w: TurnWork): void {
    if (w.endedAt === undefined) return;
    const recordOnly = w !== a.work || a.status === 'offline';
    if (recordOnly && a.prev?.work === w && a.prev.open) return; // its end has not come yet
    if (w.emptyEnd) this.deliver(a, w.endedAt, w, recordOnly);
    else if (w.delivered) this.publishWork(a, w, true, recordOnly);
  }

  /**
   * (v0.3.0) a hook turn end delivered twice (a hook installed twice, a retried request) after the
   * next prompt: the same source already ended the replaced turn less than a reorder window
   * before. (A real end of the new turn this early would be closed by the transcript's own end.)
   */
  private repeatsPreviousEnd(a: AgentState, e: NormalizedEvent): boolean {
    const p = a.prev;
    if (!p || e.source !== 'hook' || a.turnStartedAt === undefined || e.at >= a.turnStartedAt + REGISTRY_TIMING.reorderWindowMs) return false;
    const last = p.endedBy.get('hook');
    return last !== undefined && Math.abs(e.at - last) < REGISTRY_TIMING.reorderWindowMs;
  }

  /**
   * (v0.3.0) does a signal belong to the turn before the current prompt? The transcript is in
   * order: until it has reported the current prompt, its lines are the previous turn's (whatever
   * their clock says). Other sources by time.
   */
  private ofPreviousTurn(a: AgentState, source: SourceKind, at: number): boolean {
    const cur = a.work;
    if (!cur) return false;
    if (at < cur.startAt) return true;
    // (bounded by the reorder window: a transcript that never reports the prompt — classified
    // differently from the hook — must not send the whole new turn to the old one)
    return (
      source === 'transcript' &&
      a.prev !== undefined &&
      at < cur.startAt + REGISTRY_TIMING.reorderWindowMs &&
      (a.srcPromptSeq.transcript ?? 0) < a.promptSeq
    );
  }

  /** (v0.3.0) does this turn end belong to the turn the current prompt replaced? */
  private endsPreviousTurn(a: AgentState, e: NormalizedEvent): boolean {
    const p = a.prev;
    if (!p || a.turnStartedAt === undefined || p.endedBy.has(e.source)) return false;
    if (e.at >= a.turnStartedAt + REGISTRY_TIMING.reorderWindowMs) return false;
    // the transcript is in order: once it has reported the current prompt, its ends are this turn's
    if (e.source === 'transcript' && (a.srcPromptSeq.transcript ?? 0) >= a.promptSeq) return false;
    return true;
  }

  /** (v0.3.0) settle the replaced turn with its (late) end: counts, history, feed — no status change */
  private settlePrevious(a: AgentState, e: Extract<NormalizedEvent, { type: 'turn.end' }>, live: Live): void {
    const p = a.prev!;
    p.endedBy.set(e.source, e.at);
    if (!p.open) return; // another source already reported it
    p.open = false;
    const at = Math.min(e.at, p.replacedAt);
    if (e.reason === 'error') {
      a.counters.errors++;
      const msg = clipLine(e.error ?? 'error', 300);
      this.addTimeline(a, 'error', msg, at);
      if (live) this.feed(a, 'error', 'error', at, { message: msg });
      return;
    }
    this.addTimeline(a, 'status', `done (${e.reason})`, at, undefined, 'done');
    if (e.reason === 'interrupted') return;
    if (live && at - p.startedAt >= REGISTRY_TIMING.finishedMinMs) {
      this.feed(a, 'finished', 'success', at, { durationSec: Math.round((at - p.startedAt) / 1000), ...(a.title ? { title: clipLine(a.title, 120) } : {}) });
    }
    this.deliver(a, at, p.work, true);
  }

  /** (WP8) persist "turns of `a` ending at or before `at` are seen / finished" (not for demo agents) */
  private recordAck(a: AgentState, at: number): void {
    if (!this.acks || a.origin === 'demo') return;
    try {
      this.acks.record(a.ref.sessionId, at);
    } catch (err) {
      console.warn('[registry] cannot record acknowledgement', err);
    }
  }

  /** (WP8) the user already saw this turn (acks.json, or it ended before the first run) */
  private isAcked(a: AgentState, at: number): boolean {
    if (a.origin === 'demo' || !this.acks) return false;
    try {
      return this.acks.isAcked(a.ref.sessionId, at);
    } catch (err) {
      console.warn('[registry] cannot read acknowledgements', err);
      return false;
    }
  }

  /**
   * (WP10) Build the delivery of `w` (ended at `w.endedAt`): verify its candidates, then show it
   * (unless seen / expired / superseded) and report the turn to the staff directory (unless
   * already counted). `revision`: the same turn again because its reply arrived late.
   */
  private publishWork(a: AgentState, w: TurnWork, revision: boolean, recordOnly = false): void {
    const at = w.endedAt;
    if (at === undefined) return;
    if (!this.initialLoaded && this.verifier && a.origin !== 'demo') {
      // (WP10) history replay: verify once the replay is done, and only what will be used
      const list = this.deferredPublish.get(a) ?? [];
      if (!list.some((x) => x.w === w && x.revision === revision)) list.push({ w, revision });
      this.deferredPublish.set(a, list);
      // keeps its seat meanwhile — only a turn that will really be shown: one the user already
      // saw (acks.json, or before the first run) or older than 12 h must not keep a long-gone
      // session in the office (it would be hired, or take a live session's person)
      if (!recordOnly) a.pendingDeliveryAt = this.clock() - at < DELIVERY_KEEP_MS && !this.isAcked(a, at) ? at : undefined;
      return;
    }
    const staff = a.origin !== 'demo' ? this.staff : undefined;
    let show = !recordOnly && this.clock() - at < DELIVERY_KEEP_MS && !this.isAcked(a, at);
    // a revision only replaces a delivery that is still on the desk (or not shown yet)
    if (revision && w.publishedAt === at && a.delivery?.at !== at) show = false;
    let report = false;
    if (staff) {
      try {
        report = revision || staff.wantsTurn(a.id, at);
      } catch (err) {
        console.warn('[registry] staff directory call failed', err);
      }
    }
    if (!show && !report) return;

    const base: Delivery = {
      at,
      durationSec: Math.max(0, Math.round((at - w.startAt) / 1000)),
      edits: w.edits,
      commands: w.commands
    };
    const summary = w.text ? deliverySummary(w.text) : undefined;
    if (summary) base.summary = summary;
    if (w.files.length) base.files = [...w.files];
    if (w.text) base.text = clip(w.text, DELIVERY_TEXT_MAX);
    const finish = (items: DeliveryItem[]): Delivery => {
      const d: Delivery = { ...base, kind: primaryKind(items) };
      if (items.length) d.items = items;
      return d;
    };
    const gen = ++w.verifyGen;
    const apply = (d: Delivery): void => {
      if (report && staff) {
        this.staffCall(() =>
          staff.turnDone({
            agentId: a.id,
            kind: 'main',
            endedAt: at,
            deliveryKind: d.kind ?? 'note',
            ...(d.summary ? { summary: d.summary } : {}),
            ...(d.items ? { items: d.items } : {}),
            ...(revision ? { revision: true } : {})
          })
        );
      }
      if (!show || this.agents.get(a.id) !== a || a.work !== w || w.verifyGen !== gen || a.status === 'offline') return;
      if (w.publishedAt === at && a.delivery?.at !== at) return; // seen in the meantime
      a.delivery = d;
      w.publishedAt = at;
      this.markDirty(a);
    };

    if (a.origin === 'demo') return apply(finish(demoItems(a.project.cwd, this.candidatesOf(w, at))));
    if (!this.verifier) return apply(finish([]));
    const verifier = this.verifier;
    const req = { candidates: this.candidatesOf(w, at), cwd: a.project.cwd, turnStartedAt: w.startAt, turnEndedAt: at };
    if (show) a.pendingDeliveryAt = at;
    // still worth verifying when its turn comes: recorded, or shown and not superseded meanwhile
    const wanted = (): boolean => report || (show && this.agents.get(a.id) === a && a.work === w && w.verifyGen === gen && a.status !== 'offline');
    const prev = a.verifyChain ?? Promise.resolve();
    const job = prev
      .then(() => {
        if (!wanted()) {
          if (a.pendingDeliveryAt === at && w.verifyGen === gen) a.pendingDeliveryAt = undefined;
          return undefined;
        }
        return req.candidates.length ? verifier(req) : [];
      })
      .catch((err: unknown) => {
        console.warn('[registry] delivery verification failed', err);
        return [] as DeliveryItem[];
      })
      .then((items) => {
        if (items === undefined) return; // superseded before it was verified
        if (a.pendingDeliveryAt === at && w.verifyGen === gen) a.pendingDeliveryAt = undefined;
        apply(finish(items));
      });
    a.verifyChain = job;
  }

  /** (WP10) the three candidate sources of a unit of work (§2.4), strongest first, <= 50 */
  private candidatesOf(w: TurnWork, at: number): DeliveryCandidate[] {
    const writes: DeliveryCandidate[] = [];
    for (const [path, t] of w.writes) writes.push({ path, source: 1, at: t });
    const commands: DeliveryCandidate[] = [];
    for (const [path, t] of w.commandPaths) commands.push({ path, source: 2, at: t });
    const reply = (w.text ? replyPaths(w.text) : []).map((path): DeliveryCandidate => ({ path, source: 3, at }));
    return collectCandidates([writes, commands, reply]);
  }

  /** (WP8) latest non-empty thinking / text of the current work -> liveText (one line, <= 240). */
  private updateLiveText(
    a: AgentState,
    e: Extract<NormalizedEvent, { type: 'assistant.thinking' } | { type: 'assistant.text' }>
  ): void {
    const raw = typeof e.text === 'string' ? e.text : '';
    const text = plainLines(raw).join(' ').replace(/\s+/g, ' ').trim();
    if (!text) return;
    if (e.type === 'assistant.thinking' && /^[.…·\s]+$/.test(text)) return;
    if (this.ofPreviousTurn(a, e.source, e.at)) return; // older than the current prompt (lagging source)
    if (a.liveText && e.at < a.liveText.at) return;
    a.liveText = { text: clip(text, LIVE_TEXT_MAX), kind: e.type === 'assistant.thinking' ? 'thinking' : 'text', at: e.at };
  }

  /**
   * (WP8) Remember the latest assistant text of the current work (the delivery summary). A text
   * that arrives after its turn already ended (transcript lagging behind the Stop hook) updates
   * the delivery that turn produced.
   */
  private updateWorkText(a: AgentState, text: string, at: number, source: SourceKind): void {
    const cur = a.work;
    // (v0.3.0) the late reply of the turn a new prompt replaced (STATE-TABLE §5)
    const w = this.ofPreviousTurn(a, source, at) ? (a.prev && at >= a.prev.work.startAt - REGISTRY_TIMING.reorderWindowMs ? a.prev.work : undefined) : cur;
    if (!w) return;
    if (w.textAt !== undefined && at < w.textAt) return;
    w.text = text;
    w.textAt = at;
    // (WP10) the reply of a turn that already ended (transcript behind the Stop hook): deliver it
    // now, or build that turn's delivery again (summary, full text, files the reply names).
    // (v0.3.0) "already ended" includes a reply stamped a little after the end by another clock
    if (a.kind === 'main' && w.endedAt !== undefined && (w !== cur || (!a.turnOpen && at < w.endedAt + REGISTRY_TIMING.reorderWindowMs))) {
      this.reconsiderEndedWork(a, w);
    }
  }

  /** (WP8) Count a tool call into its unit of work (and the parent's, for a subagent). */
  private addToolToWork(a: AgentState, name: string, activity: AgentActivity, input: unknown, at: number, work: TurnWork | undefined): void {
    const file = editedFile(name, input);
    // (WP10) delivery candidates: the target of a write tool, document paths of a command
    const target = writeToolPath(name, input);
    const command =
      activity === 'running' && input && typeof input === 'object' ? str((input as Record<string, unknown>).command) : undefined;
    const paths = command ? shellCommandPaths(command) : [];
    const remember = (m: Map<string, number>, p: string): void => {
      m.delete(p);
      m.set(p, at);
      if (m.size > WORK_CANDIDATES_MAX) {
        const first = m.keys().next();
        if (!first.done) m.delete(first.value);
      }
    };
    const add = (w: TurnWork | undefined): void => {
      if (!w) return;
      if (target) remember(w.writes, target);
      for (const p of paths) remember(w.commandPaths, p);
      if (activity === 'writing') w.edits++;
      if (activity === 'running') w.commands++;
      if (file) {
        const i = w.files.indexOf(file);
        if (i >= 0) w.files.splice(i, 1);
        w.files.unshift(file);
        if (w.files.length > DELIVERY_FILES_MAX) w.files.length = DELIVERY_FILES_MAX;
      }
    };
    add(work);
    if (a.kind === 'subagent' && a.parentId) {
      const parent = this.agents.get(a.parentId);
      if (parent && parent.turnOpen) add(parent.work);
    }
  }

  private onWaiting(a: AgentState, e: Extract<NormalizedEvent, { type: 'waiting' }>, live: Live): void {
    if (a.status === 'offline' && e.at < a.statusSince) return; // stale
    const reason: WaitingReason =
      e.reason === 'permission' || e.reason === 'question' || e.reason === 'input' ? e.reason : 'unknown';
    // (WP9, TRUST.md §4 scenario 11) "waiting for your input" after the turn already ended is the
    // CLI's idle reminder (Notification `idle_prompt`), not a request: the finished turn already
    // says so (delivered / idle). It must never turn into a wait, let alone a permission wait.
    // (v0.3.0) Nor does a notification of a kind we do not know.
    if ((reason === 'input' || reason === 'unknown') && !a.turnOpen && a.status !== 'offline') return;
    // (v0.3.0) a request that may have come before the end of the turn (reorder window)
    if (a.status !== 'offline' && this.isStale(a, e.at, e.source)) return;
    // (v0.3.0) a PermissionRequest guess (hook) about a call that was already decided and ended
    // within the reorder window (async hooks: its PostToolUse overtook it): nothing to wait for
    const hookGuess = !e.certain && reason === 'permission' && e.source === 'hook';
    if (hookGuess) {
      const tool = guessTool(e.tool);
      if (tool && ![...a.open.values()].some((t) => sameCall(t, tool)) && this.recentlyEnded(a, tool, e.at)) return;
    }
    this.bumpActivity(a, e.at, 'waiting');
    const revived = this.reviveIfOffline(a, e.at, live);
    if (live && revived) this.feedArrived(a, e.at, true);
    // (v0.3.0) a request for permission or an answer means a turn is running
    this.openTurnIfClosed(a, e.at);
    // a guess never downgrades a confirmed wait (async hooks can arrive in any order: the
    // PermissionRequest guess may land after the Notification that confirmed the dialog)
    if (!e.certain && a.status === 'waiting' && a.waiting?.certain) return;
    const info: WaitingInfo = { reason, certain: !!e.certain };
    if (str(e.message)) info.message = clip(e.message as string, 300);
    if (hookGuess) {
      const tool = guessTool(e.tool);
      // paired with the open call it names; when none is open yet, the call that starts within
      // the reorder window is the one (onToolStart)
      const open = tool ? [...a.open.values()].reverse().find((t) => sameCall(t, tool)) : undefined;
      this.setWaiting(a, info, e.at, live, tool?.name ?? a.currentTool?.name, open?.id, true, tool);
      if (tool && !open && a.hookGuess && a.waiting === info) a.waitToolId = undefined;
      return;
    }
    this.setWaiting(a, info, e.at, live, a.currentTool?.name);
  }

  /** (v0.3.0) the current wait holds off signals within the reorder window (see `hookGuess`) */
  private holdsWindow(a: AgentState): boolean {
    return a.status === 'waiting' && !!a.waiting && (!!a.waiting.certain || !!a.hookGuess);
  }

  private onWaitingCleared(a: AgentState, e: Extract<NormalizedEvent, { type: 'waiting.cleared' }>): void {
    this.bumpActivity(a, e.at, 'waiting.cleared');
    this.clearWaiting(a, e, 'always');
  }

  private onTodos(a: AgentState, e: Extract<NormalizedEvent, { type: 'todos' }>): void {
    if (!Array.isArray(e.todos)) return;
    const todos: TodoItem[] = [];
    for (const t of e.todos.slice(0, 100)) {
      if (!t || typeof t !== 'object' || typeof t.content !== 'string') continue;
      const item: TodoItem = {
        content: clip(t.content, 300),
        status: TODO_STATUSES.has(t.status) ? t.status : 'pending'
      };
      if (str(t.activeForm)) item.activeForm = clip(t.activeForm as string, 300);
      todos.push(item);
    }
    a.todos = todos;
    if (a.status === 'offline') return;
    this.bumpActivity(a, e.at, 'todos');
    this.clearWaiting(a, e, 'movedOn');
  }

  private onSessionEnd(a: AgentState, e: Extract<NormalizedEvent, { type: 'session.end' }>, live: Live): void {
    // every turn that ended by now is finished: the agent takes its unseen delivery (or one still
    // being verified, or a reply not read yet) with it. Recorded in acks.json, so the replay after
    // a restart (transcripts have no session end) does not bring them back (TRUST.md §2.2)
    const dropped = Math.max(e.at, a.delivery?.at ?? Number.NEGATIVE_INFINITY, a.pendingDeliveryAt ?? Number.NEGATIVE_INFINITY);
    if (a.status === 'offline') {
      // already gone for inactivity: the session has now ended for good
      if (a.endedAt === undefined && e.at >= a.statusSince) {
        this.markEnded(a, e.at);
        this.recordAck(a, dropped);
      }
      return;
    }
    a.lastSemantic = 'session.end';
    // (v0.3.0) a turn still open at the end may have ended just before it (its end overtaken by
    // the session end): kept so that end, arriving late, still settles it (recordAfterEnd)
    if (a.kind === 'main' && a.turnOpen && a.work && a.turnStartedAt !== undefined) {
      a.prev = { work: a.work, startedAt: a.turnStartedAt, replacedAt: e.at, open: true, endedBy: new Map() };
    }
    this.goOffline(a, e.at, live);
    this.markEnded(a, e.at);
    this.recordAck(a, dropped);
    this.recordEnd(a, e.at);
  }

  /** (v0.2.0) persist the session end, so the replay after a restart ends the session there too */
  private recordEnd(a: AgentState, at: number): void {
    if (a.kind !== 'main') return;
    a.endApplied = Math.max(a.endApplied ?? at, at);
    if (!this.acks?.recordEnded || a.origin === 'demo') return;
    try {
      this.acks.recordEnded(a.ref.sessionId, at);
    } catch (err) {
      console.warn('[registry] cannot record the session end', err);
    }
  }

  /**
   * (v0.2.0) A main agent whose session ended at a persisted time E (acks.json `ended`): before the
   * first event after E — or at once when the replay is over (`before` = +∞) or for any event that
   * arrives afterwards — it goes offline and is marked ended at E, as it was live. A later prompt
   * or session start then brings it back as usual (`revivesEnded`).
   */
  private applyPersistedEnd(a: AgentState, before: number): void {
    if (a.kind !== 'main' || a.origin === 'demo' || !this.acks?.endedAt) return;
    let end: number | undefined;
    try {
      end = this.acks.endedAt(a.ref.sessionId);
    } catch {
      end = undefined;
    }
    if (end === undefined || end <= (a.endApplied ?? Number.NEGATIVE_INFINITY)) return;
    if (before <= end && !this.initialLoaded) return; // still the session's history before its end
    a.endApplied = end;
    if (a.status !== 'offline') this.goOffline(a, Math.max(end, a.statusSince), false);
    if (a.endedAt === undefined) this.markEnded(a, end);
  }

  /** (WP9) the session ended: the agent and its subagents stay gone (see `endedAt`) */
  private markEnded(a: AgentState, at: number): void {
    a.endedAt = at;
    if (a.kind !== 'main') return;
    for (const c of this.agents.values()) if (c.parentId === a.id) c.endedAt = at;
  }

  /**
   * (v0.3.0, docs/STATE-TABLE.md rows progress / alive / unknown) Only progress (the session moved
   * on: an API retry, a compaction) may clear a guessed wait; 'alive' is evidence of a live
   * process and nothing more; 'unknown' is not even evidence that it is working.
   */
  private onHeartbeat(a: AgentState, e: Extract<NormalizedEvent, { type: 'heartbeat' }>): void {
    const signal = e.signal ?? 'progress';
    if (signal === 'unknown') return;
    if (e.at > a.lastActivityAt) a.lastActivityAt = e.at;
    if (a.status === 'offline' || signal !== 'progress') return;
    if (a.waiting && !a.waiting.certain && e.at >= a.waitingSince && !(a.hookGuess && e.at < a.waitingSince + REGISTRY_TIMING.reorderWindowMs)) {
      a.waiting = undefined;
      a.guessFeed = undefined;
      this.setStatus(a, a.turnOpen ? 'working' : 'idle', e.at, false);
      if (a.turnOpen) this.syncActivityFromOpenTools(a);
      else a.activity = 'none';
    }
  }

  /* ---------------------------------- helpers ---------------------------------- */

  private bumpActivity(a: AgentState, at: number, type: NormalizedEventType): void {
    if (at > a.lastActivityAt) a.lastActivityAt = at;
    if (at < a.createdAt) a.createdAt = at;
    a.lastSemantic = type;
  }

  /**
   * An activity event older than the moment the agent's last turn closed (or it went
   * offline) comes from a source lagging behind another one (e.g. the transcript poller
   * after a Stop hook). It must not reopen the turn.
   */
  private isStale(a: AgentState, at: number, source?: SourceKind): boolean {
    if (a.turnOpen) return false;
    if (a.status === 'offline') return at < a.statusSince;
    if (a.turnClosedAt === undefined) return false;
    // (v0.3.0) only the transcript is in order with itself: a hook signal, or one from another
    // source than the end, within the reorder window may belong to the turn that just ended
    const tolerance = source !== undefined && (source === 'hook' || source !== a.turnClosedBy) ? REGISTRY_TIMING.reorderWindowMs : 0;
    return at < a.turnClosedAt + tolerance;
  }

  private reviveIfOffline(a: AgentState, at: number, live: Live): boolean {
    if (a.status !== 'offline') return false;
    a.endedAt = undefined;
    a.status = 'idle';
    a.statusSince = at;
    a.turnOpen = false;
    // back in the office: who it is now is settled before any feed item names it
    if (live) this.identifyArriving(a);
    return true;
  }

  private openTurnIfClosed(a: AgentState, at: number): void {
    if (a.turnOpen) return;
    a.turnOpen = true;
    a.turnStartedAt = at;
    // a turn without a prompt continues the current unit of work (late block, auto-continuation)
    if (!a.work) a.work = newWork(at);
  }

  private closeOpenTools(a: AgentState): void {
    a.open.clear();
    a.toolInputs.clear();
    a.currentTool = undefined;
  }

  private syncActivityFromOpenTools(a: AgentState): void {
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

  /**
   * Clear the current waiting state if `e` is newer than it (docs/STATE-TABLE.md principle 5).
   * 'always': the person acted or the wait's own tool ended (approved / refused / answered).
   * 'movedOn': the session went on — (v0.3.0) for a certain wait only once the reorder window has
   * passed, since a signal closer than that may have come before the wait.
   */
  private clearWaiting(a: AgentState, e: NormalizedEvent, how: 'always' | 'movedOn'): void {
    if (!a.waiting) return;
    if (e.at < a.waitingSince) return; // older record (e.g. transcript lagging behind a hook)
    if (how === 'movedOn' && this.holdsWindow(a) && e.at < a.waitingSince + REGISTRY_TIMING.reorderWindowMs) return;
    a.waiting = undefined;
    a.waitToolId = undefined;
    a.guessFeed = undefined;
    if (a.status === 'waiting') {
      if (a.turnOpen) {
        this.setStatus(a, 'working', e.at, false);
        this.syncActivityFromOpenTools(a);
      } else {
        this.setStatus(a, 'idle', e.at, false);
        a.activity = 'none';
      }
    }
  }

  private setWaiting(
    a: AgentState,
    info: WaitingInfo,
    at: number,
    live: Live,
    tool?: string,
    toolId?: string,
    hookGuess = false,
    guessFor?: { name: string; summary?: string }
  ): void {
    const prev = a.waiting;
    const wasWaiting = a.status === 'waiting';
    // (v0.3.0) a guess never replaces a certain wait (docs/STATE-TABLE.md row notify.other)
    if (wasWaiting && prev?.certain && !info.certain) return;
    a.hookGuess = hookGuess && !info.certain ? (guessFor ? { tool: guessFor } : {}) : undefined;
    // the tool the wait is about: the one given, else the one already known for this wait, else
    // the most recent open tool that may need permission
    if (toolId !== undefined) a.waitToolId = toolId;
    else if (!(wasWaiting && prev?.certain && a.waitToolId !== undefined)) a.waitToolId = this.permissionCandidate(a)?.id;
    a.waiting = info;
    if (!(wasWaiting && prev?.certain && info.certain)) a.waitingSince = info.certain ? at : Math.min(at, a.lastActivityAt);
    this.setStatus(a, 'waiting', at, live, undefined, true);
    const changed =
      !wasWaiting ||
      !prev ||
      prev.reason !== info.reason ||
      (!prev.certain && info.certain);
    if (!changed) return;
    // a held guess is superseded by a new wait (its confirmation included); the same guess
    // reported again keeps it
    a.guessFeed = undefined;
    this.addTimeline(
      a,
      'status',
      `waiting (${info.reason}${info.certain ? '' : '?'})${info.message ? `: ${clipLine(info.message, 200)}` : ''}`,
      at,
      undefined,
      'waiting',
      // (WP9) a guessed wait is history as a guess, never as "等你处理" (TRUST §2.4)
      !info.certain
    );
    if (live) {
      const params: Record<string, string | number> = { reason: info.reason, certain: info.certain ? 1 : 0 };
      if (info.message) params.message = clipLine(info.message, 200);
      if (tool) params.tool = tool;
      // (v0.3.0) a PermissionRequest guess announces itself only if no confirmation follows within
      // a reorder window: in-order (guess, then notice) and overtaken (notice, then the dropped
      // guess) deliveries then give the same single feed item
      if (a.hookGuess) a.guessFeed = { at, params };
      else this.feed(a, 'waiting', 'warning', at, params);
    }
  }

  private setStatus(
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
    if (status !== 'working') a.unconfirmedSince = undefined;
    if (status !== 'working' && status !== 'waiting') a.activity = 'none';
    // the error is history once the agent does something again (going offline keeps it)
    if (status !== 'error' && status !== 'offline') a.lastError = undefined;
    if (!skipTimeline && (status === 'done' || status === 'resting' || status === 'offline')) {
      this.addTimeline(a, 'status', timelineText ?? status, at, undefined, status);
    }
  }

  private goOffline(a: AgentState, at: number, live: Live): void {
    if (a.status === 'offline') return;
    a.turnOpen = false;
    a.turnClosedAt = Math.max(a.turnClosedAt ?? at, at);
    this.closeOpenTools(a);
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

  private feedArrived(a: AgentState, at: number, first = false): void {
    this.feed(a, 'arrived', 'info', at, a.project.name ? { project: a.project.name } : {}, first);
  }

  private countSession(a: AgentState, at: number): void {
    if (a.kind !== 'main' || at < this.day.start) return;
    if (!this.today.sessions.has(a.ref.sessionId)) {
      this.today.sessions.add(a.ref.sessionId);
      this.statsDirty = true;
    }
  }

  private permissionModeOf(a: AgentState): string | undefined {
    if (a.permissionMode) return a.permissionMode;
    if (a.parentId) return this.agents.get(a.parentId)?.permissionMode;
    return undefined;
  }

  /** (v0.3.0) the most recent open tool that may be waiting for permission */
  /** (v0.3.0) a call of `tool` that ended within the reorder window before `at` */
  private recentlyEnded(a: AgentState, tool: { name: string; summary?: string }, at: number): boolean {
    for (const t of a.tools.values()) {
      if (t.endedAt !== undefined && at - t.endedAt < REGISTRY_TIMING.reorderWindowMs && sameCall(t, tool)) return true;
    }
    return false;
  }

  private permissionCandidate(a: AgentState): ToolCall | undefined {
    let candidate: ToolCall | undefined;
    for (const t of a.open.values()) if (mayNeedPermission(t.name) || t.name === 'ExitPlanMode') candidate = t;
    return candidate;
  }

  private hooksActive(a: AgentState, now: number): boolean {
    const t = this.hookSeen.get(a.ref.sessionId);
    return t !== undefined && now - t <= REGISTRY_TIMING.hookSuppressMs;
  }

  /* ---------------------------------- linking ---------------------------------- */

  private link(child: AgentState): void {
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

  private unlink(child: AgentState): void {
    if (!child.parentId || !child.linkedToolUseId) return;
    const parent = this.agents.get(child.parentId);
    const d = parent?.delegations.find((x) => x.toolUseId === child.linkedToolUseId);
    if (d && d.childId === child.id) delete d.childId;
    child.linkedToolUseId = undefined;
  }

  private linkChildrenOf(parent: AgentState): void {
    const children = [...this.agents.values()]
      .filter((c) => c.parentId === parent.id && !c.linkedToolUseId)
      .sort((x, y) => x.createdAt - y.createdAt);
    // explicit ids first, then time-based pairing
    for (const c of children) if (c.parentToolUseId) this.link(c);
    for (const c of children) if (!c.parentToolUseId) this.link(c);
  }

  /* ---------------------------------- timers ---------------------------------- */

  private applyTimers(now: number, live: Live): void {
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
      const offlineMs =
        a.status === 'waiting' && a.waiting?.certain ? Math.max(REGISTRY_TIMING.certainWaitOfflineMinMs, activeMs * 4) : activeMs;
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
      this.refreshUnconfirmed(a, now);
    }
  }

  private applyPermissionHeuristic(a: AgentState, now: number, live: Live): void {
    if (a.lastSemantic !== 'tool.start' || a.open.size === 0) return;
    if (this.hooksActive(a, now)) return;
    const mode = this.permissionModeOf(a);
    if (mode === 'bypassPermissions' || mode === 'dontAsk') return;
    let candidate: ToolCall | undefined;
    for (const t of a.open.values()) {
      if (!(mayNeedPermission(t.name) || t.name === 'ExitPlanMode')) continue;
      if (mode === 'acceptEdits' && EDIT_TOOLS.has(t.name)) continue;
      candidate = t;
    }
    if (!candidate) return;
    // (WP9) hooks were live when this tool started: a permission prompt for it would arrive as a
    // hook event, so a long silence is a long tool (see "unconfirmed"), not a hidden prompt
    const hookAt = this.hookSeen.get(a.ref.sessionId);
    if (hookAt !== undefined && hookAt >= candidate.startedAt - REGISTRY_TIMING.hookSuppressMs) return;
    const threshold = mode === 'auto' ? REGISTRY_TIMING.autoModePermissionWaitMs : REGISTRY_TIMING.permissionWaitMs;
    if (now - a.lastActivityAt < threshold) return;
    const message = candidate.summary && candidate.summary !== candidate.name ? `${candidate.name}: ${candidate.summary}` : candidate.name;
    const crossing = a.lastActivityAt + threshold;
    const feedLive = live && now - crossing <= REGISTRY_TIMING.catchUpMs;
    this.setWaiting(a, { reason: 'permission', certain: false, message }, Math.min(now, crossing), feedLive, candidate.name);
    this.markDirty(a);
  }

  private removeAgent(id: AgentId): void {
    const a = this.agents.get(id);
    if (!a) return;
    this.agents.delete(id);
    this.dirty.delete(id);
    this.removed.add(id);
    this.statsDirty = true;
    if (a.parentId) {
      const parent = this.agents.get(a.parentId);
      const d = parent?.delegations.find((x) => x.childId === id);
      if (d) delete d.childId;
    }
    this.scheduleFlush();
  }

  /* --------------------------------- today stats --------------------------------- */

  private resetDay(now: number): void {
    this.day = { start: localMidnight(now), next: nextLocalMidnight(now) };
    this.today = { usage: zeroUsage(), toolCalls: 0, edits: 0, commands: 0, deliveries: 0, sessions: new Set() };
  }

  private ensureDay(now: number): void {
    if (now >= this.day.next || now < this.day.start - 3_600_000) {
      this.resetDay(now);
      this.statsDirty = true;
      this.scheduleFlush();
    }
  }

  /* ------------------------------- timeline / feed ------------------------------- */

  private addTimeline(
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

  private updateToolTimeline(a: AgentState, t: ToolCall, preview?: string): void {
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

  private feed(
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

  private emitFeed(item: FeedItem): void {
    for (const cb of [...this.feedListeners]) {
      try {
        cb(item);
      } catch (err) {
        console.warn('[registry] feed listener failed', err);
      }
    }
  }

  /* -------------------------------- snapshots -------------------------------- */

  private nameOf(a: AgentState): string {
    return a.identity?.name ?? this.nicknames[a.id] ?? a.generatedName;
  }

  /** Names in use by the agents present (generated + effective), for unique generated names. */
  private takenNames(): Set<string> {
    const taken = new Set<string>();
    for (const a of this.agents.values()) {
      taken.add(a.generatedName);
      taken.add(this.nameOf(a));
    }
    return taken;
  }

  private markDirty(a: AgentState): void {
    a.snapCache = undefined;
    if (this.agents.has(a.id)) this.dirty.add(a.id);
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.flushHandle !== undefined) return;
    const elapsed = this.clock() - this.lastFlushAt;
    const delay = Math.max(0, Math.min(this.updateIntervalMs, this.updateIntervalMs - elapsed));
    this.flushHandle = this.timers.setTimeout(() => {
      this.flushHandle = undefined;
      this.flushUpdates();
    }, delay);
  }

  private snapshot(a: AgentState): AgentSnapshot {
    if (a.snapCache) return a.snapCache;
    const s: AgentSnapshot = {
      id: a.id,
      sessionId: a.ref.sessionId,
      kind: a.kind,
      origin: a.origin,
      displayName: this.nameOf(a),
      avatarSeed: a.identity?.seed ?? a.avatarSeed,
      project: { ...a.project },
      status: a.status,
      activity: a.activity,
      statusSince: a.statusSince,
      usage: { ...a.usage },
      counters: { ...a.counters },
      createdAt: a.createdAt,
      lastActivityAt: a.lastActivityAt
    };
    if (a.ref.subagentId) s.subagentId = a.ref.subagentId;
    if (a.parentId) s.parentId = a.parentId;
    if (a.role) s.role = a.role;
    if (a.title) s.title = a.title;
    if (a.firstPrompt) s.firstPrompt = a.firstPrompt;
    if (a.lastPrompt) s.lastPrompt = a.lastPrompt;
    if (a.lastText) s.lastText = a.lastText;
    if (a.model) s.model = a.model;
    if (a.permissionMode) s.permissionMode = a.permissionMode;
    if (a.currentTool) s.currentTool = { ...a.currentTool };
    if (a.waiting) s.waiting = { ...a.waiting };
    if (a.lastError) s.lastError = a.lastError;
    if (a.todos) s.todos = a.todos.map((t) => ({ ...t }));
    if (a.turnStartedAt !== undefined) s.turnStartedAt = a.turnStartedAt;
    if (a.claudeVersion) s.claudeVersion = a.claudeVersion;
    if (a.entrypoint) s.entrypoint = a.entrypoint;
    if (a.configDir) s.configDir = a.configDir;
    if (a.liveText) s.liveText = { ...a.liveText };
    if (a.unconfirmedSince !== undefined && a.status === 'working') s.unconfirmedSince = a.unconfirmedSince;
    if (a.identity) {
      s.staffId = a.identity.staffId;
      s.departmentId = a.identity.departmentId;
    }
    if (a.delivery) {
      s.delivery = {
        ...a.delivery,
        ...(a.delivery.files ? { files: [...a.delivery.files] } : {}),
        ...(a.delivery.items ? { items: a.delivery.items.map((i) => ({ ...i })) } : {})
      };
    }
    a.snapCache = s;
    return s;
  }
}

/* ------------------------------------------------------------------------------------ */

function newWork(startAt: number): TurnWork {
  return { startAt, edits: 0, commands: 0, files: [], delivered: false, writes: new Map(), commandPaths: new Map(), verifyGen: 0 };
}

/** (WP12) events that show the person at work on a given day */
const ACTIVITY_EVENTS: ReadonlySet<NormalizedEventType> = new Set<NormalizedEventType>([
  'user.prompt',
  'assistant.text',
  'assistant.thinking',
  'tool.start',
  'tool.end',
  'turn.end'
]);

/**
 * (WP10) Demo agents are not verified (their files do not exist): their deliverables are the
 * candidates themselves, as `demo://` paths the main process refuses to open.
 */
function demoItems(cwd: string, candidates: readonly DeliveryCandidate[]): DeliveryItem[] {
  const seen = new Set<string>();
  const items: DeliveryItem[] = [];
  for (const c of candidates) {
    const name = baseName(c.path);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const path = demoPath(cwd || 'demo', name);
    items.push({ path, name, kind: deliveryKindOf(path) });
  }
  return items.sort((x, y) => KIND_PRIORITY.indexOf(x.kind) - KIND_PRIORITY.indexOf(y.kind)).slice(0, 20);
}

/** (v0.3.0) a signal we cannot read: no evidence of anything but a live process */
/** (v0.3.0) the tool a `waiting` event names (hook PermissionRequest), if well formed */
function guessTool(t: unknown): { name: string; summary?: string } | undefined {
  if (!t || typeof t !== 'object') return undefined;
  const { name, summary } = t as { name?: unknown; summary?: unknown };
  if (typeof name !== 'string' || !name) return undefined;
  return typeof summary === 'string' && summary ? { name, summary } : { name };
}

/** (v0.3.0) a call is the one a PermissionRequest names: same tool, same input summary */
function sameCall(t: { name: string; summary?: string }, tool: { name: string; summary?: string }): boolean {
  return t.name === tool.name && (tool.summary === undefined || t.summary === tool.summary);
}

function isUnknownSignal(e: NormalizedEvent): boolean {
  return e.type === 'heartbeat' && e.signal === 'unknown';
}

function createsAgent(type: NormalizedEventType): boolean {
  switch (type) {
    case 'session.end':
    case 'heartbeat':
    case 'waiting.cleared':
    case 'tool.end':
    case 'turn.end':
      return false;
    default:
      return true;
  }
}

function feedText(kind: FeedKind, name: string, p: Record<string, string | number>): string {
  const s = (k: string): string => (p[k] === undefined ? '' : String(p[k]));
  switch (kind) {
    case 'arrived':
      return `${name} arrived${s('project') ? ` (${s('project')})` : ''}`;
    case 'left':
      return `${name} left${s('project') ? ` (${s('project')})` : ''}`;
    case 'finished':
      return `${name} finished${s('title') ? ` "${s('title')}"` : ''} in ${s('durationSec')}s`;
    case 'waiting':
      switch (s('reason')) {
        case 'permission':
          return `${name} needs your permission${s('tool') ? ` for ${s('tool')}` : ''}`;
        case 'question':
          return `${name} has a question${s('message') ? `: ${s('message')}` : ''}`;
        case 'input':
          return `${name} is waiting for your input`;
        default:
          return `${name} is waiting for you`;
      }
    case 'error':
      return `${name} hit an error${s('message') ? `: ${s('message')}` : ''}`;
    case 'subagent':
      return `${name} started subagent ${s('child')}${s('description') ? `: ${s('description')}` : ''}`;
    case 'tool':
      return `${name} is editing ${s('summary') || s('tool')}`;
    case 'prompt':
      return `${name} got a new task: ${s('text')}`;
    default:
      return name;
  }
}

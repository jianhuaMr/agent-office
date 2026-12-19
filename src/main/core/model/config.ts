/**
 * Registry configuration: thresholds the user can change, the fixed timing rules of
 * docs/STATE-TABLE.md, the limits of the widget data fields, and the options / collaborators the
 * registry is built with. PURE TS.
 */
import type { Locale } from '@shared/types';
import { DELIVERY_KEEP_HOURS } from '@shared/types';
import type { DeliveryVerifier, StaffHooks } from './identity';
import type { SourceDialect } from '../sources/sessionSource';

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
  /**
   * (v0.3.0) What the session source's tool names and permission modes mean (docs/DESIGN.md
   * §5.4, `SessionSource`). Default: the Claude Code dialect.
   */
  dialect?: SourceDialect;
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
export const WORK_CANDIDATES_MAX = 200;
export const DELIVERY_KEEP_MS = DELIVERY_KEEP_HOURS * 3_600_000;
/** (WP10) how long the files of an acknowledged delivery stay openable from its card (§2.5) */
export const SEEN_DELIVERY_OPEN_MS = 12 * 3_600_000;

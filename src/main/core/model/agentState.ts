/**
 * The per-session state the state machine keeps (internal: never leaves the main process as is;
 * the view model turns it into `AgentSnapshot`s). PURE TS.
 */
import type { AgentRef, NormalizedEventType, SourceKind } from '@shared/events';
import type {
  AgentActivity,
  AgentCounters,
  AgentId,
  AgentKind,
  AgentOrigin,
  AgentSnapshot,
  AgentStatus,
  Delivery,
  LiveText,
  ProjectInfo,
  TimelineEntry,
  TodoItem,
  TokenUsage,
  ToolCall,
  WaitingInfo
} from '@shared/types';
import type { AgentIdentity } from './identity';
import type { BoundedSet } from './helpers';

export interface EarlyEnd {
  at: number;
  isError: boolean;
  denied: boolean;
  interrupted: boolean;
  preview?: string;
}

export interface Delegation {
  toolUseId: string;
  at: number;
  description?: string;
  subagentType?: string;
  childId?: AgentId;
}

/** (WP8) What happened since the last user prompt (the unit of work a delivery reports). */
export interface TurnWork {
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
  /** (v0.3.0) its end was seen as it happened (not replayed): its delivery may be acted out */
  endLive?: boolean;
}

/**
 * (v0.3.0, docs/STATE-TABLE.md §5) The unit of work a new prompt replaced, kept so that signals of
 * that turn arriving after the prompt (its end, its late reply, its last tool results) settle it
 * instead of the new turn.
 */
export interface PrevTurn {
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

export interface AgentState {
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
   * (v0.3.0, docs/STATE-TABLE.md row wait.long) a certain permission wait for a call that may run
   * long stood unanswered for a minute while the person was (or may have been) here: it is no
   * longer drawn as "waiting for you" but as "maybe running" (working, unconfirmed since `since`)
   * until that call's own result, the end of the turn, a new prompt or a new wait.
   */
  longRun?: { toolId: string; since: number };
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

/** an event (or timer crossing) that happens now, as opposed to history being rebuilt */
export type Live = boolean;

export function newWork(startAt: number): TurnWork {
  return { startAt, edits: 0, commands: 0, files: [], delivered: false, writes: new Map(), commandPaths: new Map(), verifyGen: 0 };
}

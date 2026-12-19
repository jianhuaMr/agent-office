/**
 * Shared domain contract between main, preload and renderer.
 * Owned by the architect. Implementers: do NOT change shapes here without
 * reporting it; add optional fields only if unavoidable and mention them.
 */

import { primaryKind, type DeliveryItem, type DeliveryKind } from './delivery';
export type { DeliveryItem, DeliveryKind } from './delivery';

/** Unique id of an agent in the office.
 *  main session:  `${sessionId}`
 *  subagent:      `${sessionId}/${subagentId}` */
export type AgentId = string;

export type AgentOrigin = 'cli' | 'office' | 'demo';
export type AgentKind = 'main' | 'subagent';

/** Coarse status: drives position in the office, badges, notifications. */
export type AgentStatus =
  | 'working' // thinking or running a tool
  | 'waiting' // needs the user (permission / question / input)
  | 'done' // just finished a turn (transient, ~doneHoldSeconds)
  | 'idle' // finished, waiting for the next prompt
  | 'resting' // idle for a long time (sofa / sleeping)
  | 'error' // last turn ended with an error (until next activity)
  | 'offline'; // inactive beyond the active window, or session ended -> leaves the office

/** Fine-grained activity, meaningful while working/waiting. */
export type AgentActivity =
  | 'thinking'
  | 'writing' // Edit / Write / MultiEdit / NotebookEdit
  | 'reading' // Read
  | 'searching' // Grep / Glob / LS / ToolSearch
  | 'running' // Bash / PowerShell / BashOutput / KillShell / Monitor
  | 'browsing' // WebFetch / WebSearch
  | 'delegating' // Agent / Task / SendMessage
  | 'planning' // TodoWrite / TaskCreate / TaskUpdate / EnterPlanMode / ExitPlanMode
  | 'asking' // AskUserQuestion
  | 'tooling' // MCP and any other tool
  | 'none';

export interface ToolCall {
  /** tool_use id */
  id: string;
  /** raw tool name, e.g. "Edit", "mcp__github__create_issue" */
  name: string;
  activity: AgentActivity;
  /** short human summary of the input, e.g. "src/App.tsx" or "npm test" (<= 120 chars) */
  summary: string;
  startedAt: number;
  endedAt?: number;
  isError?: boolean;
  /**
   * (WP9) The user (or a permission rule) refused it: the tool never ran. Implies `isError`.
   * Shown as "not run (you denied it)"; never described as done (docs/TRUST.md §2.1).
   */
  denied?: boolean;
}

export interface TodoItem {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
  activeForm?: string;
}

export interface TokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface ProjectInfo {
  /** normalized cwd used for grouping (lower-cased on win32, no trailing slash) */
  key: string;
  cwd: string;
  /** basename of cwd */
  name: string;
  gitBranch?: string;
}

export interface ApprovalRequest {
  requestId: string;
  toolName: string;
  /** short summary of what the tool wants to do */
  summary: string;
  /** tool input (may be truncated for transport) */
  input: unknown;
  createdAt: number;
}

export type WaitingReason = 'permission' | 'question' | 'input' | 'unknown';

export interface WaitingInfo {
  reason: WaitingReason;
  message?: string;
  /** false when inferred heuristically (render "?" instead of "!") */
  certain: boolean;
  /** present only for office agents whose tool call awaits approval in the app */
  approval?: ApprovalRequest;
}

export interface AgentCounters {
  toolCalls: number;
  edits: number;
  commands: number;
  errors: number;
  turns: number;
}

export interface AgentCapabilities {
  /** can receive follow-up messages from the app (office agents) */
  canMessage: boolean;
  canInterrupt: boolean;
  canApprove: boolean;
}

export interface AgentSnapshot {
  id: AgentId;
  sessionId: string;
  /** subagent id (agent-<id>.jsonl) when kind === 'subagent' */
  subagentId?: string;
  parentId?: AgentId;
  kind: AgentKind;
  origin: AgentOrigin;
  displayName: string;
  /** 32-bit unsigned seed; the engine derives appearance from it deterministically */
  avatarSeed: number;
  /** role preset id (office agents) or subagent_type (subagents) */
  role?: string;
  project: ProjectInfo;
  /** ai-title / custom title / subagent description */
  title?: string;
  firstPrompt?: string;
  lastPrompt?: string;
  /** last assistant text, trimmed to 500 chars */
  lastText?: string;
  model?: string;
  permissionMode?: string;
  status: AgentStatus;
  activity: AgentActivity;
  /** epoch ms when `status` last changed */
  statusSince: number;
  /**
   * (WP9) Set while `status === 'working'` but the newest evidence (transcript growth, hook
   * event, SDK message — the agent's own or one of its subagents') is older than the staleness
   * threshold (docs/TRUST.md §2.3): the epoch ms the threshold was crossed. Cleared by any new
   * evidence. Attention level 'unconfirmed': the UI must not claim the agent is doing anything.
   */
  unconfirmedSince?: number;
  /**
   * (WP9) Office agents only: whether the Claude Code process the office started for this agent
   * is still running — a fact the "unconfirmed" text may add ("the process is still running").
   */
  processRunning?: boolean;
  /**
   * (WP12) The persistent person this agent is (docs/OFFICE.md §1.2): `StaffDirectory.staff[].id`.
   * When set, `displayName` is that person's name and `avatarSeed` their seed. Absent for agents
   * not bound yet (the first moments of a session) and in builds without a staff directory.
   */
  staffId?: string;
  /** (WP12) the department (project) the agent works for: `StaffDirectory.departments[].id` */
  departmentId?: string;
  currentTool?: ToolCall;
  waiting?: WaitingInfo;
  /** last error message (API error / failed turn), cleared on the next activity; <= 300 chars */
  lastError?: string;
  /**
   * (WP8) What the agent is thinking / saying right now, for the widget and the office bubble:
   * the latest non-empty `thinking` block or assistant `text` of the current turn (whitespace
   * collapsed, <= 240 chars). Cleared when a new turn starts. Absent when the transcript holds no
   * readable text (e.g. redacted / omitted thinking): the UI then shows the tool / activity
   * phrase with its elapsed time — never a bare "…".
   */
  liveText?: LiveText;
  /**
   * (WP8) A finished turn the user has not looked at yet ("holds a document"). Set when a turn
   * ends normally (not interrupted by the user, not an error); cleared by
   * `agents:acknowledge`, or when the next user prompt starts a new turn. While set, a live
   * session does not go offline for inactivity before `DELIVERY_KEEP_HOURS` (the user may be
   * away). A session that ends takes its delivery with it (TRUST.md §2.2); the files stay
   * openable from the profile's recent work.
   */
  delivery?: Delivery;
  todos?: TodoItem[];
  usage: TokenUsage;
  counters: AgentCounters;
  createdAt: number;
  lastActivityAt: number;
  /** epoch ms when the current/last turn started */
  turnStartedAt?: number;
  capabilities: AgentCapabilities;
  claudeVersion?: string;
  /** 'cli' | 'sdk-ts' | 'claude-vscode' | 'remote_mobile' | ... */
  entrypoint?: string;
  /** source config dir this agent was discovered in (for multi-config setups) */
  configDir?: string;
}

export interface LiveText {
  text: string;
  kind: 'thinking' | 'text';
  /** epoch ms of the transcript line / stream event it came from */
  at: number;
}

export interface Delivery {
  /** epoch ms the turn ended */
  at: number;
  /** turn duration in seconds */
  durationSec: number;
  /** the final assistant message, first lines, whitespace collapsed, <= 200 chars */
  summary?: string;
  /** edits / commands made during this turn */
  edits: number;
  commands: number;
  /** basenames of distinct files edited during this turn, most recent first, <= 5 */
  files?: string[];
  /**
   * (WP10) What lies on the desk (docs/OFFICE.md §2.3): `primaryKind(items)`, 'note' when the
   * turn produced no verified file. Absent in old producers: read it with `deliveryKind(d)`.
   */
  kind?: DeliveryKind;
  /**
   * (WP10) Files verified on disk at the end of the turn (exists, regular file, modified during
   * the turn; docs/OFFICE.md §2.4), sorted by kind priority then recency, <= 20. Only these
   * paths may be opened (`delivery:open`).
   */
  items?: DeliveryItem[];
  /** (WP10) the final assistant message in full, <= 4000 chars (the delivery card) */
  text?: string;
}

/** (WP10) The kind of a delivery, also for producers that predate `Delivery.kind`. */
export function deliveryKind(d: Pick<Delivery, 'kind' | 'items'>): DeliveryKind {
  return d.kind ?? primaryKind(d.items);
}

/** hours an unacknowledged delivery keeps its agent in the office (see `AgentSnapshot.delivery`) */
export const DELIVERY_KEEP_HOURS = 12;

export type TimelineKind = 'prompt' | 'text' | 'tool' | 'status' | 'subagent' | 'error' | 'approval';

export interface TimelineEntry {
  id: string;
  at: number;
  kind: TimelineKind;
  /** human readable line (already summarized; renderer may localize status lines via `status`) */
  text: string;
  tool?: ToolCall;
  status?: AgentStatus;
  /**
   * (WP9) A status entry the office inferred rather than observed — a guessed wait
   * (`WaitingInfo.certain === false`). The timeline must word it as a guess ("可能在等你"),
   * never as a certain state (docs/TRUST.md §2.4).
   */
  uncertain?: boolean;
}

export type FeedKind =
  | 'arrived'
  | 'left'
  | 'finished'
  | 'waiting'
  | 'error'
  | 'subagent'
  | 'tool'
  | 'prompt';

/**
 * Standard `params` per FeedKind (all optional unless noted; strings unless noted):
 *   arrived  : project
 *   left     : project
 *   finished : durationSec (number), title
 *   waiting  : reason (WaitingReason), message, tool
 *   error    : message
 *   subagent : child (child display name), description
 *   tool     : tool (raw tool name), summary, activity (AgentActivity)
 *   prompt   : text (<= 120 chars)
 */
export interface FeedItem {
  id: string;
  at: number;
  agentId: AgentId;
  agentName: string;
  level: 'info' | 'success' | 'warning' | 'error';
  kind: FeedKind;
  /** fallback text (English); renderer localizes using kind + params */
  text: string;
  params?: Record<string, string | number>;
}

export interface OfficeStats {
  working: number;
  waiting: number;
  idle: number; // done + idle + resting
  offline: number;
  total: number;
  today: {
    usage: TokenUsage;
    toolCalls: number;
    sessions: number;
    edits: number;
    commands: number;
    /** (WP8) deliveries produced today (normal turn ends of main agents), acknowledged or not */
    deliveries?: number;
  };
}

export interface AgentsUpdate {
  seq: number;
  /** when present, replaces the whole list */
  full?: AgentSnapshot[];
  upserts?: AgentSnapshot[];
  removed?: AgentId[];
  stats: OfficeStats;
}

/* ---------------------------- dispatch (office agents) ---------------------------- */

export type DispatchPermissionMode = 'default' | 'acceptEdits' | 'plan' | 'bypassPermissions';

export interface DispatchSpec {
  prompt: string;
  cwd: string;
  roleId?: string;
  /** 'default' | 'opus' | 'sonnet' | 'haiku' | full model id */
  model?: string;
  permissionMode: DispatchPermissionMode;
  /** custom display name */
  name?: string;
}

export type ApprovalDecision =
  | { behavior: 'allow'; /** allow this tool for the rest of the session */ always?: boolean }
  | { behavior: 'deny'; message?: string };

export interface RolePreset {
  id: string;
  name: { 'zh-CN': string; en: string };
  description: { 'zh-CN': string; en: string };
  /** appended to the Claude Code system prompt */
  systemPromptAppend: string;
  /** optional tool allow-list hint; undefined = all */
  allowedTools?: string[];
  /** preferred shirt color index for the avatar (0..15) */
  colorHint?: number;
}

/* ---------------------------- environment / hooks ---------------------------- */

export interface HooksStatus {
  /** all office hook entries are present in settings.json */
  installed: boolean;
  /** some but not all present */
  partial: boolean;
  settingsPath: string;
  serverRunning: boolean;
  port?: number;
  lastEventAt?: number;
  error?: string;
  /** how the installed office entries deliver events (absent when not installed) */
  transport?: HookTransport;
  /** (WP5b) the transport an install would write now: settings.hooks.transport, 'auto' resolved */
  targetTransport?: HookTransport;
  /**
   * (v0.3.0) other settings.json files holding office entries: an earlier install into
   * `~/.claude` before the primary dir followed a login-shell CLAUDE_CONFIG_DIR. They make the
   * status `partial` and are removed by uninstall; absent when there are none.
   */
  otherSettingsPaths?: string[];
}

/**
 * How Claude Code delivers hook events to the office:
 * - 'http'    — native `{"type":"http"}` hooks (Claude Code >= 2.1.63). Synchronous; when the
 *               office is not running, Claude Code reports a hook error for each event.
 * - 'command' — `{"type":"command","async":true}` running `curl … || true` (macOS/Linux with
 *               curl). Never blocks, output discarded, always exits 0: silent when the office is
 *               not running, and nothing it receives can influence Claude Code.
 */
export type HookTransport = 'http' | 'command';

export interface HooksPreview {
  settingsPath: string;
  before: string;
  after: string;
  /** settings.json did not exist yet */
  creates: boolean;
  /** (WP5b) transport of the entries `after` contains */
  transport?: HookTransport;
}

export interface ConfigDirInfo {
  path: string;
  exists: boolean;
  /** number of session files seen in the history window */
  sessionCount?: number;
}

export interface ClaudeEnvInfo {
  cliFound: boolean;
  cliPath?: string;
  cliVersion?: string;
  sdkAvailable: boolean;
  sdkError?: string;
  configDirs: ConfigDirInfo[];
  hooks: HooksStatus;
  platform: string;
  appVersion: string;
}

/* ---------------------------- settings ---------------------------- */

export type LocaleSetting = 'auto' | 'zh-CN' | 'en';
export type Locale = 'zh-CN' | 'en';

/**
 * (WP8) The widget's three forms (docs/WIDGET.md §2):
 * - 'office' — the mini office island: watch the team work, live thoughts in bubbles
 * - 'roster' — a row of employee cards for a screen corner: everyone at a glance
 * - 'pill'   — a minimal status capsule: only "does anyone need me?"
 */
export type WidgetForm = 'office' | 'roster' | 'pill';

/** Screen corner the widget is anchored to: it grows / shrinks away from that corner. */
export type WidgetAnchor = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

export interface WidgetPlacement {
  /** Electron display id the widget was last placed on (restored when that display returns) */
  displayId?: number;
  anchor: WidgetAnchor;
  /** CSS px from the anchored corner of that display's work area to the widget's same corner */
  offsetX: number;
  offsetY: number;
}

export interface WidgetSettings {
  enabled: boolean;
  alwaysOnTop: boolean;
  clickThrough: boolean;
  /** 1..3 integer pixel scale */
  scale: number;
  /** legacy (<= 0.1.5) absolute bounds; migrated to `placement` on first use */
  bounds?: { x: number; y: number; width: number; height: number };
  /** (WP8) current form; default 'office' (first enable picks by display count, see WIDGET.md §8) */
  form: WidgetForm;
  /** (WP8) false until the user (or the first-enable default) chose a form / position */
  placed: boolean;
  /** (WP8) where the widget sits; the window size comes from the form + content */
  placement?: WidgetPlacement;
  /** (WP8) roster form: max cards before the "+N" card (3..12, default 8) */
  rosterMax: number;
  /** (WP8) focus mode until this epoch ms: ambient animation stops, only "needs me" moves */
  focusUntil?: number;
  /** (WP8) show the "while you were away" card when the user comes back after >= 5 min idle */
  awayDigest: boolean;
}

/**
 * (v0.3.0) Board mode (UI name 副屏模式, docs/BOARD.md): the display the board was last shown on,
 * as Electron reported it. Re-found on later connects by id, else by a unique label + size, else
 * by a unique non-primary label (the resolution changed).
 */
export interface BoardDisplayRef {
  id: number;
  label: string;
  /** display bounds in DIP */
  width: number;
  height: number;
  scaleFactor: number;
}

/** (v0.3.0) `Settings.board` */
export interface BoardSettings {
  /** the user turned board mode on (it stays on while its display is away) */
  enabled: boolean;
  /** where it is shown; absent until it was first shown */
  display?: BoardDisplayRef;
}

/** (v0.3.0) off; shown on its display; waiting = on, but its display is not connected */
export type BoardPhase = 'off' | 'shown' | 'waiting';

export interface BoardStatus {
  phase: BoardPhase;
  display?: BoardDisplayRef;
  /** the last request to turn it on found no display to use (shown inline, never a dialog) */
  reason?: 'no-display';
}

/** (v0.3.0) a display the board can be put on (`board:displays`) */
export interface BoardDisplayOption extends BoardDisplayRef {
  primary: boolean;
  internal: boolean;
  /** the board is shown on / waiting for this display */
  current: boolean;
  /** (v0.3.0) the board is off and turning it on would put it here: the saved display, matched
   *  among the connected ones (absent: none saved, or it is not connected) */
  saved?: boolean;
}

export interface Settings {
  locale: LocaleSetting;
  /** extra config dirs besides ~/.claude and $CLAUDE_CONFIG_DIR */
  extraConfigDirs: string[];
  /** override for the claude executable used by dispatch */
  claudeExecutablePath?: string;
  activeWindowMinutes: number; // default 30
  historyHours: number; // default 24
  doneHoldSeconds: number; // default 20
  restingAfterMinutes: number; // default 5
  demoMode: 'off' | 'on' | 'auto'; // auto = show demo agents only when office is empty
  notifications: { waiting: boolean; finished: boolean };
  sound: boolean;
  reducedMotion: boolean;
  widget: WidgetSettings;
  /** transport: 'auto' = 'command' on macOS/Linux when curl is on PATH, otherwise 'http' */
  hooks: { enabled: boolean; port: number; token: string; transport: 'auto' | HookTransport };
  launchAtLogin: boolean;
  dispatch: {
    model: string; // 'default'
    permissionMode: DispatchPermissionMode;
    recentCwds: string[];
    roleId: string;
  };
  /** custom names given to agents, by AgentId */
  nicknames: Record<string, string>;
  onboardingDone: boolean;
  /** check GitHub Releases for app updates on startup and every 6 h (manual checks always work) */
  autoUpdate: boolean;
  /** (v0.3.0) board mode on a second display (docs/BOARD.md); absent = off */
  board?: BoardSettings;
}

/** In-app auto-update state (electron-updater; Windows NSIS installer and Linux AppImage only). */
export type UpdateState = 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'none' | 'error';

export interface UpdateStatus {
  /** false: this build cannot self-update (portable exe, macOS, deb, dev, E2E) -> offer the download page */
  supported: boolean;
  state: UpdateState;
  currentVersion: string;
  /** the newer version found / downloaded */
  version?: string;
  /** download progress 0..100 */
  percent?: number;
  error?: string;
  /** epoch ms of the last finished check */
  checkedAt?: number;
}

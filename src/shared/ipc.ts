/**
 * IPC contract. Owned by the architect.
 *
 * - `IpcInvoke` : renderer -> main request/response (ipcRenderer.invoke / ipcMain.handle)
 * - `IpcSend`   : renderer -> main fire-and-forget (ipcRenderer.send / ipcMain.on)
 * - `IpcEvents` : main -> renderer push (webContents.send / ipcRenderer.on)
 *
 * The preload maps `OfficeAPI` 1:1 onto these channels and exposes it as `window.office`.
 * Main-side modules register handlers with the typed helpers in `src/main/ipc.ts`.
 */
import type { AppearanceOverride, DepartmentTheme, StaffDirectory, StaffInfo } from './staff';
import type {
  AgentId,
  AgentsUpdate,
  ApprovalDecision,
  BoardDisplayOption,
  BoardStatus,
  ClaudeEnvInfo,
  DispatchSpec,
  FeedItem,
  HooksPreview,
  HooksStatus,
  Locale,
  RolePreset,
  Settings,
  TimelineEntry,
  UpdateStatus
} from './types';

/** (v0.3.0) 'board': the read-only office on a second display (docs/BOARD.md) */
export type WindowKind = 'main' | 'widget' | 'playground' | 'board';

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends Array<any> ? T[K] : T[K] extends object ? DeepPartial<T[K]> : T[K];
};

export interface InitialState {
  agents: AgentsUpdate; // `full` is always set
  settings: Settings;
  /** resolved UI locale */
  locale: Locale;
  appVersion: string;
  /** (WP12) the staff directory; absent only from a main process that predates it */
  staff?: StaffDirectory;
}

/** (WP12) `staff:edit` patch: null = back to automatic (generated name / auto title / seed look) */
export interface StaffPatch {
  name?: string | null;
  title?: string | null;
  appearance?: AppearanceOverride | null;
}

/** (WP12) `departments:edit` patch. `area` swaps with the department holding it; null = let the
 *  office choose. `name: null` = the folder name; `theme: 'auto'` = guessed again. */
export interface DepartmentPatch {
  name?: string | null;
  theme?: DepartmentTheme | 'auto';
  area?: number | null;
  pinned?: boolean;
}

/** (WP10) whose deliverable is being opened: the agent's current delivery, or a person's history */
export interface DeliveryRef {
  agentId?: AgentId;
  staffId?: string;
}

/**
 * (WP10) `delivery:open` rejects with an Error whose message starts with one of these codes
 * (Electron keeps only the message across IPC): the path is not a verified item of that
 * delivery / history, the action is not allowed for the file type, the file is gone, demo data,
 * or the file is there but the system could not open it (e.g. no application for the type —
 * the UI offers "show in folder" instead; never word this one as "the file is gone").
 */
export type DeliveryOpenError = 'delivery:not-allowed' | 'delivery:not-found' | 'delivery:demo' | 'delivery:open-failed';

/** (WP12) who would take a dispatched task in `cwd` (the dispatch dialog's preview) */
export interface StaffPreview {
  departmentName: string;
  /** absent = a new person would be hired */
  staffName?: string;
}

export interface ResumeResult {
  ok: boolean;
  /** the shell command that resumes the session (also useful for copy-to-clipboard) */
  command: string;
  error?: string;
}

/** renderer -> main, request/response. Tuple = arguments, R = resolved value */
export interface IpcInvoke {
  'office:getInitialState': { args: []; ret: InitialState };
  'agents:timeline': { args: [agentId: AgentId]; ret: TimelineEntry[] };
  'agents:rename': { args: [agentId: AgentId, name: string | null]; ret: void };
  /**
   * (WP8) the user has seen this agent's delivery ('all' = every agent's); clears `delivery`.
   * (v0.2.0) `at` = the `Delivery.at` the user actually saw: main clears only a delivery with
   * `at <= this`, so a newer delivery that arrived after the renderer's snapshot stays unseen.
   * Omitted = whatever the agent has now (older callers, 'all').
   */
  'agents:acknowledge': { args: [agentId: AgentId | 'all', at?: number]; ret: void };
  /** (WP12) the staff directory (docs/OFFICE.md §6.2) */
  'staff:get': { args: []; ret: StaffDirectory };
  'staff:edit': { args: [staffId: string, patch: StaffPatch]; ret: StaffInfo };
  'departments:edit': { args: [departmentId: string, patch: DepartmentPatch]; ret: StaffDirectory };
  'staff:preview': { args: [cwd: string]; ret: StaffPreview };
  /** (WP10) open / reveal a verified deliverable (validated in main, docs/OFFICE.md §2.5) */
  'delivery:open': { args: [ref: DeliveryRef, path: string, action: 'open' | 'reveal']; ret: void };
  'settings:get': { args: []; ret: Settings };
  'settings:update': { args: [patch: DeepPartial<Settings>]; ret: Settings };
  'env:get': { args: [refresh?: boolean]; ret: ClaudeEnvInfo };
  'dispatch:roles': { args: []; ret: RolePreset[] };
  'dispatch:start': { args: [spec: DispatchSpec]; ret: { agentId: AgentId } };
  'dispatch:send': { args: [agentId: AgentId, text: string]; ret: void };
  'dispatch:interrupt': { args: [agentId: AgentId]; ret: void };
  'dispatch:stop': { args: [agentId: AgentId]; ret: void };
  'dispatch:approve': { args: [agentId: AgentId, requestId: string, decision: ApprovalDecision]; ret: void };
  'hooks:preview': { args: []; ret: HooksPreview };
  'hooks:install': { args: []; ret: HooksStatus };
  'hooks:uninstall': { args: []; ret: HooksStatus };
  'shell:pickDirectory': { args: [defaultPath?: string]; ret: string | null };
  'shell:openPath': { args: [path: string]; ret: void };
  'shell:openExternal': { args: [url: string]; ret: void };
  'shell:copyText': { args: [text: string]; ret: void };
  'shell:resumeInTerminal': { args: [agentId: AgentId]; ret: ResumeResult };
  'shell:showMain': { args: [focusAgentId?: AgentId, opts?: ShowMainOptions]; ret: void };
  'shell:setWidgetEnabled': { args: [enabled: boolean]; ret: boolean };
  'update:status': { args: []; ret: UpdateStatus };
  /** check now (works even when settings.autoUpdate is off); resolves with the status after the check */
  'update:check': { args: []; ret: UpdateStatus };
  /** quit and install a downloaded update (state 'ready') */
  'update:install': { args: []; ret: void };
  /** (v0.3.0) displays the board can be put on (docs/BOARD.md) */
  'board:displays': { args: []; ret: BoardDisplayOption[] };
  /**
   * (v0.3.0) turn board mode on (optionally on that display) or off; resolves with the status after.
   * `opts.auto` (optional): "automatic" picked in Settings, the best second display, not the saved one
   */
  'board:set': { args: [on: boolean, displayId?: number, opts?: { auto?: boolean }]; ret: BoardStatus };
  'board:status': { args: []; ret: BoardStatus };
  /** (v0.3.0) read-only self-check: what the office can see on this computer (counts only) */
  'diagnostics:selfCheck': { args: []; ret: import('./selfCheck').SelfCheck };
}

/** renderer -> main, fire-and-forget */
export interface IpcSend {
  /** widget: toggle click-through (true = mouse is over opaque content) */
  'shell:widgetInteractive': [interactive: boolean];
  /** widget: show native context menu at cursor; (WP8) agentId = agent under the cursor */
  'shell:widgetMenu': [agentId?: AgentId];
  /** widget: user dragged the widget by delta (px) */
  'shell:widgetDrag': [dx: number, dy: number];
  /** (WP8) widget: user released a drag (main snaps to edges and stores the placement) */
  'shell:widgetDragEnd': [];
  /**
   * (WP8) widget: the CSS size its content needs (roster / pill grow with content, the quick
   * card and the away card need room). Main resizes the window keeping the anchored corner fixed,
   * clamped to the work area. Debounced by the renderer; main ignores no-op sizes.
   */
  'shell:widgetResize': [width: number, height: number];
}

/** main -> renderer push */
export interface IpcEvents {
  'agents:update': AgentsUpdate;
  'feed:item': FeedItem;
  'settings:changed': Settings;
  'env:changed': ClaudeEnvInfo;
  /** tray / notification / widget asked the main window to focus an agent */
  'ui:focusAgent': AgentId;
  /** tray asked to open the dispatch dialog */
  'ui:openDispatch': null;
  /** (WP9) the widget asked the main window to open a settings tab (ShowMainOptions.settingsTab) */
  'ui:openSettings': ShowMainSettingsTab;
  'update:status': UpdateStatus;
  /** (WP8) the user came back after >= 5 min of system idle (sent to the widget) */
  'ui:returned': { awayMs: number; since: number };
  /** (WP8) widget: where it is anchored now (the renderer lays content out from that corner) */
  'widget:anchor': import('./types').WidgetAnchor;
  /** (WP12) the staff directory changed (throttled, <= 2 Hz) */
  'staff:update': StaffDirectory;
  /** (v0.3.0) board mode changed (shown / waiting for its display / off) */
  'board:status': BoardStatus;
}

/** (WP9) settings tabs another window may open in the main window */
export type ShowMainSettingsTab = 'hooks' | 'about';
export const SHOW_MAIN_SETTINGS_TABS: readonly ShowMainSettingsTab[] = ['hooks', 'about'];

export interface ShowMainOptions {
  settingsTab?: ShowMainSettingsTab;
}

export type InvokeChannel = keyof IpcInvoke;
export type SendChannel = keyof IpcSend;
export type EventChannel = keyof IpcEvents;

export const INVOKE_CHANNELS: InvokeChannel[] = [
  'office:getInitialState',
  'agents:timeline',
  'agents:rename',
  'agents:acknowledge',
  'staff:get',
  'staff:edit',
  'departments:edit',
  'staff:preview',
  'delivery:open',
  'settings:get',
  'settings:update',
  'env:get',
  'dispatch:roles',
  'dispatch:start',
  'dispatch:send',
  'dispatch:interrupt',
  'dispatch:stop',
  'dispatch:approve',
  'hooks:preview',
  'hooks:install',
  'hooks:uninstall',
  'shell:pickDirectory',
  'shell:openPath',
  'shell:openExternal',
  'shell:copyText',
  'shell:resumeInTerminal',
  'shell:showMain',
  'shell:setWidgetEnabled',
  'update:status',
  'update:check',
  'update:install',
  'board:displays',
  'board:set',
  'board:status',
  'diagnostics:selfCheck'
];
export const SEND_CHANNELS: SendChannel[] = [
  'shell:widgetInteractive',
  'shell:widgetMenu',
  'shell:widgetDrag',
  'shell:widgetDragEnd',
  'shell:widgetResize'
];
export const EVENT_CHANNELS: EventChannel[] = [
  'agents:update',
  'feed:item',
  'settings:changed',
  'env:changed',
  'ui:focusAgent',
  'ui:openDispatch',
  'ui:openSettings',
  'update:status',
  'ui:returned',
  'widget:anchor',
  'staff:update',
  'board:status'
];

export type Unsubscribe = () => void;

/** Exposed by the preload as `window.office`. */
export interface OfficeAPI {
  readonly windowKind: WindowKind;
  readonly platform: string;

  getInitialState(): Promise<InitialState>;
  getTimeline(agentId: AgentId): Promise<TimelineEntry[]>;
  renameAgent(agentId: AgentId, name: string | null): Promise<void>;
  /** (WP8; v0.2.0 `at`, see 'agents:acknowledge') */
  acknowledge(agentId: AgentId | 'all', at?: number): Promise<void>;
  /** (WP12) */
  getStaff(): Promise<StaffDirectory>;
  /** (WP12) */
  editStaff(staffId: string, patch: StaffPatch): Promise<StaffInfo>;
  /** (WP12) */
  editDepartment(departmentId: string, patch: DepartmentPatch): Promise<StaffDirectory>;
  /** (WP12) */
  previewStaff(cwd: string): Promise<StaffPreview>;
  /** (WP10) rejects with a `DeliveryOpenError` code in the message */
  openDelivery(ref: DeliveryRef, path: string, action: 'open' | 'reveal'): Promise<void>;

  getSettings(): Promise<Settings>;
  updateSettings(patch: DeepPartial<Settings>): Promise<Settings>;
  getEnv(refresh?: boolean): Promise<ClaudeEnvInfo>;

  listRoles(): Promise<RolePreset[]>;
  dispatch(spec: DispatchSpec): Promise<{ agentId: AgentId }>;
  sendMessage(agentId: AgentId, text: string): Promise<void>;
  interrupt(agentId: AgentId): Promise<void>;
  stopAgent(agentId: AgentId): Promise<void>;
  respondApproval(agentId: AgentId, requestId: string, decision: ApprovalDecision): Promise<void>;

  hooksPreview(): Promise<HooksPreview>;
  hooksInstall(): Promise<HooksStatus>;
  hooksUninstall(): Promise<HooksStatus>;

  pickDirectory(defaultPath?: string): Promise<string | null>;
  openPath(path: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  copyText(text: string): Promise<void>;
  resumeInTerminal(agentId: AgentId): Promise<ResumeResult>;
  /** (WP9) `opts.settingsTab`: also open that settings tab (e.g. the widget's "precise mode" link) */
  showMainWindow(focusAgentId?: AgentId, opts?: ShowMainOptions): Promise<void>;
  setWidgetEnabled(enabled: boolean): Promise<boolean>;
  setWidgetInteractive(interactive: boolean): void;
  showWidgetMenu(agentId?: AgentId): void;
  dragWidget(dx: number, dy: number): void;
  /** (WP8) */
  endWidgetDrag(): void;
  /** (WP8) */
  resizeWidget(width: number, height: number): void;

  getUpdateStatus(): Promise<UpdateStatus>;
  checkForUpdates(): Promise<UpdateStatus>;
  installUpdate(): Promise<void>;
  /** (v0.3.0) 'diagnostics:selfCheck'; optional: absent in the renderer mock */
  selfCheck?(): Promise<import('./selfCheck').SelfCheck>;

  onAgents(cb: (u: AgentsUpdate) => void): Unsubscribe;
  onFeed(cb: (f: FeedItem) => void): Unsubscribe;
  onSettings(cb: (s: Settings) => void): Unsubscribe;
  onEnv(cb: (e: ClaudeEnvInfo) => void): Unsubscribe;
  onFocusAgent(cb: (id: AgentId) => void): Unsubscribe;
  onOpenDispatch(cb: () => void): Unsubscribe;
  /** (WP9) */
  onOpenSettings(cb: (tab: ShowMainSettingsTab) => void): Unsubscribe;
  onUpdateStatus(cb: (s: UpdateStatus) => void): Unsubscribe;
  /** (WP8) */
  onReturned(cb: (r: { awayMs: number; since: number }) => void): Unsubscribe;
  /** (WP8) */
  onWidgetAnchor(cb: (a: import('./types').WidgetAnchor) => void): Unsubscribe;
  /** (WP12) */
  onStaff(cb: (dir: StaffDirectory) => void): Unsubscribe;
  /** (v0.3.0) board mode (docs/BOARD.md); optional: absent from older preloads */
  boardDisplays?(): Promise<BoardDisplayOption[]>;
  setBoard?(on: boolean, displayId?: number, opts?: { auto?: boolean }): Promise<BoardStatus>;
  boardStatus?(): Promise<BoardStatus>;
  onBoardStatus?(cb: (s: BoardStatus) => void): Unsubscribe;
}

declare global {
  interface Window {
    office: OfficeAPI;
  }
}

/**
 * Main-process module contracts. Owned by the architect.
 *
 * Boot order (src/main/index.ts):
 *   const settings = await createSettingsStore(...)          // core/settingsStore.ts (WP1)
 *   const core     = await startCore({ settings })            // core/index.ts        (WP1)
 *   const shell    = await startShell({ settings, core })     // shell/index.ts       (WP3)
 *   const linkage  = await startLinkage({ settings, core, shell }) // linkage/index.ts (WP3)
 *
 * Each module registers its own IPC handlers (see ../shared/ipc.ts for the channel list):
 *   core    : office:getInitialState, agents:*, settings:*
 *   linkage : env:get, hooks:*, diagnostics:selfCheck, office:pastSessions
 *   shell   : shell:*
 * and core's update/feed streams are broadcast to every window by shell.
 */
import type { NormalizedEvent } from '../shared/events';
import type { DeepPartial } from '../shared/ipc';
import type {
  AgentId,
  AgentsUpdate,
  AgentSnapshot,
  ClaudeEnvInfo,
  FeedItem,
  Locale,
  OfficeStats,
  Settings,
  TimelineEntry
} from '../shared/types';

export type Disposer = () => void;

export interface SettingsStore {
  get(): Settings;
  /** deep-merges + sanitizes, persists (debounced, atomic write), notifies listeners */
  update(patch: DeepPartial<Settings>): Settings;
  onChange(cb: (s: Settings, prev: Settings) => void): Disposer;
  /** resolved UI locale ('auto' -> system locale) */
  locale(): Locale;
  /** absolute path of settings.json (userData) */
  readonly filePath: string;
  flush(): Promise<void>;
  /** (v0.3.0) writes pending changes synchronously (system shutdown / log out: no time to wait) */
  flushSync?(): void;
  /**
   * (v0.3.0) settings.json exists but could not be read: defaults in memory for this run, nothing
   * is written, and `hooks.token` stays empty (the real one is unknown; none is generated)
   */
  readonly unreadable?: boolean;
}

export interface EventSink {
  emit(e: NormalizedEvent): void;
  emitMany(es: NormalizedEvent[]): void;
}

export interface RegistryView {
  list(): AgentSnapshot[];
  get(id: AgentId): AgentSnapshot | undefined;
  timeline(id: AgentId): TimelineEntry[];
  stats(): OfficeStats;
  /** full snapshot update for a newly opened window */
  fullUpdate(): AgentsUpdate;
  /** throttled (<=10Hz) incremental updates */
  onUpdate(cb: (u: AgentsUpdate) => void): Disposer;
  /** live (non-historical) feed items */
  onFeed(cb: (f: FeedItem) => void): Disposer;
  /**
   * (v0.3.0) the collaboration record (docs/COLLAB.md), read through `collabView`
   * (src/shared/collab.ts). Optional for older test doubles.
   */
  collab?(): import('../shared/collab').CollabState;
  /**
   * (v0.3.0) whether the person is at the computer ("computer in use"; undefined: cannot tell).
   * Fed by the shell; never used to conclude anything about the sessions. Optional for older test doubles.
   */
  setMePresent?(present: boolean | undefined): void;
}

/** (WP12) the staff directory as other main modules see it */
export interface StaffView {
  directory(): import('../shared/staff').StaffDirectory;
  /** changes, throttled (<= 2 Hz) */
  onChange(cb: (dir: import('../shared/staff').StaffDirectory) => void): Disposer;
}

export interface CoreHandle {
  settings: SettingsStore;
  /** inject events from other sources (hooks). Marks nothing by itself. */
  sink: EventSink;
  registry: RegistryView;
  /** (WP12) optional for older test doubles */
  staff?: StaffView;
  /** config dirs currently being watched (resolved, absolute) */
  configDirs(): string[];
  /** number of session files seen per config dir (for env info) */
  configDirStats(): { path: string; exists: boolean; sessionCount: number }[];
  /**
   * (v0.3.0) Use `dir` as CLAUDE_CONFIG_DIR from now on (the value the user's login shell
   * exports, which an app started from Finder / the Dock does not inherit): the watched dirs
   * are resolved again, without a restart. Resolves once the change is applied. Optional for
   * older test doubles.
   */
  setClaudeConfigDir?(dir: string): Promise<void>;
  /** (v0.3.0) the watched config dirs and where each came from (self-check); optional for test doubles */
  configDirEntries?(): { path: string; exists: boolean; origin: 'env' | 'home' | 'extra' }[];
  /** (v0.3.0) write the staff directory and the acknowledgements now, synchronously (quit / system shutdown); optional for test doubles */
  flushSync?(): void;
  dispose(): Promise<void>;
}

export interface ShellHandle {
  /** send an event to every open window */
  broadcast<C extends keyof import('../shared/ipc').IpcEvents>(
    channel: C,
    payload: import('../shared/ipc').IpcEvents[C]
  ): void;
  showMain(focusAgentId?: AgentId): void;
  setWidgetEnabled(enabled: boolean): boolean;
  /** OS notification; click focuses the agent */
  notify(opts: { title: string; body: string; agentId?: AgentId; silent?: boolean }): void;
  dispose(): Promise<void>;
}

export interface LinkageHandle {
  env(refresh?: boolean): Promise<ClaudeEnvInfo>;
  dispose(): Promise<void>;
}

export interface CoreDeps {
  settings: SettingsStore;
  /** for tests: override home / config dir resolution and clock */
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
}

export interface ShellDeps {
  settings: SettingsStore;
  core: CoreHandle;
}

export interface LinkageDeps {
  settings: SettingsStore;
  core: CoreHandle;
  shell: ShellHandle;
}

/**
 * (v0.3.0) "What the office can see on this computer" — the read-only self-check shown in
 * Settings → About and copied as plain text for whoever helps the user.
 *
 * FACTS WITH COUNTS ONLY. Nothing in here may carry prompt text, file contents, file or project
 * names, paths (config dirs are named by kind: `~/.claude`, `$CLAUDE_CONFIG_DIR`, extra #n),
 * session ids, user or machine names. Entrypoint and hook values are short machine tokens
 * (`cli`, `claude-desktop`, `UserPromptSubmit`, `sdk`), validated where they are counted.
 *
 * Gathered on demand by the main process (`diagnostics:selfCheck`); pure helpers below are
 * shared by main (lights) and the renderer (copy text).
 */

export type SelfCheckLightState = 'green' | 'amber' | 'grey';

/** The four-light summary. grey = no data yet (never a guess); amber = something to look at. */
export interface SelfCheckLights {
  /** 看得见会话: a session (main) was written in the last 24 h */
  sessions: SelfCheckLightState;
  /** 分得清入口: those sessions carry an `entrypoint` */
  entrypoints: SelfCheckLightState;
  /** 收得到实时信号: a hook event arrived in the last 24 h */
  live: SelfCheckLightState;
  /** 收得到"等你"信号: a waiting-class hook event (permission / needs input) was ever received */
  waiting: SelfCheckLightState;
}

export type SelfCheckDirKind = 'home' | 'env' | 'extra';

export interface SelfCheckDir {
  /** home = `~/.claude`, env = `$CLAUDE_CONFIG_DIR`, extra = an added folder (numbered, never named) */
  kind: SelfCheckDirKind;
  /** 1-based position among the dirs of this kind (extra #1, #2…) */
  index: number;
  exists: boolean;
  readable: boolean;
  /** transcript files (sessions + sub-agents) modified in the last 24 h / 7 days */
  files24h: number;
  files7d: number;
}

/** Sessions of one entrance in a time window. `entrypoint: null` = the transcript has none (未标明). */
export interface SelfCheckEntrance {
  entrypoint: string | null;
  main: number;
  subagent: number;
}

export interface SelfCheckSessions {
  last24h: SelfCheckEntrance[];
  last7d: SelfCheckEntrance[];
  /** the scan stopped at its file limit: the counts are a lower bound */
  truncated: boolean;
  /** (v0.3.0) the walk itself was cut short (its file-system operation bound): transcript files,
   *  also of the last 24 h, may not have been found */
  walkCut?: boolean;
  /** (v0.3.0) more files of the last 7 days than heads are read: only the newest were read for
   *  their entrance. The walk was complete, so the last-24-h result still is, unless ... */
  headsCapped?: boolean;
  /** (v0.3.0) ... the cap fell inside the last 24 h (more files from today than heads read) */
  headsCappedIn24h?: boolean;
}

/**
 * Hook traffic counted by the hook server (names and counts only).
 * - `events`: accepted requests by `hook_event_name`
 * - `rejected`: refused requests by reason (bad token, malformed body, …)
 * - `promptSources`: UserPromptSubmit by entrance (`-` = session not known yet) → `source`
 *   (`(none)` when the payload has no `source`)
 * - `waiting`: waiting-class events (permission / needs input) by entrance
 */
export interface SelfCheckHookCounts {
  events: Record<string, number>;
  rejected: Record<string, number>;
  promptSources: Record<string, Record<string, number>>;
  waiting: Record<string, number>;
  lastEventAt?: number;
}

export interface SelfCheckPrecise {
  installed: boolean;
  partial: boolean;
  transport?: 'http' | 'command';
  /** ports the installed hooks point at (from settings.json) */
  hookPorts: number[];
  /** port the hook server listens on (absent while stopped) */
  serverPort?: number;
  serverRunning: boolean;
  sinceStart: SelfCheckHookCounts;
  last7d: SelfCheckHookCounts;
  /** last accepted hook event / last waiting-class event, ever (persisted) */
  lastEventAt?: number;
  lastWaitingAt?: number;
  /** entrances that ever sent a waiting-class event (`-` = not attributable) */
  waitingEntrances: string[];
}

export interface SelfCheckApp {
  version: string;
  /** macOS / Windows / Linux / the raw platform */
  os: string;
  /** major version of the OS ("15" for macOS 15.x); absent when unknown */
  osMajor?: string;
  arch: string;
  electron: string;
  packaged: boolean;
}

/**
 * (v0.3.0) A part of the app that failed at startup; the rest started anyway. `error` is a code or
 * an error type only (`EACCES`, `TypeError`, `corrupt`, `unavailable`), never a message.
 */
export type StartupStep = 'settings' | 'staff' | 'acks' | 'transcripts' | 'hooks' | 'linkage' | 'tray' | 'board' | 'widget';
export const STARTUP_STEPS: readonly StartupStep[] = ['settings', 'staff', 'acks', 'transcripts', 'hooks', 'linkage', 'tray', 'board', 'widget'];

export interface StartupIssue {
  step: StartupStep;
  error: string;
}

export interface SelfCheck {
  generatedAt: number;
  app: SelfCheckApp;
  cli: { found: boolean; version?: string };
  dirs: SelfCheckDir[];
  sessions: SelfCheckSessions;
  precise: SelfCheckPrecise;
  lights: SelfCheckLights;
  /** (v0.3.0) parts that failed at startup (empty / absent: none); optional for older main processes */
  startup?: StartupIssue[];
}

export const DAY_MS = 86_400_000;

function sum(rec: Record<string, number>): number {
  let n = 0;
  for (const v of Object.values(rec)) n += v;
  return n;
}

/**
 * The transcript scan stopped at its bound before it found a session of the last 24 h: "none"
 * is then not known, only "none in the part that was scanned". The session and entrance lights
 * show amber (look at this) with that reason, never grey ("no data yet") as if it were certain.
 * (v0.3.0) Only a bound that can hide files of the last 24 h counts: the walk cut short, or the
 * head cap reached inside the last 24 h. The cap reached by older files alone leaves "none in the
 * last 24 h" certain (the heads are read newest first). A result without these fields (an older
 * shape) falls back to `truncated`.
 */
export function sessionsScanCutShort(sc: Pick<SelfCheck, 'dirs' | 'sessions'>): boolean {
  const usable = sc.dirs.some((d) => d.exists && d.readable);
  const s = sc.sessions;
  const may24hMissing = s.walkCut === undefined ? s.truncated : s.walkCut || s.headsCappedIn24h === true;
  return usable && may24hMissing && s.last24h.every((e) => e.main === 0);
}

/** The four lights from the facts (pure). */
export function selfCheckLights(sc: Omit<SelfCheck, 'lights'>, now: number = sc.generatedAt): SelfCheckLights {
  const usable = sc.dirs.some((d) => d.exists && d.readable);
  const main24 = sc.sessions.last24h.reduce((n, e) => n + e.main, 0);
  const unlabeled24 = sc.sessions.last24h.filter((e) => e.entrypoint === null).reduce((n, e) => n + e.main, 0);
  const cutShort = sessionsScanCutShort(sc);
  const sessions: SelfCheckLightState = main24 > 0 ? 'green' : cutShort ? 'amber' : usable ? 'grey' : 'amber';
  const entrypoints: SelfCheckLightState = main24 === 0 ? (cutShort ? 'amber' : 'grey') : unlabeled24 === 0 ? 'green' : 'amber';
  const p = sc.precise;
  const recent = p.lastEventAt !== undefined && now - p.lastEventAt < DAY_MS;
  const present = p.installed || p.partial;
  const portMismatch = present && p.serverRunning && p.serverPort !== undefined && p.hookPorts.length > 0 && !p.hookPorts.includes(p.serverPort);
  let live: SelfCheckLightState;
  // green only while signals can actually arrive: hooks in settings.json AND the server running
  // (a recent event from before an uninstall says nothing about now)
  if (present && p.serverRunning && recent && !portMismatch) live = 'green';
  else if (present && (!p.serverRunning || portMismatch || p.partial)) live = 'amber';
  // installed, sessions written today, yet not one hook event: the hooks are not reaching us
  else if (present && main24 > 0) live = 'amber';
  else live = 'grey';
  const waiting: SelfCheckLightState = p.lastWaitingAt !== undefined ? 'green' : 'grey';
  return { sessions, entrypoints, live, waiting };
}

/** Total accepted hook events in a count set. */
export function hookEventTotal(c: SelfCheckHookCounts): number {
  return sum(c.events);
}

/** Total rejected hook requests in a count set. */
export function hookRejectedTotal(c: SelfCheckHookCounts): number {
  return sum(c.rejected);
}

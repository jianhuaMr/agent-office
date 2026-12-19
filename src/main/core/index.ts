/**
 * Data core (WP1): settings -> config dirs -> TranscriptSource + DemoSource -> AgentRegistry.
 *
 * IPC owned here: office:getInitialState, agents:timeline, agents:rename, agents:acknowledge,
 * settings:get, settings:update, (WP12) staff:get / staff:edit / departments:edit,
 * (WP10) delivery:open. Other modules inject hook events through `CoreHandle.sink`.
 */
import { app, shell } from 'electron';
import { realpathSync } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { NormalizedEvent } from '@shared/events';
import type { DeepPartial } from '@shared/ipc';
import type { AgentId, Settings } from '@shared/types';
import type { CoreDeps, CoreHandle, EventSink, RegistryView } from '../contracts';
import { combineDisposers, handle } from '../ipc';
import { ACKS_FILE, AckStore } from './acks';
import { resolveConfigDirs, watchesHomeDir, type ConfigDirEntry } from './configDirs';
import { DemoSource } from './demoSource';
import { AgentRegistry } from './model/registry';
import { TranscriptSource } from './transcript/source';
import { openDelivery } from './delivery/open';
import { verifyCandidatesDetailed } from './delivery/verify';
import { STAFF_FILE } from './staff/file';
import { StaffService } from './staff/service';
import { StaffStore } from './staff/store';
import { systemTempDirs } from './staff/departments';
import { clearStartupIssue, recordStartupIssue, softStep } from '../diagnostics/startupIssues';

const TICK_MS = 1000;
/** boot waits at most this long for the initial transcript load before showing windows */
const INITIAL_LOAD_WAIT_MS = 4000;
const MAX_ID = 512;
const MAX_NAME = 64;
/** the office is shown at most this long after the history replay, settled or not */
export const STARTUP_SETTLE_MS = 2_000;
/** E2E mode never launches external programs (delivery:open is validated, then only logged) */
const E2E_NO_EXTERNAL = process.env.AGENT_OFFICE_E2E === '1' && process.env.AGENT_OFFICE_E2E_REAL_SHELL !== '1';

/* ------------------------------------ validation ------------------------------------ */

function requireAgentId(v: unknown): string {
  if (typeof v !== 'string' || v.length === 0) throw new Error('agentId must be a non-empty string');
  if (v.length > MAX_ID) throw new Error(`agentId is too long (max ${MAX_ID} chars)`);
  return v;
}

function requireAckTarget(v: unknown): AgentId | 'all' {
  return v === 'all' ? 'all' : requireAgentId(v);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

export const SETTINGS_KEYS: ReadonlySet<string> = new Set<string>([
  'locale',
  'extraConfigDirs',
  'claudeExecutablePath',
  'activeWindowMinutes',
  'historyHours',
  'doneHoldSeconds',
  'restingAfterMinutes',
  'demoMode',
  'notifications',
  'sound',
  'reducedMotion',
  'widget',
  'hooks',
  'launchAtLogin',
  'nicknames',
  'onboardingDone',
  'board',
  'autoUpdate'
]);

/** Shape checks before `sanitizeSettings` (which validates every value). */
function validateSettingsPatch(patch: unknown): DeepPartial<Settings> {
  if (!isPlainObject(patch)) throw new Error('settings patch must be a plain object');
  let size = 0;
  try {
    size = JSON.stringify(patch).length;
  } catch {
    throw new Error('settings patch must be JSON-serializable');
  }
  if (size > 64 * 1024) throw new Error('settings patch is too large');
  const unknown = Object.keys(patch).filter((k) => !SETTINGS_KEYS.has(k));
  if (unknown.length) throw new Error(`unknown settings key(s): ${unknown.slice(0, 5).join(', ')}`);
  const nick = patch.nicknames;
  if (nick !== undefined) {
    if (!isPlainObject(nick)) throw new Error('nicknames must be an object');
    for (const [k, v] of Object.entries(nick)) {
      if (k.length > MAX_ID) throw new Error('nickname key is too long');
      if (v !== null && typeof v !== 'string') throw new Error('nickname values must be strings or null');
    }
  }
  const board = patch.board;
  if (board !== undefined) {
    if (!isPlainObject(board)) throw new Error('board must be an object');
    if (board.display !== undefined && board.display !== null && !isPlainObject(board.display)) throw new Error('board.display must be an object or null');
  }
  const dirs = patch.extraConfigDirs;
  if (dirs !== undefined) {
    if (!Array.isArray(dirs) || dirs.some((d) => typeof d !== 'string' || d.length > 1024)) {
      throw new Error('extraConfigDirs must be an array of paths');
    }
  }
  return patch as DeepPartial<Settings>;
}

/* --------------------------------------- core --------------------------------------- */

export async function startCore(deps: CoreDeps): Promise<CoreHandle> {
  const { settings } = deps;
  // replaced (never mutated) when the login shell reports another CLAUDE_CONFIG_DIR
  let env = deps.env ?? process.env;
  const now = deps.now ?? (() => Date.now());
  const s0 = settings.get();

  // acknowledged deliveries live next to settings.json (in memory when settings are)
  // (v0.3.0) a store that cannot be opened runs in memory for this run (recorded for the self-check)
  const acks = await softStep(
    'acks',
    () => AckStore.open({ filePath: settings.filePath ? join(dirname(settings.filePath), ACKS_FILE) : '', now }),
    () => AckStore.open({ filePath: '', now })
  );
  // (v0.3.0) acks.json exists but could not be read: in memory for this run, never written over
  if (acks.loadError !== undefined) recordStartupIssue('acks', acks.loadError);

  // (WP12) the staff directory (staff.json next to settings.json; in memory when settings are)
  const home = deps.homeDir ?? safeHome();
  const staffStore = await softStep(
    'staff',
    () => StaffStore.open({ filePath: settings.filePath ? join(dirname(settings.filePath), STAFF_FILE) : '', now }),
    () => StaffStore.open({ filePath: '', now })
  );
  if (staffStore.state === 'unavailable') recordStartupIssue('staff', 'unavailable');
  const staff = new StaffService({
    store: staffStore,
    locale: () => settings.locale(),
    nicknames: () => settings.get().nicknames,
    env: { homeDir: home, tmpDirs: tempDirs(), platform: process.platform },
    now,
    // the self-check stops saying that changes are not saved
    onRecovered: () => clearStartupIssue('staff')
  });

  const registry = new AgentRegistry({
    now,
    locale: settings.locale(),
    thresholds: {
      doneHoldSeconds: s0.doneHoldSeconds,
      restingAfterMinutes: s0.restingAfterMinutes,
      activeWindowMinutes: s0.activeWindowMinutes,
      historyHours: s0.historyHours
    },
    // (WP12) names come from the staff directory; settings.nicknames are only read once, by the
    // migration to staff.json (and kept in settings)
    nicknames: {},
    platform: process.platform,
    acks,
    staff,
    // (WP10) deliverables are verified on disk before a delivery is shown
    // (a refused or unanswered check is "could not be checked": not shown, never called missing)
    verifyDelivery: async (req) => {
      const res = await verifyCandidatesDetailed(req, { homeDir: home });
      if (res.unchecked.length) console.log(`[core] ${res.unchecked.length} deliverable(s) could not be checked (no permission or no answer in time)`);
      return res.items;
    }
  });
  staff.attach(registry);
  const offStaffReconcile = registry.onUpdate(() => staff.reconcile());

  const sink: EventSink = {
    emit: (e: NormalizedEvent) => registry.ingest(e),
    emitMany: (es: NormalizedEvent[]) => registry.ingestMany(es)
  };

  const includeHome = watchesHomeDir(env);
  if (!includeHome) console.log('[core] E2E mode: not watching ~/.claude (only $CLAUDE_CONFIG_DIR and extra dirs)');
  let dirs: ConfigDirEntry[] = resolveConfigDirs({ env, homeDir: deps.homeDir, extra: s0.extraConfigDirs, includeHome });
  const source = new TranscriptSource({
    configDirs: dirs.map((d) => d.path),
    sink,
    historyHours: s0.historyHours,
    activeWindowMinutes: s0.activeWindowMinutes,
    now
  });

  const demo = new DemoSource({
    emit: (es) => registry.ingestMany(es),
    hasRealAgents: () => registry.list().some((a) => a.origin !== 'demo' && a.status !== 'offline'),
    locale: () => settings.locale(),
    now
  });

  const tickTimer = setInterval(() => registry.tick(now()), TICK_MS);
  tickTimer.unref?.();
  // acks older than 48 h are dropped at start (AckStore.open) and then hourly
  const pruneTimer = setInterval(() => acks.prune(now()), 3_600_000);
  pruneTimer.unref?.();

  let disposed = false;
  const initialLoad = source
    .start()
    .catch((err: unknown) => {
      console.warn('[core] initial transcript load failed', err);
      recordStartupIssue('transcripts', err);
    })
    .then(async () => {
      if (disposed) return;
      registry.finishInitialLoad(now());
      // bind the replayed sessions to their people and let the replayed deliveries be verified
      // before the windows show the office — but never longer than STARTUP_SETTLE_MS: a slow
      // disk or network mount only means names / deliveries arrive a little later
      const settled = staff
        .afterInitialLoad()
        .catch((err: unknown) => {
          console.warn('[core] staff directory load failed', err);
          recordStartupIssue('staff', err);
        })
        .then(() => registry.whenSettled());
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = await Promise.race([
        settled.then(() => false),
        new Promise<boolean>((r) => {
          timer = setTimeout(() => r(true), STARTUP_SETTLE_MS);
          timer.unref?.();
        })
      ]);
      if (timer) clearTimeout(timer);
      if (late) console.warn(`[core] staff directory / deliveries not settled after ${STARTUP_SETTLE_MS} ms; showing the office now`);
      if (disposed) return;
      registry.flushUpdates();
      demo.start(settings.get().demoMode);
    });
  await Promise.race([initialLoad, new Promise<void>((r) => setTimeout(r, INITIAL_LOAD_WAIT_MS).unref?.())]);

  /* ----------------------------- react to settings ----------------------------- */

  let dirsChain: Promise<unknown> = Promise.resolve();
  const offSettings = settings.onChange((next, prev) => {
    if (
      next.doneHoldSeconds !== prev.doneHoldSeconds ||
      next.restingAfterMinutes !== prev.restingAfterMinutes ||
      next.activeWindowMinutes !== prev.activeWindowMinutes ||
      next.historyHours !== prev.historyHours
    ) {
      registry.setThresholds({
        doneHoldSeconds: next.doneHoldSeconds,
        restingAfterMinutes: next.restingAfterMinutes,
        activeWindowMinutes: next.activeWindowMinutes,
        historyHours: next.historyHours
      });
      source.setWindows({ historyHours: next.historyHours, activeWindowMinutes: next.activeWindowMinutes });
    }
    if (next.locale !== prev.locale) {
      registry.setLocale(settings.locale());
      staff.setLocale();
    }
    if (next.demoMode !== prev.demoMode) demo.setMode(next.demoMode);
    if (JSON.stringify(next.extraConfigDirs) !== JSON.stringify(prev.extraConfigDirs)) void applyConfigDirs();
  });

  /** resolve the config dirs again (env / settings changed) and watch the new list */
  function applyConfigDirs(): Promise<void> {
    dirs = resolveConfigDirs({ env, homeDir: deps.homeDir, extra: settings.get().extraConfigDirs, includeHome });
    const paths = dirs.map((d) => d.path);
    dirsChain = dirsChain
      .then(() => source.setConfigDirs(paths))
      .then(({ removed }) => {
        if (removed.length) registry.removeWhere((a) => !!a.configDir && removed.includes(a.configDir));
      })
      .catch((err: unknown) => console.warn('[core] config dir change failed', err));
    return dirsChain.then(() => undefined);
  }

  /* ------------------------------------- IPC ------------------------------------- */

  const disposeIpc = combineDisposers([
    handle('office:getInitialState', () => ({
      agents: registry.fullUpdate(),
      settings: settings.get(),
      locale: settings.locale(),
      appVersion: app.getVersion(),
      staff: staff.directory()
    })),
    handle('agents:timeline', (_e, agentId) => registry.timeline(requireAgentId(agentId))),
    handle('agents:rename', (_e, agentId, name) => {
      const id = requireAgentId(agentId);
      if (name !== null && typeof name !== 'string') throw new Error('name must be a string or null');
      const trimmed = typeof name === 'string' ? name.trim() : '';
      if ([...trimmed].length > MAX_NAME) throw new Error(`name is too long (max ${MAX_NAME} chars)`);
      // (WP12) the name belongs to the person the agent is ('' / null = the generated name)
      staff.renameAgent(id, trimmed || null);
    }),
    handle('agents:acknowledge', (_e, agentId, at) => {
      const target = requireAckTarget(agentId);
      if (at !== undefined && (typeof at !== 'number' || !Number.isFinite(at) || at < 0)) throw new Error('at must be a delivery time (epoch ms)');
      registry.acknowledge(target, at);
    }),
    handle('staff:get', () => staff.directory()),
    handle('staff:edit', (_e, staffId, patch) => staff.edit(staffId, patch)),
    handle('departments:edit', (_e, departmentId, patch) => staff.editDepartment(departmentId, patch)),
    handle('delivery:open', (_e, ref, path, action) =>
      openDelivery(ref, path, action, {
        // the current delivery, and the one just acknowledged (its card stays open, §2.5)
        agentDelivery: (id) => registry.deliveryFiles(id),
        staffHistory: (id) => staff.history(id),
        lstat: (p) => lstat(p),
        realpath: (p) => realpath(p),
        open: async (p) => {
          if (E2E_NO_EXTERNAL) return console.log(`[core] E2E mode: would open ${p}`);
          // the file is there (checked just before): a failure is the system's, not "gone"
          const err = await shell.openPath(p);
          if (err) throw new Error(err);
        },
        reveal: (p) => {
          if (E2E_NO_EXTERNAL) return console.log(`[core] E2E mode: would reveal ${p}`);
          shell.showItemInFolder(p);
        },
        caseInsensitive: process.platform === 'win32' || process.platform === 'darwin'
      })
    ),
    handle('settings:get', () => settings.get()),
    handle('settings:update', (_e, patch) => settings.update(validateSettingsPatch(patch)))
  ]);

  const view: RegistryView = {
    list: () => registry.list(),
    get: (id) => registry.get(id),
    timeline: (id) => registry.timeline(id),
    stats: () => registry.stats(),
    fullUpdate: () => registry.fullUpdate(),
    onUpdate: (cb) => registry.onUpdate(cb),
    onFeed: (cb) => registry.onFeed(cb)
  };

  return {
    settings,
    sink,
    registry: view,
    staff: {
      directory: () => staff.directory(),
      onChange: (cb) => staff.onChange(cb)
    },
    configDirs: () => source.configDirs(),
    setClaudeConfigDir: (dir: string) => {
      if (disposed || env.CLAUDE_CONFIG_DIR === dir) return Promise.resolve();
      console.log('[core] CLAUDE_CONFIG_DIR from the login shell: watching it too');
      env = { ...env, CLAUDE_CONFIG_DIR: dir };
      return applyConfigDirs();
    },
    configDirStats: () => {
      const stats = source.stats();
      return dirs.map((d) => {
        const st = stats.find((x) => x.path === d.path);
        return { path: d.path, exists: st ? st.exists || d.exists : d.exists, sessionCount: st?.sessionCount ?? 0 };
      });
    },
    configDirEntries: () => dirs.map((d) => ({ path: d.path, exists: d.exists, origin: d.origin })),
    flushSync() {
      acks.flushSync();
      staff.flushSync();
    },
    async dispose() {
      disposed = true;
      clearInterval(tickTimer);
      clearInterval(pruneTimer);
      offSettings();
      disposeIpc();
      demo.stop();
      await source.stop();
      await dirsChain.catch(() => undefined);
      offStaffReconcile();
      registry.flushUpdates();
      registry.dispose();
      await acks.flush();
      await staff.dispose();
    }
  };
}

function safeHome(): string {
  try {
    return homedir();
  } catch {
    return '';
  }
}

/** temporary folders (sessions there always work in the temporary project group) */
function tempDirs(): string[] {
  return systemTempDirs({ platform: process.platform, tmpdir, realpath: (p) => realpathSync.native(p) });
}

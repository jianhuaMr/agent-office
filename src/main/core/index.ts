/**
 * Data core (WP1): settings -> config dirs -> TranscriptSource + DemoSource -> AgentRegistry.
 *
 * IPC owned here: office:getInitialState, agents:timeline, agents:rename, agents:acknowledge,
 * settings:get, settings:update. Other modules inject hook / SDK events through `CoreHandle.sink`.
 */
import { app } from 'electron';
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

const TICK_MS = 1000;
/** boot waits at most this long for the initial transcript load before showing windows */
const INITIAL_LOAD_WAIT_MS = 4000;
const MAX_ID = 512;
const MAX_NAME = 64;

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

const SETTINGS_KEYS = new Set<string>([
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
  'dispatch',
  'nicknames',
  'onboardingDone'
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
  const env = deps.env ?? process.env;
  const now = deps.now ?? (() => Date.now());
  const s0 = settings.get();

  // acknowledged deliveries live next to settings.json (in memory when settings are)
  const acks = await AckStore.open({ filePath: settings.filePath ? join(dirname(settings.filePath), ACKS_FILE) : '', now });

  const registry = new AgentRegistry({
    now,
    locale: settings.locale(),
    thresholds: {
      doneHoldSeconds: s0.doneHoldSeconds,
      restingAfterMinutes: s0.restingAfterMinutes,
      activeWindowMinutes: s0.activeWindowMinutes,
      historyHours: s0.historyHours
    },
    nicknames: s0.nicknames,
    platform: process.platform,
    acks
  });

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
    .catch((err: unknown) => console.warn('[core] initial transcript load failed', err))
    .then(() => {
      if (disposed) return;
      registry.finishInitialLoad(now());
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
    if (next.locale !== prev.locale) registry.setLocale(settings.locale());
    if (JSON.stringify(next.nicknames) !== JSON.stringify(prev.nicknames)) registry.setNicknames(next.nicknames);
    if (next.demoMode !== prev.demoMode) demo.setMode(next.demoMode);
    if (JSON.stringify(next.extraConfigDirs) !== JSON.stringify(prev.extraConfigDirs)) {
      dirs = resolveConfigDirs({ env, homeDir: deps.homeDir, extra: next.extraConfigDirs, includeHome });
      const paths = dirs.map((d) => d.path);
      dirsChain = dirsChain
        .then(() => source.setConfigDirs(paths))
        .then(({ removed }) => {
          if (removed.length) registry.removeWhere((a) => !!a.configDir && removed.includes(a.configDir));
        })
        .catch((err: unknown) => console.warn('[core] config dir change failed', err));
    }
  });

  /* ------------------------------------- IPC ------------------------------------- */

  const disposeIpc = combineDisposers([
    handle('office:getInitialState', () => ({
      agents: registry.fullUpdate(),
      settings: settings.get(),
      locale: settings.locale(),
      appVersion: app.getVersion()
    })),
    handle('agents:timeline', (_e, agentId) => registry.timeline(requireAgentId(agentId))),
    handle('agents:rename', (_e, agentId, name) => {
      const id = requireAgentId(agentId);
      if (name !== null && typeof name !== 'string') throw new Error('name must be a string or null');
      const trimmed = typeof name === 'string' ? name.trim() : '';
      if (trimmed.length > MAX_NAME) throw new Error(`name is too long (max ${MAX_NAME} chars)`);
      // '' / null removes the nickname (sanitizeSettings deletes empty entries)
      settings.update({ nicknames: { [id]: trimmed } });
    }),
    handle('agents:acknowledge', (_e, agentId) => {
      registry.acknowledge(requireAckTarget(agentId));
    }),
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
    configDirs: () => source.configDirs(),
    configDirStats: () => {
      const stats = source.stats();
      return dirs.map((d) => {
        const st = stats.find((x) => x.path === d.path);
        return { path: d.path, exists: st ? st.exists || d.exists : d.exists, sessionCount: st?.sessionCount ?? 0 };
      });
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
      registry.flushUpdates();
      registry.dispose();
      await acks.flush();
    }
  };
}

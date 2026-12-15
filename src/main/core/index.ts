/**
 * Data core — WP0 STUB. WP1 replaces the internals (transcript source, parser,
 * AgentRegistry, demo source, ...) keeping the `startCore` / `CoreHandle` contract.
 *
 * IPC owned here: office:getInitialState, agents:*, settings:*
 */
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { app } from 'electron';
import type { AgentsUpdate, FeedItem, OfficeStats } from '@shared/types';
import type { CoreDeps, CoreHandle, EventSink, RegistryView } from '../contracts';
import { combineDisposers, handle } from '../ipc';

function emptyStats(): OfficeStats {
  return {
    working: 0,
    waiting: 0,
    idle: 0,
    offline: 0,
    total: 0,
    today: {
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      toolCalls: 0,
      sessions: 0,
      edits: 0,
      commands: 0
    }
  };
}

function requireString(v: unknown, what: string, max = 512): string {
  if (typeof v !== 'string' || v.length === 0 || v.length > max) throw new Error(`invalid ${what}`);
  return v;
}

export async function startCore(deps: CoreDeps): Promise<CoreHandle> {
  const { settings } = deps;
  const env = deps.env ?? process.env;
  const home = deps.homeDir ?? homedir();

  const updateListeners = new Set<(u: AgentsUpdate) => void>();
  const feedListeners = new Set<(f: FeedItem) => void>();

  const registry: RegistryView = {
    list: () => [],
    get: () => undefined,
    timeline: () => [],
    stats: emptyStats,
    fullUpdate: () => ({ seq: 0, full: [], stats: emptyStats() }),
    onUpdate(cb) {
      updateListeners.add(cb);
      return () => {
        updateListeners.delete(cb);
      };
    },
    onFeed(cb) {
      feedListeners.add(cb);
      return () => {
        feedListeners.delete(cb);
      };
    }
  };

  const sink: EventSink = {
    emit: () => {},
    emitMany: () => {}
  };

  function configDirs(): string[] {
    const dirs = [env.CLAUDE_CONFIG_DIR ? resolve(env.CLAUDE_CONFIG_DIR) : join(home, '.claude')];
    for (const d of settings.get().extraConfigDirs) {
      const abs = resolve(d);
      if (!dirs.includes(abs)) dirs.push(abs);
    }
    return dirs;
  }

  const disposeIpc = combineDisposers([
    handle('office:getInitialState', () => ({
      agents: registry.fullUpdate(),
      settings: settings.get(),
      locale: settings.locale(),
      appVersion: app.getVersion()
    })),
    handle('agents:timeline', (_e, agentId) => registry.timeline(requireString(agentId, 'agentId'))),
    handle('agents:rename', (_e, agentId, name) => {
      const id = requireString(agentId, 'agentId');
      if (name !== null && typeof name !== 'string') throw new Error('invalid name');
      settings.update({ nicknames: { [id]: name ?? '' } });
    }),
    handle('settings:get', () => settings.get()),
    handle('settings:update', (_e, patch) => {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('settings patch must be an object');
      return settings.update(patch);
    })
  ]);

  return {
    settings,
    sink,
    registry,
    configDirs,
    configDirStats: () =>
      configDirs().map((path) => ({ path, exists: existsSync(path), sessionCount: 0 })),
    async dispose() {
      disposeIpc();
      updateListeners.clear();
      feedListeners.clear();
    }
  };
}

/**
 * Claude linkage — WP0 STUB. WP3 replaces the internals (CLI detection, SDK dispatch
 * runner, role presets, hook server + installer) keeping the `startLinkage` /
 * `LinkageHandle` contract.
 *
 * IPC owned here: env:get, dispatch:*, hooks:*
 */
import { join } from 'node:path';
import { app } from 'electron';
import type { ClaudeEnvInfo } from '@shared/types';
import type { LinkageDeps, LinkageHandle } from '../contracts';
import { combineDisposers, handle } from '../ipc';
import { probeAgentSdk } from '../sdk';

function notImplemented(what: string): () => never {
  return () => {
    throw new Error(`${what} is not implemented yet`);
  };
}

export async function startLinkage(deps: LinkageDeps): Promise<LinkageHandle> {
  const { core } = deps;

  async function env(_refresh?: boolean): Promise<ClaudeEnvInfo> {
    const sdk = await probeAgentSdk();
    const dirs = core.configDirStats();
    const primary = dirs[0]?.path ?? join(app.getPath('home'), '.claude');
    return {
      cliFound: false,
      sdkAvailable: sdk.available,
      ...(sdk.error ? { sdkError: sdk.error } : {}),
      configDirs: dirs.map((d) => ({ path: d.path, exists: d.exists, sessionCount: d.sessionCount })),
      hooks: {
        installed: false,
        partial: false,
        settingsPath: join(primary, 'settings.json'),
        serverRunning: false
      },
      platform: process.platform,
      appVersion: app.getVersion()
    };
  }

  const dispose = combineDisposers([
    handle('env:get', (_e, refresh) => env(refresh === true)),
    handle('dispatch:roles', () => []),
    handle('dispatch:start', notImplemented('dispatch')),
    handle('dispatch:send', notImplemented('dispatch:send')),
    handle('dispatch:interrupt', notImplemented('dispatch:interrupt')),
    handle('dispatch:stop', notImplemented('dispatch:stop')),
    handle('dispatch:approve', notImplemented('dispatch:approve')),
    handle('hooks:preview', notImplemented('hooks:preview')),
    handle('hooks:install', notImplemented('hooks:install')),
    handle('hooks:uninstall', notImplemented('hooks:uninstall'))
  ]);

  return {
    env,
    async dispose() {
      dispose();
    }
  };
}

/**
 * In-app auto-update via electron-updater + GitHub Releases (publish config in
 * electron-builder.yml). Downloads in the background (NSIS uses blockmap differential
 * downloads); the UI offers "restart & update" once the update is ready, and an update
 * that is not installed by hand is installed when the app quits.
 *
 * Inactive (supported: false, electron-updater never loaded, no network) unless this is a
 * packaged NSIS install or AppImage — see detectUpdateSupport. Never active in E2E mode.
 * settings.autoUpdate controls the startup + 6-hourly checks; manual checks always work.
 */
import { app } from 'electron';
import type { AppUpdater } from 'electron-updater';
import type { UpdateStatus } from '@shared/types';
import type { SettingsStore } from '../contracts';
import {
  canStartCheck,
  detectUpdateSupport,
  reduceUpdateStatus,
  redactSecrets,
  updateErrorMessage,
  UPDATE_CHECK_INTERVAL_MS,
  type UpdaterEvent
} from './updateLogic';

/** delay of the first automatic check, so it never competes with startup */
const STARTUP_CHECK_DELAY_MS = 15_000;

export interface UpdaterDeps {
  settings: SettingsStore;
  onStatus: (status: UpdateStatus) => void;
  /** called right before quitAndInstall (lets windows close instead of hiding to the tray) */
  beforeInstall: () => void;
  log: (line: string) => void;
}

export interface UpdaterHandle {
  status(): UpdateStatus;
  check(): Promise<UpdateStatus>;
  install(): void;
  dispose(): void;
}

async function loadAutoUpdater(): Promise<AppUpdater> {
  // CommonJS package consumed from ESM: the named export may only exist on `default`
  const mod = (await import('electron-updater')) as unknown as { autoUpdater?: AppUpdater; default?: { autoUpdater?: AppUpdater } };
  const updater = mod.autoUpdater ?? mod.default?.autoUpdater;
  if (!updater) throw new Error('electron-updater: autoUpdater not found');
  return updater;
}

export function startUpdater(deps: UpdaterDeps): UpdaterHandle {
  const { settings, log } = deps;
  const support = detectUpdateSupport({ platform: process.platform, isPackaged: app.isPackaged, env: process.env });
  let status: UpdateStatus = { supported: support.supported, state: 'idle', currentVersion: app.getVersion() };
  let disposed = false;
  let updater: AppUpdater | null = null;
  let loading: Promise<AppUpdater> | null = null;
  const timers: ReturnType<typeof setTimeout>[] = [];

  log(`updater: ${support.supported ? 'enabled' : 'disabled'} (${support.reason})`);

  function apply(ev: UpdaterEvent): void {
    if (disposed) return;
    const next = reduceUpdateStatus(status, ev, Date.now());
    if (next === status) return;
    status = next;
    deps.onStatus(status);
  }

  function getUpdater(): Promise<AppUpdater> {
    if (updater) return Promise.resolve(updater);
    loading ??= loadAutoUpdater().then((u) => {
      u.autoDownload = true;
      u.autoInstallOnAppQuit = true;
      u.allowPrerelease = false;
      u.logger = {
        info: (m?: unknown) => log(`updater: ${redactSecrets(String(m))}`),
        warn: (m?: unknown) => log(`updater warn: ${redactSecrets(String(m))}`),
        error: (m?: unknown) => log(`updater error: ${updateErrorMessage(m)}`),
        debug: () => {}
      };
      u.on('checking-for-update', () => apply({ type: 'checking' }));
      u.on('update-available', (info) => apply({ type: 'available', version: info.version }));
      u.on('update-not-available', () => apply({ type: 'notAvailable' }));
      u.on('download-progress', (p) => apply({ type: 'progress', percent: p.percent }));
      u.on('update-downloaded', (info) => apply({ type: 'downloaded', version: info.version }));
      u.on('error', (err) => apply({ type: 'error', message: updateErrorMessage(err) }));
      updater = u;
      return u;
    });
    return loading;
  }

  async function check(): Promise<UpdateStatus> {
    if (disposed || !canStartCheck(status)) return status;
    try {
      const u = await getUpdater();
      const result = await u.checkForUpdates();
      // errors of the background download arrive as 'error' events
      result?.downloadPromise?.catch(() => undefined);
    } catch (err) {
      apply({ type: 'error', message: updateErrorMessage(err) });
    }
    return status;
  }

  function autoCheck(): void {
    if (!disposed && settings.get().autoUpdate) void check();
  }

  const disposeSettings = support.supported
    ? settings.onChange((next, prev) => {
        if (next.autoUpdate && !prev.autoUpdate) autoCheck();
      })
    : () => {};

  if (support.supported) {
    const first = setTimeout(autoCheck, STARTUP_CHECK_DELAY_MS);
    const periodic = setInterval(autoCheck, UPDATE_CHECK_INTERVAL_MS);
    first.unref?.();
    periodic.unref?.();
    timers.push(first, periodic);
  }

  return {
    status: () => status,
    check,
    install() {
      if (disposed || status.state !== 'ready' || !updater) return;
      log(`updater: restarting to install v${status.version ?? '?'}`);
      deps.beforeInstall();
      const u = updater;
      setImmediate(() => u.quitAndInstall(false, true));
    },
    dispose() {
      disposed = true;
      disposeSettings();
      for (const t of timers) clearTimeout(t);
      timers.length = 0;
    }
  };
}

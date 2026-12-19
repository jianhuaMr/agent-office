/**
 * Global shortcut (CmdOrCtrl+Alt+Shift+O toggles the main window; Ctrl+Shift+O is taken by
 * VS Code's Go to Symbol and Chrome's bookmark manager), launch at login (macOS /
 * Windows, packaged builds only) and the macOS dock badge (waiting count).
 */
import { app, globalShortcut } from 'electron';
import type { Disposer } from '../contracts';
import { LOGIN_ITEM_ARG } from './windowPolicy';

export const TOGGLE_SHORTCUT = 'CommandOrControl+Alt+Shift+O';

export function shortcutLabel(platform: NodeJS.Platform = process.platform): string {
  // Apple's modifier order: ⌃⌥⇧⌘
  return platform === 'darwin' ? '⌥⇧⌘O' : 'Ctrl+Alt+Shift+O';
}

export function registerToggleShortcut(toggle: () => void, log: (line: string) => void): Disposer {
  let registered = false;
  try {
    registered = globalShortcut.register(TOGGLE_SHORTCUT, toggle);
  } catch (err) {
    log(`global shortcut failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!registered) log(`global shortcut ${TOGGLE_SHORTCUT} is not available (in use by another app?)`);
  return () => {
    if (registered) globalShortcut.unregister(TOGGLE_SHORTCUT);
    registered = false;
  };
}

/**
 * The executable to register on Windows. The portable build runs from a temporary copy
 * (`process.execPath` is gone after exit); electron-builder passes the exe the user started in
 * PORTABLE_EXECUTABLE_FILE. Undefined → Electron's default (`process.execPath`).
 */
export function loginItemPath(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string | undefined {
  if (platform !== 'win32') return undefined;
  const portable = env.PORTABLE_EXECUTABLE_FILE?.trim();
  return portable || undefined;
}

/**
 * (v0.3.0) Extra arguments of the login item: Windows passes LOGIN_ITEM_ARG so the app knows it
 * was started at login (macOS reports that itself: wasOpenedAtLogin). Undefined elsewhere.
 */
export function loginItemArgs(platform: NodeJS.Platform): string[] | undefined {
  return platform === 'win32' ? [LOGIN_ITEM_ARG] : undefined;
}

/** Applies settings.launchAtLogin (no-op on Linux and in unpackaged dev/E2E builds). */
export function applyLaunchAtLogin(enabled: boolean, log: (line: string) => void): void {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return;
  if (!app.isPackaged) {
    if (enabled) log('launch at login is only applied in packaged builds');
    return;
  }
  try {
    const path = loginItemPath(process.platform, process.env);
    const args = loginItemArgs(process.platform);
    // getLoginItemSettings compares path and args: an entry registered without the argument is re-registered with it
    const target = { ...(path ? { path } : {}), ...(args ? { args } : {}) };
    if (app.getLoginItemSettings(target).openAtLogin === enabled) return;
    app.setLoginItemSettings({ openAtLogin: enabled, ...target });
    const now = app.getLoginItemSettings(target);
    // macOS 13+: 'requires-approval' / 'not-found' explain a login item that does not start
    log(`launch at login ${enabled ? 'on' : 'off'}: ${process.platform === 'darwin' ? `status ${now.status}` : `registered ${now.openAtLogin}`}`);
  } catch (err) {
    log(`launch at login failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

let lastBadge = '';
export function setDockBadge(waiting: number): void {
  if (process.platform !== 'darwin' || !app.dock) return;
  const text = waiting > 0 ? String(waiting) : '';
  if (text === lastBadge) return;
  lastBadge = text;
  app.dock.setBadge(text);
}

/**
 * System shell — WP0 STUB. WP3 replaces the internals (widget window, tray,
 * notifications, shortcuts, launch-at-login, ...) keeping the `startShell` / `ShellHandle`
 * contract.
 *
 * IPC owned here: shell:*  (+ broadcasting core's update/feed streams to every window)
 */
import { existsSync } from 'node:fs';
import { BrowserWindow, Notification, clipboard, dialog, session, shell as electronShell } from 'electron';
import type { IpcEvents } from '@shared/ipc';
import type { AgentId } from '@shared/types';
import type { ShellDeps, ShellHandle } from '../contracts';
import { combineDisposers, handle, onSend, sendTo } from '../ipc';
import { loadRendererPage, preloadPath, resourcePath } from '../paths';

const BG = '#1b1820';

function isHttpUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Shared hardening for every app window: no navigation away, external links -> browser. */
function hardenWindow(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isHttpUrl(url)) void electronShell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (url !== win.webContents.getURL()) {
      event.preventDefault();
      if (isHttpUrl(url)) void electronShell.openExternal(url);
    }
  });
}

export async function startShell(deps: ShellDeps): Promise<ShellHandle> {
  const { settings, core } = deps;
  const windows = new Set<BrowserWindow>();
  let mainWindow: BrowserWindow | null = null;
  let disposed = false;

  // Spellcheck makes Chromium download Hunspell dictionaries from Google's CDN: no surprise traffic.
  session.defaultSession.setSpellCheckerEnabled(false);

  function createMainWindow(): BrowserWindow {
    const icon = resourcePath('icon.png');
    const win = new BrowserWindow({
      width: 1440,
      height: 900,
      minWidth: 960,
      minHeight: 600,
      show: false,
      title: 'Agent Office',
      backgroundColor: BG,
      autoHideMenuBar: true,
      ...(process.platform === 'linux' && existsSync(icon) ? { icon } : {}),
      webPreferences: {
        preload: preloadPath(),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        additionalArguments: ['--office-window=main']
      }
    });
    hardenWindow(win);
    windows.add(win);
    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) win.show();
    });
    win.on('closed', () => {
      windows.delete(win);
      if (mainWindow === win) mainWindow = null;
    });
    void loadRendererPage(win, 'index').catch((err: unknown) => {
      console.error('[shell] failed to load main window', err);
    });
    return win;
  }

  function broadcast<C extends keyof IpcEvents>(channel: C, payload: IpcEvents[C]): void {
    for (const win of windows) {
      if (!win.isDestroyed()) sendTo(win.webContents, channel, payload);
    }
  }

  function showMain(focusAgentId?: AgentId): void {
    if (disposed) return;
    if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createMainWindow();
    const win = mainWindow;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    if (focusAgentId) sendTo(win.webContents, 'ui:focusAgent', focusAgentId);
  }

  function openDispatch(): void {
    showMain();
    if (mainWindow) sendTo(mainWindow.webContents, 'ui:openDispatch', null);
  }

  function setWidgetEnabled(_enabled: boolean): boolean {
    // WP3: create/destroy the transparent widget window (renderer page 'widget').
    return false;
  }

  function notify(opts: { title: string; body: string; agentId?: AgentId; silent?: boolean }): void {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title: opts.title, body: opts.body, silent: opts.silent ?? false });
    n.on('click', () => showMain(opts.agentId));
    n.show();
  }

  const dispose = combineDisposers([
    core.registry.onUpdate((u) => broadcast('agents:update', u)),
    core.registry.onFeed((f) => broadcast('feed:item', f)),
    settings.onChange((s) => broadcast('settings:changed', s)),

    handle('shell:pickDirectory', async (event, defaultPath) => {
      const parent = BrowserWindow.fromWebContents(event.sender);
      const options: Electron.OpenDialogOptions = {
        properties: ['openDirectory', 'createDirectory'],
        ...(typeof defaultPath === 'string' && defaultPath ? { defaultPath } : {})
      };
      const res = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
      return res.canceled ? null : (res.filePaths[0] ?? null);
    }),
    handle('shell:openPath', async (_e, path) => {
      if (typeof path !== 'string' || !path) throw new Error('invalid path');
      const err = await electronShell.openPath(path);
      if (err) throw new Error(err);
    }),
    handle('shell:openExternal', async (_e, url) => {
      if (typeof url !== 'string' || !isHttpUrl(url)) throw new Error('only http(s) URLs can be opened');
      await electronShell.openExternal(url);
    }),
    handle('shell:copyText', (_e, text) => {
      if (typeof text !== 'string') throw new Error('invalid text');
      clipboard.writeText(text);
    }),
    handle('shell:resumeInTerminal', (_e, agentId) => {
      const agent = typeof agentId === 'string' ? core.registry.get(agentId) : undefined;
      const command = agent ? `claude --resume ${agent.sessionId}` : '';
      return { ok: false, command, error: 'not implemented yet' };
    }),
    handle('shell:showMain', (_e, focusAgentId) => {
      showMain(typeof focusAgentId === 'string' ? focusAgentId : undefined);
    }),
    handle('shell:setWidgetEnabled', (_e, enabled) => setWidgetEnabled(enabled === true)),
    onSend('shell:widgetInteractive', () => {}),
    onSend('shell:widgetMenu', () => {}),
    onSend('shell:widgetDrag', () => {})
  ]);

  mainWindow = createMainWindow();

  return {
    broadcast,
    showMain,
    openDispatch,
    setWidgetEnabled,
    notify,
    async dispose() {
      if (disposed) return;
      disposed = true;
      dispose();
      for (const win of [...windows]) {
        if (!win.isDestroyed()) win.destroy();
      }
      windows.clear();
      mainWindow = null;
    }
  };
}

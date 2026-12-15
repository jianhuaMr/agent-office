/**
 * Main window + transparent desktop widget window.
 *
 * Main window: bounds/maximized persisted in `<userData>/window-state.json`, restored only
 * when still visible on a display; shown on `ready-to-show`; on Windows/Linux closing it
 * hides to the tray (a one-time notification explains this); on macOS it closes normally
 * (the app stays in the dock and `activate` re-opens it).
 *
 * Widget: frameless, transparent, always-on-top ('floating'), not in the taskbar, not
 * resizable, no shadow, shown inactive; size = native size × settings.widget.scale; default
 * position bottom-right of the primary work area; bounds persisted (debounced) to
 * settings.widget.bounds and kept on-screen when displays change; click-through via
 * setIgnoreMouseEvents(true, { forward: true }) toggled by the renderer.
 */
import { BrowserWindow, Menu, screen, shell as electronShell, type MenuItemConstructorOptions, type WebContents } from 'electron';
import { existsSync } from 'node:fs';
import type { IpcEvents } from '@shared/ipc';
import type { Settings } from '@shared/types';
import type { SettingsStore } from '../contracts';
import { sendTo } from '../ipc';
import { loadRendererPage, preloadPath, resourcePath } from '../paths';
import {
  clampRectToArea,
  debounce,
  isVisibleOnSomeArea,
  nearestArea,
  readWindowState,
  resolveWidgetBounds,
  widgetSize,
  writeWindowState,
  type Rect,
  type WindowState
} from './windowState';

const BG = '#1b1820';
/** E2E runs load the pages with `?e2e=1`: the renderer then exposes its engines for tests (ui/lib/e2e.ts). */
const E2E = process.env.AGENT_OFFICE_E2E === '1';
const E2E_QUERY = E2E ? { e2e: '1' } : undefined;

function isHttpUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Shared hardening for every app window: no navigation away, external links -> browser. */
export function hardenWindow(win: BrowserWindow): void {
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

export interface WindowManagerDeps {
  settings: SettingsStore;
  stateFile: string;
  /** can the main window hide to the tray (win/linux) instead of closing? */
  canHideToTray: () => boolean;
  /** first time the main window was hidden to the tray */
  onFirstHideToTray: () => void;
  /** native context menu of the widget */
  widgetMenu: () => MenuItemConstructorOptions[];
  log?: (line: string) => void;
}

export class WindowManager {
  private main: BrowserWindow | null = null;
  private widget: BrowserWindow | null = null;
  private quitting = false;
  private disposed = false;
  private state: WindowState;
  private readonly log: (line: string) => void;
  private readonly saveState = debounce(() => writeWindowState(this.deps.stateFile, this.state), 500);
  private readonly persistWidgetBounds = debounce((bounds: Rect) => {
    if (!this.disposed) this.deps.settings.update({ widget: { bounds } });
  }, 500);
  private readonly onDisplaysChanged = (): void => this.keepOnScreen();

  constructor(private readonly deps: WindowManagerDeps) {
    this.state = readWindowState(deps.stateFile);
    this.log = deps.log ?? ((line) => console.log(`[shell] ${line}`));
    screen.on('display-added', this.onDisplaysChanged);
    screen.on('display-removed', this.onDisplaysChanged);
    screen.on('display-metrics-changed', this.onDisplaysChanged);
  }

  /* ---------------------------------- main ---------------------------------- */

  get mainWindow(): BrowserWindow | null {
    return this.main && !this.main.isDestroyed() ? this.main : null;
  }

  get widgetWindow(): BrowserWindow | null {
    return this.widget && !this.widget.isDestroyed() ? this.widget : null;
  }

  allWindows(): BrowserWindow[] {
    return [this.mainWindow, this.widgetWindow].filter((w): w is BrowserWindow => w !== null);
  }

  markQuitting(): void {
    this.quitting = true;
  }

  createMain(): BrowserWindow {
    const existing = this.mainWindow;
    if (existing) return existing;
    const areas = screen.getAllDisplays().map((d) => d.workArea);
    const primary = screen.getPrimaryDisplay().workArea;
    const saved = this.state.bounds;
    const restore = saved && isVisibleOnSomeArea(saved, areas) ? saved : undefined;
    const width = restore?.width ?? Math.min(1440, Math.max(960, primary.width - 80));
    const height = restore?.height ?? Math.min(900, Math.max(600, primary.height - 80));
    const icon = resourcePath('icon.png');
    const win = new BrowserWindow({
      width,
      height,
      ...(restore ? { x: restore.x, y: restore.y } : {}),
      minWidth: 960,
      minHeight: 600,
      show: false,
      title: 'Agent Office',
      backgroundColor: BG,
      autoHideMenuBar: true,
      ...(process.platform !== 'darwin' && existsSync(icon) ? { icon } : {}),
      webPreferences: {
        preload: preloadPath(),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        additionalArguments: ['--office-window=main']
      }
    });
    this.main = win;
    hardenWindow(win);
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      if (this.state.maximized) win.maximize();
      win.show();
    });
    const remember = (): void => {
      if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
      this.state.maximized = win.isMaximized();
      if (!win.isMaximized()) this.state.bounds = win.getNormalBounds();
      this.saveState();
    };
    win.on('resize', remember);
    win.on('move', remember);
    win.on('maximize', remember);
    win.on('unmaximize', remember);
    win.on('close', (event) => {
      remember();
      this.saveState.flush();
      if (this.quitting || this.disposed || process.platform === 'darwin' || !this.deps.canHideToTray()) return;
      event.preventDefault();
      win.hide();
      if (!this.state.closeHintShown) {
        this.state.closeHintShown = true;
        this.saveState.flush();
        this.deps.onFirstHideToTray();
      }
    });
    win.on('closed', () => {
      if (this.main === win) this.main = null;
    });
    void loadRendererPage(win, 'index', E2E_QUERY).catch((err: unknown) => {
      console.error('[shell] failed to load main window', err);
    });
    return win;
  }

  showMain(): BrowserWindow | null {
    if (this.disposed) return null;
    const win = this.createMain();
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    win.focus();
    return win;
  }

  toggleMain(): void {
    const win = this.mainWindow;
    if (win && win.isVisible() && win.isFocused()) win.hide();
    else this.showMain();
  }

  isMainFocused(): boolean {
    const win = this.mainWindow;
    return !!win && win.isVisible() && win.isFocused();
  }

  /** Sends to the main window, waiting for a freshly created one to finish loading. */
  sendToMain<C extends keyof IpcEvents>(channel: C, payload: IpcEvents[C]): void {
    const win = this.mainWindow;
    if (!win) return;
    const wc: WebContents = win.webContents;
    if (wc.isLoading() || wc.getURL() === '') {
      // give the renderer a moment to subscribe after load
      wc.once('did-finish-load', () => setTimeout(() => sendTo(wc, channel, payload), 400));
    } else {
      sendTo(wc, channel, payload);
    }
  }

  /* --------------------------------- widget --------------------------------- */

  isWidgetOpen(): boolean {
    return this.widgetWindow !== null;
  }

  openWidget(): BrowserWindow {
    const existing = this.widgetWindow;
    if (existing) return existing;
    const s = this.deps.settings.get().widget;
    const bounds = this.currentWidgetBounds(s);
    const win = new BrowserWindow({
      ...bounds,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      focusable: true,
      alwaysOnTop: s.alwaysOnTop,
      title: 'Agent Office Widget',
      ...(process.platform === 'darwin' ? { roundedCorners: false } : {}),
      webPreferences: {
        preload: preloadPath(),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        additionalArguments: ['--office-window=widget']
      }
    });
    this.widget = win;
    hardenWindow(win);
    if (s.alwaysOnTop) win.setAlwaysOnTop(true, 'floating');
    if (process.platform === 'darwin') win.setVisibleOnAllWorkspaces(true);
    if (s.clickThrough) win.setIgnoreMouseEvents(true, { forward: true });
    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) win.showInactive();
    });
    win.on('moved', () => this.rememberWidgetBounds());
    win.on('move', () => this.rememberWidgetBounds());
    win.on('closed', () => {
      if (this.widget === win) this.widget = null;
    });
    void loadRendererPage(win, 'widget', E2E_QUERY).catch((err: unknown) => {
      console.error('[shell] failed to load widget window', err);
    });
    this.log(`widget opened at ${bounds.x},${bounds.y} ${bounds.width}x${bounds.height}`);
    return win;
  }

  closeWidget(): void {
    const win = this.widgetWindow;
    this.widget = null;
    if (win) {
      this.persistWidgetBounds.flush();
      win.destroy();
    }
  }

  /** React to settings.widget changes (enabled is handled by the caller). */
  applyWidgetSettings(next: Settings['widget'], prev: Settings['widget']): void {
    const win = this.widgetWindow;
    if (!win) return;
    if (next.alwaysOnTop !== prev.alwaysOnTop) {
      win.setAlwaysOnTop(next.alwaysOnTop, 'floating');
    }
    if (next.clickThrough !== prev.clickThrough) {
      if (next.clickThrough) win.setIgnoreMouseEvents(true, { forward: true });
      else win.setIgnoreMouseEvents(false);
    }
    if (next.scale !== prev.scale) {
      const b = win.getBounds();
      const size = widgetSize(next.scale);
      // keep the bottom-right corner where it was
      const rect = { x: b.x + b.width - size.width, y: b.y + b.height - size.height, ...size };
      const area = nearestArea(rect, screen.getAllDisplays().map((d) => d.workArea)) ?? screen.getPrimaryDisplay().workArea;
      win.setBounds(clampRectToArea(rect, area));
      this.rememberWidgetBounds();
    }
  }

  /** Renderer reports whether the pointer is over opaque widget content. */
  setWidgetInteractive(sender: WebContents, interactive: boolean): void {
    const win = this.widgetWindow;
    if (!win || win.webContents !== sender) return;
    if (!this.deps.settings.get().widget.clickThrough) return;
    if (interactive) win.setIgnoreMouseEvents(false);
    else win.setIgnoreMouseEvents(true, { forward: true });
    if (E2E) console.log(`[shell] widget interactive: ${interactive}`);
  }

  dragWidget(sender: WebContents, dx: number, dy: number): void {
    const win = this.widgetWindow;
    if (!win || win.webContents !== sender) return;
    const b = win.getBounds();
    const size = widgetSize(this.deps.settings.get().widget.scale);
    const rect = { x: Math.round(b.x + dx), y: Math.round(b.y + dy), ...size };
    const area = nearestArea(rect, screen.getAllDisplays().map((d) => d.workArea)) ?? screen.getPrimaryDisplay().workArea;
    win.setBounds(clampRectToArea(rect, area));
    this.rememberWidgetBounds();
  }

  popupWidgetMenu(sender: WebContents): void {
    const win = this.widgetWindow;
    if (!win || win.webContents !== sender) return;
    if (E2E) console.log('[shell] widget menu');
    Menu.buildFromTemplate(this.deps.widgetMenu()).popup({ window: win });
  }

  /* --------------------------------- misc --------------------------------- */

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.quitting = true;
    screen.off('display-added', this.onDisplaysChanged);
    screen.off('display-removed', this.onDisplaysChanged);
    screen.off('display-metrics-changed', this.onDisplaysChanged);
    this.saveState.flush();
    this.persistWidgetBounds.cancel();
    for (const win of this.allWindows()) win.destroy();
    this.main = null;
    this.widget = null;
  }

  private currentWidgetBounds(s: Settings['widget']): Rect {
    const displays = screen.getAllDisplays();
    return resolveWidgetBounds(
      s.bounds,
      s.scale,
      displays.map((d) => d.workArea),
      screen.getPrimaryDisplay().workArea
    );
  }

  private rememberWidgetBounds(): void {
    const win = this.widgetWindow;
    if (!win) return;
    const b = win.getBounds();
    this.persistWidgetBounds({ x: b.x, y: b.y, width: b.width, height: b.height });
  }

  private keepOnScreen(): void {
    if (this.disposed) return;
    const areas = screen.getAllDisplays().map((d) => d.workArea);
    const primary = screen.getPrimaryDisplay().workArea;
    const widget = this.widgetWindow;
    if (widget) {
      const b = widget.getBounds();
      const area = nearestArea(b, areas) ?? primary;
      const clamped = clampRectToArea(b, area);
      if (clamped.x !== b.x || clamped.y !== b.y) {
        widget.setBounds(clamped);
        this.rememberWidgetBounds();
      }
    }
    const main = this.mainWindow;
    if (main && !main.isMaximized() && !main.isFullScreen() && !isVisibleOnSomeArea(main.getBounds(), areas)) {
      main.setBounds(clampRectToArea(main.getBounds(), primary));
    }
  }
}

/**
 * System shell: main + widget windows, tray, OS notifications, global shortcut, launch at
 * login, dock badge, and broadcasting core's update/feed/settings streams to every window.
 *
 * IPC owned here: shell:*  (invoke) and shell:widgetInteractive / widgetMenu / widgetDrag (send),
 * update:* (in-app updater, ./updater.ts)
 */
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { app, BrowserWindow, Notification, clipboard, dialog, session, shell as electronShell } from 'electron';
import type { IpcEvents, ResumeResult } from '@shared/ipc';
import type { AgentId } from '@shared/types';
import type { ShellDeps, ShellHandle } from '../contracts';
import { combineDisposers, handle, onSend, sendTo } from '../ipc';
import { resourcePath } from '../paths';
import { t } from './i18n';
import { openPathAction } from './openPath';
import { FeedNotifier } from './notifications';
import { applyLaunchAtLogin, registerToggleShortcut, setDockBadge, shortcutLabel } from './shortcuts';
import { buildResumeCommand, isSafeSessionId, launchInTerminal, terminalLaunchCandidates } from './terminal';
import { TrayController } from './tray';
import { startUpdater } from './updater';
import { buildTrayMenuModel, trayTooltip } from './trayMenu';
import { WindowManager } from './windows';

const log = (line: string): void => console.log(`[shell] ${line}`);

/**
 * E2E mode never launches external programs (terminal running `claude --resume`, file
 * manager, browser) and never opens a native folder picker: those calls are validated as
 * usual, logged, and reported as successful. `AGENT_OFFICE_E2E_REAL_SHELL=1` opts back in.
 * `AGENT_OFFICE_E2E_PICK_DIR=<dir>` is what pickDirectory returns in E2E mode (else null).
 */
const E2E_NO_EXTERNAL = process.env.AGENT_OFFICE_E2E === '1' && process.env.AGENT_OFFICE_E2E_REAL_SHELL !== '1';

function isHttpUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function requireString(v: unknown, what: string, max: number): string {
  if (typeof v !== 'string' || v.length === 0 || v.length > max) throw new Error(`INVALID_ARGS: invalid ${what}`);
  return v;
}

function finiteDelta(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 10_000 ? v : null;
}

export async function startShell(deps: ShellDeps): Promise<ShellHandle> {
  const { settings, core } = deps;
  let disposed = false;

  // Spellcheck makes Chromium download Hunspell dictionaries from Google's CDN: no surprise traffic.
  session.defaultSession.setSpellCheckerEnabled(false);

  /* ------------------------------ notifications ------------------------------ */

  const liveNotifications = new Set<Notification>();
  const appIcon = resourcePath('icon.png');

  function notify(opts: { title: string; body: string; agentId?: AgentId; silent?: boolean }): void {
    if (disposed || !Notification.isSupported()) return;
    try {
      const n = new Notification({
        title: opts.title,
        body: opts.body,
        silent: opts.silent ?? false,
        ...(process.platform !== 'darwin' && existsSync(appIcon) ? { icon: appIcon } : {})
      });
      liveNotifications.add(n); // keep a reference so click handlers survive GC
      const drop = (): void => {
        liveNotifications.delete(n);
      };
      n.on('click', () => {
        drop();
        showMain(opts.agentId);
      });
      n.on('close', drop);
      n.on('failed', drop);
      setTimeout(drop, 120_000).unref();
      n.show();
    } catch (err) {
      log(`notification failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /* --------------------------------- windows --------------------------------- */

  let tray: TrayController | null = null;
  const locale = (): ReturnType<typeof settings.locale> => settings.locale();

  const windows = new WindowManager({
    settings,
    stateFile: join(app.getPath('userData'), 'window-state.json'),
    canHideToTray: () => tray?.available ?? false,
    onFirstHideToTray: () =>
      notify({
        title: t(locale(), 'notify.closeHint.title'),
        body: t(locale(), 'notify.closeHint.body', { shortcut: shortcutLabel() }),
        silent: true
      }),
    widgetMenu: () => [
      { label: t(locale(), 'widget.openOffice'), click: () => showMain() },
      { label: t(locale(), 'widget.dispatch'), click: () => openDispatch() },
      { type: 'separator' },
      { label: t(locale(), 'widget.hide'), click: () => setWidgetEnabled(false) },
      { type: 'separator' },
      { label: t(locale(), 'widget.quit'), click: () => app.quit() }
    ],
    log
  });

  const onBeforeQuit = (): void => windows.markQuitting();
  app.on('before-quit', onBeforeQuit);

  function broadcast<C extends keyof IpcEvents>(channel: C, payload: IpcEvents[C]): void {
    if (disposed) return;
    for (const win of windows.allWindows()) sendTo(win.webContents, channel, payload);
  }

  function showMain(focusAgentId?: AgentId): void {
    if (disposed) return;
    const win = windows.showMain();
    if (win && focusAgentId) windows.sendToMain('ui:focusAgent', focusAgentId);
  }

  function openDispatch(): void {
    if (disposed) return;
    if (windows.showMain()) windows.sendToMain('ui:openDispatch', null);
  }

  function syncWidget(): void {
    if (disposed) return;
    const want = settings.get().widget.enabled;
    if (want && !windows.isWidgetOpen()) windows.openWidget();
    else if (!want && windows.isWidgetOpen()) windows.closeWidget();
    tray?.refresh();
  }

  function setWidgetEnabled(enabled: boolean): boolean {
    if (disposed) return false;
    if (settings.get().widget.enabled !== enabled) settings.update({ widget: { enabled } });
    syncWidget();
    return windows.isWidgetOpen();
  }

  /* --------------------------------- updater -------------------------------- */

  const updater = startUpdater({
    settings,
    onStatus: (status) => {
      broadcast('update:status', status);
      tray?.refresh();
    },
    beforeInstall: () => windows.markQuitting(),
    log
  });

  /* ---------------------------------- tray ---------------------------------- */

  tray = new TrayController({
    model: () =>
      buildTrayMenuModel({
        agents: core.registry.list(),
        stats: core.registry.stats(),
        locale: locale(),
        widgetEnabled: windows.isWidgetOpen(),
        updateReadyVersion: updater.status().state === 'ready' ? updater.status().version : undefined
      }),
    tooltip: () => trayTooltip(core.registry.stats(), locale()),
    onAgent: (id) => showMain(id),
    onAction: (action) => {
      switch (action) {
        case 'showMain':
          showMain();
          break;
        case 'dispatch':
          openDispatch();
          break;
        case 'toggleWidget':
          setWidgetEnabled(!windows.isWidgetOpen());
          break;
        case 'installUpdate':
          updater.install();
          break;
        case 'quit':
          app.quit();
          break;
      }
    },
    onClick: () => windows.toggleMain(),
    log
  });

  const notifier = new FeedNotifier({
    settings: () => settings.get(),
    locale,
    isMainFocused: () => windows.isMainFocused(),
    show: (n) => notify(n)
  });

  const disposeShortcut = registerToggleShortcut(() => windows.toggleMain(), log);
  applyLaunchAtLogin(settings.get().launchAtLogin, log);

  /* ------------------------------ subscriptions ------------------------------ */

  const disposeSubs = combineDisposers([
    core.registry.onUpdate((u) => {
      broadcast('agents:update', u);
      tray?.refresh();
      setDockBadge(u.stats.waiting);
    }),
    core.registry.onFeed((f) => {
      broadcast('feed:item', f);
      notifier.handle(f);
      tray?.refresh();
    }),
    settings.onChange((next, prev) => {
      broadcast('settings:changed', next);
      if (next.widget.enabled !== prev.widget.enabled) syncWidget();
      windows.applyWidgetSettings(next.widget, prev.widget);
      if (next.launchAtLogin !== prev.launchAtLogin) applyLaunchAtLogin(next.launchAtLogin, log);
      if (next.locale !== prev.locale) tray?.refresh();
    })
  ]);

  /* ----------------------------------- IPC ----------------------------------- */

  const disposeIpc = combineDisposers([
    handle('shell:pickDirectory', async (event, defaultPath) => {
      const parent = BrowserWindow.fromWebContents(event.sender);
      const start =
        typeof defaultPath === 'string' && defaultPath.length > 0 && defaultPath.length < 4096 && existsSync(defaultPath)
          ? defaultPath
          : undefined;
      const options: Electron.OpenDialogOptions = {
        properties: ['openDirectory', 'createDirectory'],
        ...(start ? { defaultPath: start } : {})
      };
      if (E2E_NO_EXTERNAL) {
        log('E2E mode: folder picker skipped');
        return process.env.AGENT_OFFICE_E2E_PICK_DIR || null;
      }
      const res = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
      return res.canceled ? null : (res.filePaths[0] ?? null);
    }),
    handle('shell:openPath', async (_e, path) => {
      const p = requireString(path, 'path', 4096);
      if (!existsSync(p)) throw new Error(`NOT_FOUND: ${p} does not exist`);
      // directories are opened; files (possibly executables) are only shown in their folder
      const action = openPathAction(p, (x) => statSync(x).isDirectory());
      if (E2E_NO_EXTERNAL) return log(`E2E mode: would ${action} ${p}`);
      if (action === 'reveal') return electronShell.showItemInFolder(p);
      const err = await electronShell.openPath(p);
      if (err) throw new Error(err);
    }),
    handle('shell:openExternal', async (_e, url) => {
      if (typeof url !== 'string' || url.length > 4096 || !isHttpUrl(url)) throw new Error('INVALID_ARGS: only http(s) URLs can be opened');
      if (E2E_NO_EXTERNAL) return log(`E2E mode: would open ${url}`);
      await electronShell.openExternal(url);
    }),
    handle('shell:copyText', (_e, text) => {
      if (typeof text !== 'string' || text.length > 1_000_000) throw new Error('INVALID_ARGS: invalid text');
      clipboard.writeText(text);
    }),
    handle('shell:resumeInTerminal', async (_e, agentId): Promise<ResumeResult> => {
      const id = requireString(agentId, 'agentId', 200);
      const agent = core.registry.get(id);
      if (!agent) return { ok: false, command: '', error: `NOT_FOUND: Unknown agent: ${id}` };
      if (!isSafeSessionId(agent.sessionId)) return { ok: false, command: '', error: 'INVALID_ARGS: unexpected session id' };
      const cwd = agent.project.cwd;
      const command = buildResumeCommand(process.platform, cwd, agent.sessionId);
      if (agent.kind !== 'main') {
        return { ok: false, command, error: 'SUBAGENT: subagents cannot be resumed on their own; this command resumes the parent session.' };
      }
      if (agent.origin === 'demo') return { ok: false, command, error: 'DEMO: demo agents have no real session to resume.' };
      if (!cwd || !existsSync(cwd)) return { ok: false, command, error: `CWD_INVALID: the project folder no longer exists: ${cwd}` };
      if (E2E_NO_EXTERNAL) {
        log(`E2E mode: would open a terminal running: ${command}`);
        return { ok: true, command };
      }
      const res = await launchInTerminal(terminalLaunchCandidates(process.platform, cwd, agent.sessionId, process.env));
      if (res.ok) log(`resumed ${agent.sessionId} in ${res.launcher}`);
      return res.ok ? { ok: true, command } : { ok: false, command, error: `NO_TERMINAL: ${res.error ?? 'no terminal could be opened'}` };
    }),
    handle('shell:showMain', (_e, focusAgentId) => {
      if (focusAgentId !== undefined && focusAgentId !== null && typeof focusAgentId !== 'string') {
        throw new Error('INVALID_ARGS: invalid agent id');
      }
      showMain(typeof focusAgentId === 'string' && focusAgentId ? focusAgentId.slice(0, 200) : undefined);
    }),
    handle('shell:setWidgetEnabled', (_e, enabled) => {
      if (typeof enabled !== 'boolean') throw new Error('INVALID_ARGS: enabled must be a boolean');
      return setWidgetEnabled(enabled);
    }),
    handle('update:status', () => updater.status()),
    handle('update:check', () => updater.check()),
    handle('update:install', () => updater.install()),
    onSend('shell:widgetInteractive', (event, interactive) => {
      if (typeof interactive === 'boolean') windows.setWidgetInteractive(event.sender, interactive);
    }),
    onSend('shell:widgetMenu', (event) => windows.popupWidgetMenu(event.sender)),
    onSend('shell:widgetDrag', (event, dx, dy) => {
      const x = finiteDelta(dx);
      const y = finiteDelta(dy);
      if (x !== null && y !== null && (x !== 0 || y !== 0)) windows.dragWidget(event.sender, x, y);
    })
  ]);

  /* ---------------------------------- start ---------------------------------- */

  windows.createMain();
  if (settings.get().widget.enabled) windows.openWidget();
  tray.refresh();

  return {
    broadcast,
    showMain,
    openDispatch,
    setWidgetEnabled,
    notify,
    async dispose() {
      if (disposed) return;
      disposed = true;
      app.off('before-quit', onBeforeQuit);
      disposeIpc();
      disposeSubs();
      disposeShortcut();
      updater.dispose();
      notifier.dispose();
      tray?.dispose();
      tray = null;
      for (const n of liveNotifications) n.close();
      liveNotifications.clear();
      windows.dispose();
    }
  };
}

/**
 * System shell: main + widget windows, tray, OS notifications, global shortcut, launch at
 * login, dock badge, and broadcasting core's update/feed/settings streams to every window.
 *
 * IPC owned here: shell:*  (invoke) and shell:widgetInteractive / widgetMenu / widgetDrag /
 * widgetDragEnd / widgetResize (send), update:* (in-app updater, ./updater.ts); pushes
 * widget:anchor and ui:returned (away digest) to the widget. (v0.3.0) board:* (board mode on a
 * second display, ./boardController.ts, docs/BOARD.md).
 */
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { app, BrowserWindow, Notification, clipboard, dialog, powerMonitor, session, shell as electronShell } from 'electron';
import { buildRoster, countAttention } from '@shared/attention';
import { awayDigestIds } from '@shared/collab';
import { SHOW_MAIN_SETTINGS_TABS, type IpcEvents, type ResumeResult, type ShowMainSettingsTab } from '@shared/ipc';
import type { AgentId, AgentSnapshot } from '@shared/types';
import type { ShellDeps, ShellHandle } from '../contracts';
import { combineDisposers, errorMessage, handle, invokeLocal, onSend, sendTo } from '../ipc';
import { resourcePath } from '../paths';
import { t } from './i18n';
import { openPathAction } from './openPath';
import { FeedNotifier, notificationFailureLine } from './notifications';
import { meState, onMeState, setMeOverride, type MeState } from './meSource';
import { applyLaunchAtLogin, registerToggleShortcut, setDockBadge, shortcutLabel } from './shortcuts';
import { buildResumeCommand, clearResumeScripts, isSafeSessionId, launchInTerminal, resumeScriptDir, SCRIPT_DISPOSE_GRACE_MS, terminalLaunchCandidates } from './terminal';
import { TrayController } from './tray';
import { startUpdater } from './updater';
import { buildTrayMenuModel, trayTooltip } from './trayMenu';
import { AwayWatcher, type AwayReturn } from './away';
import { installAppMenu } from './appMenu';
import { buildWidgetMenuModel, isFocusActive, outlineWidgetMenu, type WidgetMenuAction, type WidgetMenuItem } from './widgetMenu';
import { WindowManager } from './windows';
import { logDir, logEvent } from '../diagnostics/log';
import { recordStartupIssue, softStepSync } from '../diagnostics/startupIssues';
import { closeWindowAction, startMainHidden } from './windowPolicy';
import { BoardController } from './boardController';
import { rendererHeartbeat } from './rendererGuard';
import type { TrayAction } from './trayMenu';
import { onMeState, startMe, type PowerEvent } from './me';
import type { DndChoice } from './dnd';

const log = (line: string): void => console.log(`[shell] ${line}`);

/**
 * E2E mode never launches external programs (terminal running `claude --resume`, file
 * manager, browser) and never opens a native folder picker: those calls are validated as
 * usual, logged, and reported as successful. `AGENT_OFFICE_E2E_REAL_SHELL=1` opts back in.
 * `AGENT_OFFICE_E2E_PICK_DIR=<dir>` is what pickDirectory returns in E2E mode (else null).
 */
const E2E = process.env.AGENT_OFFICE_E2E === '1';
const E2E_NO_EXTERNAL = E2E && process.env.AGENT_OFFICE_E2E_REAL_SHELL !== '1';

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
  const resumeDir = resumeScriptDir(app.getPath('userData'));
  clearResumeScripts(resumeDir); // "continue in terminal" scripts left by an earlier quit

  // Spellcheck makes Chromium download Hunspell dictionaries from Google's CDN: no surprise traffic.
  session.defaultSession.setSpellCheckerEnabled(false);

  /* ------------------------------ notifications ------------------------------ */

  const liveNotifications = new Set<Notification>();
  const appIcon = resourcePath('icon.png');

  /** (E2E) every notification asked for, in order (tests cannot read the OS notification centre) */
  const e2eNotified: Array<{ title: string; body: string }> = [];
  if (E2E) {
    const g = globalThis as unknown as Record<string, unknown>;
    g.__aoNotified = e2eNotified;
    g.__aoSetMeState = (s: MeState | null) => setMeOverride(s);
  }

  function notify(opts: { title: string; body: string; agentId?: AgentId; silent?: boolean }): void {
    if (disposed) return;
    if (E2E) e2eNotified.push({ title: opts.title, body: opts.body });
    if (!Notification.isSupported()) return;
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
      n.on('failed', (_e, error) => {
        log(notificationFailureLine(error));
        drop();
      });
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
    widgetMenu: (agentId) => widgetMenuTemplate(agentId),
    onWidgetClosedOutsideApp: () => setWidgetEnabled(false),
    log
  });

  /* ------------------------------ widget menu (WP8) ------------------------------ */

  function resolveAgent(id: AgentId | undefined): AgentSnapshot | undefined {
    if (!id) return undefined;
    return core.registry.get(id);
  }

  /** `at`: the delivery time the menu showed (registry clears only up to it) */
  function acknowledge(id: AgentId | 'all', at?: number): void {
    void invokeLocal('agents:acknowledge', id, at).catch((err: unknown) => log(`acknowledge failed: ${errorMessage(err)}`));
  }

  function widgetMenuModel(agentId?: AgentId): WidgetMenuItem[] {
    const w = settings.get().widget;
    const agents = core.registry.list();
    return buildWidgetMenuModel({
      locale: locale(),
      now: Date.now(),
      agent: resolveAgent(agentId),
      form: w.form,
      scale: w.scale,
      alwaysOnTop: w.alwaysOnTop,
      clickThrough: w.clickThrough,
      focusUntil: w.focusUntil,
      deliveries: Object.fromEntries(agents.flatMap((a) => (a.status !== 'offline' && a.delivery ? [[a.id, a.delivery.at]] : [])))
    });
  }

  function runWidgetAction(action: WidgetMenuAction): void {
    if (disposed) return;
    const w = settings.get().widget;
    switch (action.type) {
      case 'agentDetail':
        showMain(action.agentId);
        break;
      case 'agentAck':
        acknowledge(action.agentId, action.at);
        break;
      case 'agentCopyResume': {
        const a = resolveAgent(action.agentId);
        if (a && isSafeSessionId(a.sessionId)) clipboard.writeText(buildResumeCommand(process.platform, a.project.cwd, a.sessionId));
        break;
      }
      case 'agentResume':
        void resumeInTerminal(action.agentId).then((res) => {
          if (!res.ok) log(`resume from the widget menu failed: ${res.error ?? ''}`);
        });
        break;
      case 'form':
        settings.update({ widget: { form: action.form, placed: true } });
        break;
      case 'ackAll':
        // each delivery the menu showed, up to the time it showed (never one that appeared later)
        for (const [id, at] of Object.entries(action.seen)) acknowledge(id, at);
        break;
      case 'openOffice':
        showMain();
        break;
      case 'focus':
        settings.update({ widget: { focusUntil: action.until ?? 0 } });
        break;
      case 'scale':
        settings.update({ widget: { scale: action.scale } });
        break;
      case 'toggleAlwaysOnTop':
        settings.update({ widget: { alwaysOnTop: !w.alwaysOnTop } });
        break;
      case 'toggleClickThrough':
        settings.update({ widget: { clickThrough: !w.clickThrough } });
        break;
      case 'hide':
        setWidgetEnabled(false);
        break;
      case 'quit':
        app.quit();
        break;
    }
  }

  function toTemplate(items: WidgetMenuItem[]): Electron.MenuItemConstructorOptions[] {
    return items.map((it): Electron.MenuItemConstructorOptions => {
      switch (it.kind) {
        case 'header':
          return { label: it.label, enabled: false };
        case 'separator':
          return { type: 'separator' };
        case 'submenu':
          return { label: it.label, submenu: toTemplate(it.items) };
        case 'radio':
          return { label: it.label, type: 'radio', checked: it.checked, click: () => runWidgetAction(it.action) };
        case 'check':
          return { label: it.label, type: 'checkbox', checked: it.checked, click: () => runWidgetAction(it.action) };
        case 'item':
          return { label: it.label, enabled: it.enabled !== false, click: () => runWidgetAction(it.action) };
      }
    });
  }

  function widgetMenuTemplate(agentId?: AgentId): Electron.MenuItemConstructorOptions[] {
    const model = widgetMenuModel(agentId);
    if (E2E) {
      // E2E observability: the outline of the last menu (tests can't read a native popup)
      (globalThis as unknown as Record<string, unknown>).__aoLastWidgetMenu = outlineWidgetMenu(model);
      (globalThis as unknown as Record<string, unknown>).__aoWidgetMenuAction = (a: WidgetMenuAction) => runWidgetAction(a);
    }
    return toTemplate(model);
  }

  async function resumeInTerminal(id: AgentId): Promise<ResumeResult> {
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
    const res = await launchInTerminal(terminalLaunchCandidates(process.platform, cwd, agent.sessionId, process.env, { scriptDir: resumeDir }));
    if (res.ok) log(`resumed ${agent.sessionId} in ${res.launcher}`);
    return res.ok ? { ok: true, command } : { ok: false, command, error: `NO_TERMINAL: ${res.error ?? 'no terminal could be opened'}` };
  }

  /* ------------------------- focus expiry (WP8, widget) ------------------------- */

  let focusTimer: ReturnType<typeof setTimeout> | null = null;
  function scheduleFocusExpiry(): void {
    if (focusTimer) clearTimeout(focusTimer);
    focusTimer = null;
    const until = settings.get().widget.focusUntil;
    if (until === undefined || until === 0) return;
    const now = Date.now();
    if (!isFocusActive(until, now)) {
      settings.update({ widget: { focusUntil: 0 } });
      return;
    }
    // setTimeout holds at most ~24.8 days; focus lasts at most until the end of the day
    focusTimer = setTimeout(() => {
      focusTimer = null;
      if (!disposed) settings.update({ widget: { focusUntil: 0 } });
    }, Math.min(until - now + 50, 2 ** 31 - 1));
    focusTimer.unref?.();
  }

  /* ------------------------------ board (v0.3.0) ------------------------------ */

  const board = new BoardController({
    settings,
    mainWindow: () => windows.mainWindow,
    moveMainOnShow: (rect) => windows.moveMainOnShow(rect),
    onStatus: (status) => {
      broadcast('board:status', status);
      windows.setBoardDisplay(board.shownOn);
      tray?.refresh();
    },
    // (v0.3.0) also while board mode is off: a second display connected / removed enables /
    // disables the tray item, and an open Settings page re-reads its display list
    onDisplays: () => {
      if (disposed) return;
      tray?.refresh();
      broadcast('board:status', board.status());
    },
    log
  });

  const onBeforeQuit = (): void => {
    windows.markQuitting();
    board.markQuitting();
  };
  app.on('before-quit', onBeforeQuit);

  function broadcast<C extends keyof IpcEvents>(channel: C, payload: IpcEvents[C]): void {
    if (disposed) return;
    for (const win of windows.allWindows()) sendTo(win.webContents, channel, payload);
    const boardWin = board.window;
    if (boardWin) sendTo(boardWin.webContents, channel, payload);
  }

  function showMain(focusAgentId?: AgentId, settingsTab?: ShowMainSettingsTab): void {
    if (disposed) return;
    const win = windows.showMain();
    if (win && focusAgentId) windows.sendToMain('ui:focusAgent', focusAgentId);
    if (win && settingsTab) windows.sendToMain('ui:openSettings', settingsTab);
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
    beforeInstall: () => {
      windows.markQuitting();
      // (v0.3.0) an update restart is not the user closing the board
      board.markQuitting();
    },
    log
  });

  /* ------------------------------ me (v0.3.0) ------------------------------ */

  // whether the computer is in use and do-not-disturb (me.ts). E2E: the idle time is a value the
  // tests set (a real one grows while the test display gets no input) and power events are
  // simulated
  let e2eIdleSeconds = 0;
  const e2ePower = new Map<PowerEvent, Set<() => void>>();
  const me = startMe({
    settings,
    idleSeconds: () => (E2E ? e2eIdleSeconds : powerMonitor.getSystemIdleTime()),
    onPower: (event, cb) => {
      if (E2E) {
        const set = e2ePower.get(event) ?? new Set();
        set.add(cb);
        e2ePower.set(event, set);
        return () => set.delete(cb);
      }
      powerMonitor.on(event as 'suspend', cb);
      return () => powerMonitor.off(event as 'suspend', cb);
    },
    log
  });
  let lastPresent = me.state().present;
  const disposeMe = onMeState((state) => {
    broadcast('me:state', state);
    tray?.refresh();
    if (state.present !== lastPresent) {
      lastPresent = state.present;
      // the "我" seat and the away summary only; never a conclusion about the sessions
      core.registry.setMePresent?.(state.present ?? undefined);
    }
  });
  core.registry.setMePresent?.(me.state().present ?? undefined);
  if (E2E) {
    const g = globalThis as unknown as Record<string, unknown>;
    g.__aoSetIdleSeconds = (sec: number) => {
      e2eIdleSeconds = sec;
      me.poll();
    };
    g.__aoMePower = (event: PowerEvent) => {
      for (const cb of [...(e2ePower.get(event) ?? [])]) cb();
    };
    g.__aoMeState = () => me.state();
  }

  /* ---------------------------------- tray ---------------------------------- */

  const trayModel = (): ReturnType<typeof buildTrayMenuModel> =>
    buildTrayMenuModel({
      agents: core.registry.list(),
      stats: core.registry.stats(),
      locale: locale(),
      widgetEnabled: windows.isWidgetOpen(),
      updateReadyVersion: updater.status().state === 'ready' ? updater.status().version : undefined,
      board: { phase: board.status().phase, available: board.canEnter() },
      dnd: me.state().dnd,
      now: Date.now()
    });
  tray = new TrayController({
    model: trayModel,
    tooltip: () => trayTooltip(core.registry.list(), locale()),
    onAgent: (id) => showMain(id),
    onAction: (action) => runTrayAction(action),
    onClick: () => windows.toggleMain(),
    log
  });
  // (v0.3.0) the tray could not be created (TrayController logs why): the global shortcut and the
  // widget still open the office; recorded for the self-check
  if (!tray.available) recordStartupIssue('tray', 'unavailable');

  function runTrayAction(action: TrayAction): void {
    if (disposed) return;
    switch (action) {
      case 'showMain':
        showMain();
        break;
      case 'toggleWidget':
        setWidgetEnabled(!windows.isWidgetOpen());
        break;
      case 'toggleBoard':
        board.toggle();
        break;
      case 'installUpdate':
        updater.install();
        break;
      case 'quit':
        app.quit();
        break;
      case 'dnd:hour':
      case 'dnd:morning':
      case 'dnd:forever':
      case 'dnd:off':
        me.chooseDnd(action.slice(4) as DndChoice);
        break;
    }
  }
  // E2E: tests cannot click a native tray menu; they run its actions through this
  if (E2E) {
    (globalThis as unknown as Record<string, unknown>).__aoTrayAction = (a: TrayAction) => runTrayAction(a);
    // (v0.3.0) and read what it would show
    (globalThis as unknown as Record<string, unknown>).__aoTrayModel = () => trayModel();
  }

  const notifier = new FeedNotifier({
    settings: () => settings.get(),
    locale,
    isMainFocused: () => windows.isMainFocused(),
    show: (n) => notify(n),
    isDemo: (id) => core.registry.get(id)?.origin === 'demo',
    // (v0.3.0) do-not-disturb holds notifications; its end summary uses the away digest's lists
    dnd: () => meState().dnd.active,
    digest: (since) => {
      const d = awayDigestIds(core.registry.list().filter((a) => a.origin !== 'demo'), since);
      return { waiting: d?.waiting.length ?? 0, finished: d?.finished.length ?? 0 };
    }
  });
  notifier.setDnd(meState().dnd.active);

  const disposeShortcut = registerToggleShortcut(() => windows.toggleMain(), log);
  applyLaunchAtLogin(settings.get().launchAtLogin, log);
  // (v0.3.0) macOS menu bar: Cmd+W closes the main window or leaves board mode (never closes the
  // widget), no Reload/DevTools when packaged
  const disposeAppMenu = installAppMenu({
    platform: process.platform,
    isPackaged: app.isPackaged,
    settings,
    closeMain: () => {
      const focused = BrowserWindow.getFocusedWindow();
      const main = windows.mainWindow;
      const kind = !focused ? null : focused === main ? 'main' : focused === board.window ? 'board' : 'other';
      const action = closeWindowAction(kind);
      if (action === 'closeMain') main?.close();
      else if (action === 'leaveBoard') board.set(false);
    }
  });

  /* ------------------------------ subscriptions ------------------------------ */

  const disposeSubs = combineDisposers([
    core.registry.onUpdate((u) => {
      broadcast('agents:update', u);
      tray?.refresh();
      // (WP9) a bare number cannot say "maybe": the badge counts certain needs only (TRUST.md §2.4);
      // nor can it say "demo": demo people are not counted
      const c = countAttention(buildRoster(core.registry.list().filter((a) => a.origin !== 'demo')));
      setDockBadge(c.needsMe - c.maybeWaiting);
    }),
    // (WP12) the staff directory (people, departments, statistics)
    core.staff?.onChange((dir) => broadcast('staff:update', dir)) ?? (() => {}),
    core.registry.onFeed((f) => {
      broadcast('feed:item', f);
      notifier.handle(f);
      tray?.refresh();
    }),
    onMeState((s) => notifier.setDnd(s.dnd.active)),
    settings.onChange((next, prev) => {
      broadcast('settings:changed', next);
      if (next.widget.enabled !== prev.widget.enabled) syncWidget();
      windows.applyWidgetSettings(next.widget, prev.widget);
      if (next.widget.focusUntil !== prev.widget.focusUntil) scheduleFocusExpiry();
      if (next.launchAtLogin !== prev.launchAtLogin) applyLaunchAtLogin(next.launchAtLogin, log);
      if (next.locale !== prev.locale) tray?.refresh();
      if (next.board?.enabled !== prev.board?.enabled) board.followSettings(next.board?.enabled === true);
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
    handle('shell:resumeInTerminal', (_e, agentId) => resumeInTerminal(requireString(agentId, 'agentId', 200))),
    handle('shell:showMain', (_e, focusAgentId, opts) => {
      if (focusAgentId !== undefined && focusAgentId !== null && typeof focusAgentId !== 'string') {
        throw new Error('INVALID_ARGS: invalid agent id');
      }
      // (WP9) optional settings tab to open (the widget's "precise mode" link); unknown tabs are ignored
      const tab = opts && typeof opts === 'object' ? (opts as { settingsTab?: unknown }).settingsTab : undefined;
      const settingsTab = SHOW_MAIN_SETTINGS_TABS.find((x) => x === tab);
      showMain(typeof focusAgentId === 'string' && focusAgentId ? focusAgentId.slice(0, 200) : undefined, settingsTab);
    }),
    handle('shell:setWidgetEnabled', (_e, enabled) => {
      if (typeof enabled !== 'boolean') throw new Error('INVALID_ARGS: enabled must be a boolean');
      return setWidgetEnabled(enabled);
    }),
    // (v0.3.0) Settings → About → self-check: "open the log folder"
    handle('diagnostics:openLogFolder', async () => {
      const dir = logDir();
      if (!dir) throw new Error('NOT_FOUND: there is no log folder');
      mkdirSync(dir, { recursive: true });
      if (E2E_NO_EXTERNAL) return log('E2E mode: would open the log folder');
      const err = await electronShell.openPath(dir);
      if (err) throw new Error(err);
    }),
    handle('me:get', () => me.state()),
    handle('update:status', () => updater.status()),
    handle('update:check', () => updater.check()),
    handle('update:install', () => updater.install()),
    handle('board:displays', () => board.options()),
    handle('board:status', () => board.status()),
    handle('board:set', (_e, on, displayId, opts) => {
      if (typeof on !== 'boolean') throw new Error('INVALID_ARGS: on must be a boolean');
      if (displayId !== undefined && displayId !== null && (typeof displayId !== 'number' || !Number.isInteger(displayId))) {
        throw new Error('INVALID_ARGS: invalid display id');
      }
      const auto = typeof opts === 'object' && opts !== null && (opts as { auto?: unknown }).auto === true;
      return board.set(on, typeof displayId === 'number' ? displayId : undefined, auto ? { auto } : undefined);
    }),
    onSend('shell:widgetInteractive', (event, interactive) => {
      if (typeof interactive === 'boolean') windows.setWidgetInteractive(event.sender, interactive);
    }),
    onSend('shell:widgetMenu', (event, agentId) => {
      const id = typeof agentId === 'string' && agentId.length > 0 && agentId.length <= 200 ? agentId : undefined;
      windows.popupWidgetMenu(event.sender, id);
    }),
    onSend('shell:widgetDrag', (event, dx, dy) => {
      const x = finiteDelta(dx);
      const y = finiteDelta(dy);
      if (x !== null && y !== null && (x !== 0 || y !== 0)) windows.dragWidget(event.sender, x, y);
    }),
    onSend('shell:widgetDragEnd', (event) => windows.endWidgetDrag(event.sender)),
    onSend('shell:widgetResize', (event, width, height) => windows.resizeWidget(event.sender, width, height)),
    // (v0.3.0) the widget's and the board's pages are alive (rendererGuard.ts)
    onSend('shell:heartbeat', (event) => rendererHeartbeat(event.sender)),
    // (v0.3.0) a page caught an error (RootErrorBoundary): its type only, into the local log
    onSend('diagnostics:rendererError', (event, where, name) => {
      const kind = event.sender === windows.mainWindow?.webContents ? 'main' : event.sender === windows.widgetWindow?.webContents ? 'widget' : event.sender === board.window?.webContents ? 'board' : 'other';
      const w = where === 'render' || where === 'window' || where === 'promise' ? where : 'unknown';
      const n = typeof name === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(name) ? name : 'Error';
      logEvent('error', 'renderer.error', `${kind} ${w} ${n}`);
      log(`${kind} window: ${w} error ${n}`);
    })
  ]);

  /* --------------------------- away digest (WP8, §7) --------------------------- */

  function sendReturned(r: AwayReturn): void {
    if (disposed) return;
    if (windows.sendToWidget('ui:returned', r)) log(`user returned after ${Math.round(r.awayMs / 60_000)} min away`);
  }
  const away = new AwayWatcher({ idleSeconds: () => powerMonitor.getSystemIdleTime(), onReturned: sendReturned });
  away.start();
  // (v0.3.0) a sleep (lid closed) that starts before 5 min of idle is an absence too
  const onSuspend = (): void => away.suspend();
  const onResume = (): void => away.resume();
  powerMonitor.on('suspend', onSuspend);
  powerMonitor.on('resume', onResume);
  if (E2E) {
    // E2E: pretend the user just came back after `awayMs` (the real trigger needs a 5 min idle)
    (globalThis as unknown as Record<string, unknown>).__aoSimulateReturn = (awayMs: number) =>
      sendReturned({ awayMs, since: Date.now() - awayMs });
  }
  scheduleFocusExpiry();

  /* ---------------------------------- start ---------------------------------- */

  // (v0.3.0) started at login: quietly, tray / menu bar icon and widget only
  const quietStart = startMainHidden({
    platform: process.platform,
    isPackaged: app.isPackaged,
    wasOpenedAtLogin: process.platform === 'darwin' && app.isPackaged && app.getLoginItemSettings().wasOpenedAtLogin,
    argv: process.argv,
    hasTray: tray.available
  });
  if (quietStart) log('started at login: the main window stays hidden');
  windows.createMain({ show: !quietStart });
  // before the widget: a first widget placement must not pick the board's display, and the main
  // window is moved off it before it is first shown. (v0.3.0) Either failing leaves the office.
  softStepSync('board', () => board.start());
  if (settings.get().widget.enabled) softStepSync('widget', () => windows.openWidget());
  tray.refresh();

  return {
    broadcast,
    showMain,
    setWidgetEnabled,
    notify,
    async dispose() {
      if (disposed) return;
      disposed = true;
      app.off('before-quit', onBeforeQuit);
      disposeIpc();
      disposeSubs();
      disposeShortcut();
      disposeAppMenu();
      away.dispose();
      disposeMe();
      me.dispose();
      powerMonitor.off('suspend', onSuspend);
      powerMonitor.off('resume', onResume);
      if (focusTimer) clearTimeout(focusTimer);
      updater.dispose();
      notifier.dispose();
      tray?.dispose();
      tray = null;
      for (const n of liveNotifications) n.close();
      liveNotifications.clear();
      board.dispose();
      windows.dispose();
      // not a script Terminal may not have run yet (a quit right after "continue in terminal");
      // the startup clear of the next launch removes what is left
      clearResumeScripts(resumeDir, { olderThanMs: SCRIPT_DISPOSE_GRACE_MS });
    }
  };
}

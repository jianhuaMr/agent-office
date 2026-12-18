/**
 * Browser mock of `OfficeAPI` so the whole UI runs in a plain browser (vite dev server,
 * screenshots) without Electron or the preload: a living simulation (./simulation.ts) with
 * ~10 agents, approvals, timelines, a feed, env info, roles, in-memory settings and a
 * realistic hooks preview. See ./params.ts for the URL params.
 *
 * `installOfficeApiMock()` only installs when `window.office` is undefined, so it is a
 * no-op inside Electron.
 */
import type { EventChannel, IpcEvents, OfficeAPI, Unsubscribe, WindowKind } from '@shared/ipc';
import { defaultSettings, sanitizeSettings } from '@shared/settings';
import type { AgentSnapshot, BoardDisplayOption, BoardStatus, ClaudeEnvInfo, Locale, Settings, UpdateStatus } from '@shared/types';
import { readMockParams } from './params';
import { buildEnv, buildHooksPreview, HOME, MOCK_ROLES, PROJECTS } from './scenario';
import { OfficeSimulation } from './simulation';
import { StaffMock } from './staffMock';
import { buildWidgetPreset } from './widgetPresets';

export interface OfficeApiMockOptions {
  windowKind?: WindowKind;
  /** static agents (disables the scenario cast) */
  agents?: AgentSnapshot[];
  settings?: Settings;
  locale?: Locale;
  appVersion?: string;
  /** run the living simulation (default true) */
  living?: boolean;
  /** start empty (demo mode can populate) */
  empty?: boolean;
  /** never tick the simulation clock after setup */
  freeze?: boolean;
  /** pretend the Claude Code CLI is installed (default true) */
  cliFound?: boolean;
  /** (WP12) the staff record cannot be read: `readOnly` directory, every edit refused ('staff:unavailable') */
  staffReadOnly?: boolean;
  /** send `ui:returned` this many minutes after connecting (widget away digest) */
  awayMin?: number;
}

/** OfficeAPI + helpers to push main->renderer events from tests/scenarios. */
export interface OfficeApiMock extends OfficeAPI {
  emit<C extends EventChannel>(channel: C, payload: IpcEvents[C]): void;
  setAgents(agents: AgentSnapshot[]): void;
  readonly simulation: OfficeSimulation;
}

function kindFromLocation(): WindowKind {
  const path = typeof location !== 'undefined' ? location.pathname : '';
  if (path.includes('widget')) return 'widget';
  if (path.includes('board')) return 'board';
  if (path.includes('playground')) return 'playground';
  return 'main';
}

function guessPlatform(): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (/Windows/i.test(ua)) return 'win32';
  if (/Mac OS X|Macintosh/i.test(ua)) return 'darwin';
  return 'linux';
}

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function mockSettings(locale: Locale | undefined): Settings {
  const base = defaultSettings();
  return sanitizeSettings(
    {
      locale: locale ?? 'zh-CN',
      onboardingDone: true,
      extraConfigDirs: [`${HOME}/work/.claude-work`],
      hooks: { token: 'k3VqZ8mN2pRx7TfL0aWc4hYe' },
      dispatch: { recentCwds: [PROJECTS.finance.cwd, PROJECTS.shop.cwd, PROJECTS.docs.cwd, PROJECTS.analytics.cwd], roleId: 'fullstack' }
    },
    base
  );
}

export function createOfficeApiMock(opts: OfficeApiMockOptions = {}): OfficeApiMock {
  const appVersion = opts.appVersion ?? '0.1.0';
  let updateStatus: UpdateStatus = { supported: true, state: 'idle', currentVersion: appVersion };
  const platform = guessPlatform();
  let settings = opts.settings ?? mockSettings(opts.locale);
  let hooksInstalled = false;
  const cliFound = opts.cliFound ?? true;
  const listeners = new Map<EventChannel, Set<(payload: never) => void>>();
  const originalNames = new Map<string, string>();

  // (WP10/WP12) set right after the simulation exists (before anything is emitted)
  let staff: StaffMock | null = null;
  function deliver<C extends EventChannel>(channel: C, payload: IpcEvents[C]): void {
    for (const cb of listeners.get(channel) ?? []) (cb as (p: IpcEvents[C]) => void)(payload);
  }
  /** (WP12) agent updates carry `staffId` / `departmentId`, and may change the staff directory */
  function emit<C extends EventChannel>(channel: C, payload: IpcEvents[C]): void {
    if (channel === 'agents:update' && staff) {
      deliver('agents:update', staff.annotate(payload as IpcEvents['agents:update']));
      staff.changed();
      return;
    }
    deliver(channel, payload);
  }
  function on<C extends EventChannel>(channel: C, cb: (payload: IpcEvents[C]) => void): Unsubscribe {
    let set = listeners.get(channel);
    if (!set) listeners.set(channel, (set = new Set()));
    set.add(cb);
    return () => {
      set.delete(cb);
    };
  }

  const sim = new OfficeSimulation({
    emit,
    living: opts.living ?? true,
    empty: opts.empty,
    agents: opts.agents,
    english: opts.locale === 'en'
  });

  // (WP10/WP12) the live staff directory over the simulation's agents
  staff = new StaffMock({
    agents: () => sim.list(),
    locale: () => resolvedLocale(),
    now: () => Date.now(),
    renameAgent: (agentId, name) => renameAgent(agentId, name),
    emit: (dir) => deliver('staff:update', dir),
    readOnly: () => !!opts.staffReadOnly
  });
  const staffMock = staff;
  const renameAgent = (agentId: string, name: string | null): void => {
    const a = sim.agents.get(agentId);
    if (!a) throw new Error(`NOT_FOUND: no agent ${agentId}`);
    if (!originalNames.has(agentId)) originalNames.set(agentId, a.displayName);
    applySettings(sanitizeSettings({ nicknames: { [agentId]: name ?? '' } }, settings));
    sim.rename(agentId, name, originalNames.get(agentId) ?? a.displayName);
  };

  const env = (): ClaudeEnvInfo =>
    buildEnv({ cliFound, hooksInstalled, platform, appVersion, extraDirs: settings.extraConfigDirs });
  const resolvedLocale = (): Locale =>
    settings.locale === 'auto'
      ? typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('zh')
        ? 'zh-CN'
        : 'en'
      : settings.locale;

  let connected = false;
  const onConnected = (): void => {
    if (connected) return;
    connected = true;
    // history + one fresh event, then start the clock
    setTimeout(() => {
      for (const f of sim.takeBacklog()) emit('feed:item', f);
      if (!opts.freeze) sim.start();
    }, 30);
    const away = opts.awayMin;
    if (away !== undefined && away > 0) {
      setTimeout(() => emit('ui:returned', { awayMs: away * 60_000, since: Date.now() - away * 60_000 }), 1200);
    }
  };

  const applySettings = (next: Settings): Settings => {
    const prev = settings;
    settings = next;
    emit('settings:changed', settings);
    if (prev.locale !== next.locale) staff?.changed();
    if (prev.demoMode !== next.demoMode) {
      if (next.demoMode === 'on' && sim.list().length === 0) {
        sim.populate('demo');
        for (const f of sim.takeBacklog()) emit('feed:item', f);
        if (!opts.freeze) sim.start();
      } else if (next.demoMode === 'off') sim.clearDemo();
    }
    return settings;
  };

  // (v0.3.0) board mode: one synthetic second display; turning it on only flips the status
  const MOCK_DISPLAYS: BoardDisplayOption[] = [
    { id: 1, label: 'Built-in Display', width: 1512, height: 982, scaleFactor: 2, primary: true, internal: true, current: false },
    { id: 2, label: 'Second Display', width: 1180, height: 820, scaleFactor: 2, primary: false, internal: false, current: false }
  ];
  let boardStatus: BoardStatus = { phase: 'off' };
  const setBoard = (on: boolean, displayId?: number, _opts?: { auto?: boolean }): BoardStatus => {
    const d = MOCK_DISPLAYS.find((x) => x.id === (displayId ?? 2));
    boardStatus = on && d ? { phase: 'shown', display: { id: d.id, label: d.label, width: d.width, height: d.height, scaleFactor: d.scaleFactor } } : { phase: 'off' };
    applySettings(sanitizeSettings({ board: { enabled: boardStatus.phase !== 'off', ...(boardStatus.display ? { display: boardStatus.display } : {}) } }, settings));
    emit('board:status', boardStatus);
    return boardStatus;
  };

  return {
    windowKind: opts.windowKind ?? kindFromLocation(),
    platform,
    simulation: sim,
    emit,
    setAgents(next) {
      sim.setAll(next);
    },

    getInitialState: async () => {
      onConnected();
      return { agents: staffMock.annotate(sim.fullUpdate()), settings, locale: resolvedLocale(), appVersion, staff: staffMock.directory() };
    },
    getTimeline: async (agentId) => {
      await delay(60);
      return sim.timeline(agentId);
    },
    renameAgent: async (agentId, name) => renameAgent(agentId, name),
    getSettings: async () => settings,
    updateSettings: async (patch) => applySettings(sanitizeSettings(patch, settings)),
    getEnv: async (refresh) => {
      if (refresh) await delay(700);
      return env();
    },
    listRoles: async () => MOCK_ROLES,
    dispatch: async (spec) => {
      await delay(400);
      const agentId = sim.dispatch(spec, cliFound);
      const recent = [spec.cwd, ...settings.dispatch.recentCwds.filter((c) => c !== spec.cwd)].slice(0, 5);
      applySettings(
        sanitizeSettings(
          { dispatch: { recentCwds: recent, roleId: spec.roleId ?? settings.dispatch.roleId, model: spec.model ?? 'default', permissionMode: spec.permissionMode } },
          settings
        )
      );
      return { agentId };
    },
    sendMessage: async (agentId, text) => {
      await delay(250);
      sim.send(agentId, text);
    },
    interrupt: async (agentId) => {
      await delay(150);
      sim.interrupt(agentId);
    },
    stopAgent: async (agentId) => {
      await delay(150);
      sim.stopAgent(agentId);
    },
    respondApproval: async (agentId, requestId, decision) => {
      await delay(200);
      sim.approve(agentId, requestId, decision);
    },
    hooksPreview: async () => {
      await delay(120);
      const p = buildHooksPreview(settings.hooks.token || 'token', settings.hooks.port);
      return hooksInstalled ? { ...p, before: p.after } : p;
    },
    hooksInstall: async () => {
      await delay(300);
      hooksInstalled = true;
      applySettings(sanitizeSettings({ hooks: { enabled: true } }, settings));
      emit('env:changed', env());
      return env().hooks;
    },
    hooksUninstall: async () => {
      await delay(300);
      hooksInstalled = false;
      applySettings(sanitizeSettings({ hooks: { enabled: false } }, settings));
      emit('env:changed', env());
      return env().hooks;
    },
    pickDirectory: async (defaultPath) => {
      await delay(200);
      return defaultPath && defaultPath !== PROJECTS.shop.cwd ? defaultPath : `${HOME}/code/new-idea`;
    },
    openPath: async (path) => {
      console.info('[mock] openPath', path);
    },
    openExternal: async (url) => {
      if (/^https?:\/\//.test(url)) window.open(url, '_blank', 'noopener');
    },
    copyText: async (text) => {
      await navigator.clipboard?.writeText(text).catch(() => undefined);
    },
    resumeInTerminal: async (agentId) => {
      const a = sim.agents.get(agentId);
      const command = a ? `cd '${a.project.cwd}' && claude --resume ${a.sessionId}` : `claude --resume ${agentId}`;
      return { ok: false, command, error: 'no terminal in the browser mock' };
    },
    showMainWindow: async (focusAgentId, opts) => {
      console.info('[mock] showMainWindow', focusAgentId, opts);
    },
    setWidgetEnabled: async (enabled) => {
      applySettings(sanitizeSettings({ widget: { enabled } }, settings));
      return enabled;
    },
    setWidgetInteractive: () => {},
    showWidgetMenu: () => {
      console.info('[mock] showWidgetMenu');
    },
    dragWidget: () => {},
    endWidgetDrag: () => {},
    resizeWidget: () => {},
    acknowledge: async (agentId, at) => {
      // the person keeps what they delivered in their history (the profile's "recent work")
      staffMock.capture();
      sim.acknowledge(agentId, at);
    },
    // (WP12) the synthetic demo directory, live: edits apply in memory and push `staff:update`
    getStaff: async () => staffMock.directory(),
    editStaff: async (staffId, patch) => {
      await delay(80);
      return staffMock.editStaff(staffId, patch);
    },
    editDepartment: async (departmentId, patch) => {
      await delay(80);
      return staffMock.editDepartment(departmentId, patch);
    },
    previewStaff: async (cwd) => {
      await delay(120);
      return staffMock.preview(cwd);
    },
    // (WP10) checked like the main process; an allowed path is only logged (no files in a browser)
    openDelivery: async (ref, path, action) => {
      await delay(60);
      staffMock.checkOpen(ref, path, action);
      console.info('[mock] openDelivery', action, path);
    },

    // a browser can't self-update: pretend a check finds nothing new
    getUpdateStatus: async () => updateStatus,
    checkForUpdates: async () => {
      updateStatus = { ...updateStatus, state: 'checking' };
      emit('update:status', updateStatus);
      await delay(600);
      updateStatus = { ...updateStatus, state: 'none', checkedAt: Date.now() };
      emit('update:status', updateStatus);
      return updateStatus;
    },
    installUpdate: async () => {
      console.info('[mock] installUpdate');
    },

    onAgents: (cb) => on('agents:update', cb),
    onFeed: (cb) => on('feed:item', cb),
    onSettings: (cb) => on('settings:changed', cb),
    onEnv: (cb) => on('env:changed', cb),
    onFocusAgent: (cb) => on('ui:focusAgent', cb),
    onOpenDispatch: (cb) => on('ui:openDispatch', () => cb()),
    onOpenSettings: (cb) => on('ui:openSettings', cb),
    onUpdateStatus: (cb) => on('update:status', cb),
    onReturned: (cb) => on('ui:returned', cb),
    onWidgetAnchor: (cb) => on('widget:anchor', cb),
    onStaff: (cb) => on('staff:update', cb),

    boardDisplays: async () => MOCK_DISPLAYS.map((d) => ({ ...d, current: boardStatus.display?.id === d.id })),
    setBoard: async (on, displayId, opts) => setBoard(on, displayId, opts),
    boardStatus: async () => boardStatus,
    onBoardStatus: (cb) => on('board:status', cb)
  };
}

/**
 * Sets `window.office` to a mock when it is undefined (plain browser). URL params
 * (see ./params.ts) fill in options the caller didn't set. Returns the active API.
 */
export function installOfficeApiMock(opts: OfficeApiMockOptions = {}): OfficeAPI {
  const w = window as Window & { office?: OfficeAPI };
  if (typeof w.office === 'undefined') {
    const p = readMockParams();
    const preset = p.preset ? buildWidgetPreset(p.preset, Date.now(), p.locale === 'en') : undefined;
    const base = mockSettings(p.locale);
    const focusUntil = p.focus ? Date.now() + 30 * 60_000 : undefined;
    const settings = sanitizeSettings(
      {
        widget: {
          enabled: true,
          placed: true,
          ...(p.form ? { form: p.form } : {}),
          ...(p.scale ? { scale: p.scale } : {}),
          ...(p.rosterMax ? { rosterMax: p.rosterMax } : {}),
          ...(focusUntil ? { focusUntil } : {})
        }
      },
      base
    );
    w.office = createOfficeApiMock({
      locale: p.locale,
      empty: p.empty,
      freeze: p.freeze || !!preset,
      cliFound: p.cliFound,
      staffReadOnly: p.staffReadOnly,
      settings,
      awayMin: p.awayMin,
      ...(preset ? { agents: preset, living: false } : {}),
      ...opts
    });
    console.info('[agent-office] window.office not found — using browser mock');
  }
  return w.office;
}

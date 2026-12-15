/**
 * Browser mock of `OfficeAPI` so the UI can run in a plain browser (vite dev server /
 * screenshots) without Electron or the preload. WP4 extends it (scenarios, demo data).
 *
 * `installOfficeApiMock()` only installs when `window.office` is undefined, so it is a
 * no-op inside Electron.
 */
import type { EventChannel, IpcEvents, OfficeAPI, Unsubscribe, WindowKind } from '@shared/ipc';
import { defaultSettings, sanitizeSettings } from '@shared/settings';
import type { AgentSnapshot, AgentsUpdate, ClaudeEnvInfo, Locale, Settings } from '@shared/types';
import { statsOf } from './fakeAgents';

export interface OfficeApiMockOptions {
  windowKind?: WindowKind;
  agents?: AgentSnapshot[];
  settings?: Settings;
  locale?: Locale;
  appVersion?: string;
}

/** OfficeAPI + helpers to push main->renderer events from tests/scenarios. */
export interface OfficeApiMock extends OfficeAPI {
  emit<C extends EventChannel>(channel: C, payload: IpcEvents[C]): void;
  setAgents(agents: AgentSnapshot[]): void;
}

function kindFromLocation(): WindowKind {
  const path = typeof location !== 'undefined' ? location.pathname : '';
  if (path.includes('widget')) return 'widget';
  if (path.includes('playground')) return 'playground';
  return 'main';
}

function guessPlatform(): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (/Windows/i.test(ua)) return 'win32';
  if (/Mac OS X|Macintosh/i.test(ua)) return 'darwin';
  return 'linux';
}

export function createOfficeApiMock(opts: OfficeApiMockOptions = {}): OfficeApiMock {
  let agents = opts.agents ?? [];
  let settings = opts.settings ?? defaultSettings();
  let seq = 0;
  const listeners = new Map<EventChannel, Set<(payload: never) => void>>();

  function emit<C extends EventChannel>(channel: C, payload: IpcEvents[C]): void {
    for (const cb of listeners.get(channel) ?? []) (cb as (p: IpcEvents[C]) => void)(payload);
  }
  function on<C extends EventChannel>(channel: C, cb: (payload: IpcEvents[C]) => void): Unsubscribe {
    let set = listeners.get(channel);
    if (!set) listeners.set(channel, (set = new Set()));
    set.add(cb);
    return () => {
      set.delete(cb);
    };
  }
  const fullUpdate = (): AgentsUpdate => ({ seq, full: agents, stats: statsOf(agents) });
  const locale = (): Locale =>
    opts.locale ??
    (settings.locale === 'auto'
      ? typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('zh')
        ? 'zh-CN'
        : 'en'
      : settings.locale);
  const env = (): ClaudeEnvInfo => ({
    cliFound: false,
    sdkAvailable: false,
    sdkError: 'browser mock',
    configDirs: [{ path: '~/.claude', exists: false, sessionCount: 0 }],
    hooks: { installed: false, partial: false, settingsPath: '~/.claude/settings.json', serverRunning: false },
    platform: guessPlatform(),
    appVersion: opts.appVersion ?? '0.0.0-mock'
  });
  const noop = async (): Promise<void> => {};

  return {
    windowKind: opts.windowKind ?? kindFromLocation(),
    platform: guessPlatform(),
    emit,
    setAgents(next) {
      agents = next;
      seq += 1;
      emit('agents:update', fullUpdate());
    },

    getInitialState: async () => ({
      agents: fullUpdate(),
      settings,
      locale: locale(),
      appVersion: opts.appVersion ?? '0.0.0-mock'
    }),
    getTimeline: async () => [],
    renameAgent: async (agentId, name) => {
      settings = sanitizeSettings({ nicknames: { [agentId]: name ?? '' } }, settings);
      emit('settings:changed', settings);
    },
    getSettings: async () => settings,
    updateSettings: async (patch) => {
      settings = sanitizeSettings(patch, settings);
      emit('settings:changed', settings);
      return settings;
    },
    getEnv: async () => env(),
    listRoles: async () => [],
    dispatch: async () => ({ agentId: `mock-${Date.now().toString(36)}` }),
    sendMessage: noop,
    interrupt: noop,
    stopAgent: noop,
    respondApproval: noop,
    hooksPreview: async () => ({ settingsPath: env().hooks.settingsPath, before: '{}', after: '{}', creates: true }),
    hooksInstall: async () => env().hooks,
    hooksUninstall: async () => env().hooks,
    pickDirectory: async () => null,
    openPath: noop,
    openExternal: async (url) => {
      window.open(url, '_blank', 'noopener');
    },
    copyText: async (text) => {
      await navigator.clipboard?.writeText(text).catch(() => {});
    },
    resumeInTerminal: async (agentId) => ({ ok: false, command: `claude --resume ${agentId}`, error: 'browser mock' }),
    showMainWindow: noop,
    setWidgetEnabled: async (enabled) => enabled,
    setWidgetInteractive: () => {},
    showWidgetMenu: () => {},
    dragWidget: () => {},

    onAgents: (cb) => on('agents:update', cb),
    onFeed: (cb) => on('feed:item', cb),
    onSettings: (cb) => on('settings:changed', cb),
    onEnv: (cb) => on('env:changed', cb),
    onFocusAgent: (cb) => on('ui:focusAgent', cb),
    onOpenDispatch: (cb) => on('ui:openDispatch', () => cb())
  };
}

/** Sets `window.office` to a mock when it is undefined (plain browser). Returns the active API. */
export function installOfficeApiMock(opts?: OfficeApiMockOptions): OfficeAPI {
  const w = window as Window & { office?: OfficeAPI };
  if (typeof w.office === 'undefined') {
    w.office = createOfficeApiMock(opts);
    console.info('[agent-office] window.office not found — using browser mock');
  }
  return w.office;
}

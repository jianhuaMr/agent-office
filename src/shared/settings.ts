/**
 * Settings defaults + sanitizer. Owned by the architect.
 */
import type { BoardDisplayRef, Settings } from './types';

export const DEFAULT_HOOK_PORT = 47821;

export function defaultSettings(): Settings {
  return {
    locale: 'auto',
    extraConfigDirs: [],
    claudeExecutablePath: undefined,
    activeWindowMinutes: 30,
    historyHours: 24,
    doneHoldSeconds: 20,
    restingAfterMinutes: 5,
    demoMode: 'auto',
    notifications: { waiting: true, finished: true },
    sound: false,
    reducedMotion: false,
    widget: { enabled: false, alwaysOnTop: true, clickThrough: true, scale: 2, form: 'office', placed: false, rosterMax: 8, awayDigest: true },
    hooks: { enabled: false, port: DEFAULT_HOOK_PORT, token: '', transport: 'auto' },
    launchAtLogin: false,
    dispatch: { model: 'default', permissionMode: 'default', recentCwds: [], roleId: 'fullstack' },
    nicknames: {},
    onboardingDone: false,
    autoUpdate: true,
    board: { enabled: false }
  };
}

function num(v: unknown, def: number, min: number, max: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : def;
}
function bool(v: unknown, def: boolean): boolean {
  return typeof v === 'boolean' ? v : def;
}
function strArr(v: unknown, max = 20): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, max) : [];
}

/** (v0.3.0) A stored board display, or undefined when any part of it is not plausible. */
export function sanitizeBoardDisplay(v: unknown): BoardDisplayRef | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const r = v as Record<string, unknown>;
  const finite = (x: unknown, min: number, max: number): x is number => typeof x === 'number' && Number.isFinite(x) && x >= min && x <= max;
  if (!finite(r.id, -(2 ** 53), 2 ** 53) || !Number.isInteger(r.id)) return undefined;
  if (typeof r.label !== 'string' || r.label.length > 200) return undefined;
  if (!finite(r.width, 1, 20000) || !finite(r.height, 1, 20000) || !finite(r.scaleFactor, 0.5, 8)) return undefined;
  return { id: r.id, label: r.label, width: Math.round(r.width), height: Math.round(r.height), scaleFactor: r.scaleFactor };
}

/** Merge an untrusted partial object into `base`, validating every field. Never throws. */
export function sanitizeSettings(input: unknown, base: Settings = defaultSettings()): Settings {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, any>;
  const d = base;
  const locale = i.locale === 'zh-CN' || i.locale === 'en' || i.locale === 'auto' ? i.locale : d.locale;
  const demoMode = i.demoMode === 'off' || i.demoMode === 'on' || i.demoMode === 'auto' ? i.demoMode : d.demoMode;
  const w = (i.widget ?? {}) as Record<string, any>;
  const h = (i.hooks ?? {}) as Record<string, any>;
  const n = (i.notifications ?? {}) as Record<string, any>;
  const dp = (i.dispatch ?? {}) as Record<string, any>;
  const pm = dp.permissionMode;
  const bounds =
    w.bounds && typeof w.bounds === 'object' && ['x', 'y', 'width', 'height'].every((k) => typeof w.bounds[k] === 'number')
      ? { x: w.bounds.x, y: w.bounds.y, width: w.bounds.width, height: w.bounds.height }
      : d.widget.bounds;
  const anchors = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
  const pl = w.placement as Record<string, any> | undefined;
  const placement =
    pl && typeof pl === 'object' && anchors.includes(pl.anchor) && typeof pl.offsetX === 'number' && typeof pl.offsetY === 'number'
      ? {
          displayId: typeof pl.displayId === 'number' && Number.isFinite(pl.displayId) ? pl.displayId : undefined,
          anchor: pl.anchor,
          offsetX: num(pl.offsetX, 0, -100000, 100000),
          offsetY: num(pl.offsetY, 0, -100000, 100000)
        }
      : d.widget.placement;
  const form = w.form === 'office' || w.form === 'roster' || w.form === 'pill' ? w.form : d.widget.form;
  const focusUntil =
    'focusUntil' in w ? (typeof w.focusUntil === 'number' && Number.isFinite(w.focusUntil) ? w.focusUntil : undefined) : d.widget.focusUntil;
  const b = (i.board && typeof i.board === 'object' ? i.board : {}) as Record<string, unknown>;
  // `display: null` forgets the display; an implausible one is dropped
  const boardDisplay = 'display' in b ? sanitizeBoardDisplay(b.display) : d.board?.display;
  const nick: Record<string, string> = { ...d.nicknames };
  if (i.nicknames && typeof i.nicknames === 'object') {
    for (const [k, v] of Object.entries(i.nicknames)) {
      if (typeof v === 'string' && v.trim()) nick[k] = v.trim().slice(0, 24);
      else if (v === null || v === '') delete nick[k];
    }
  }
  return {
    locale,
    extraConfigDirs: 'extraConfigDirs' in i ? strArr(i.extraConfigDirs) : d.extraConfigDirs,
    claudeExecutablePath:
      'claudeExecutablePath' in i
        ? typeof i.claudeExecutablePath === 'string' && i.claudeExecutablePath.trim()
          ? i.claudeExecutablePath.trim()
          : undefined
        : d.claudeExecutablePath,
    activeWindowMinutes: num(i.activeWindowMinutes, d.activeWindowMinutes, 1, 24 * 60),
    historyHours: num(i.historyHours, d.historyHours, 1, 24 * 14),
    doneHoldSeconds: num(i.doneHoldSeconds, d.doneHoldSeconds, 1, 600),
    restingAfterMinutes: num(i.restingAfterMinutes, d.restingAfterMinutes, 1, 24 * 60),
    demoMode,
    notifications: { waiting: bool(n.waiting, d.notifications.waiting), finished: bool(n.finished, d.notifications.finished) },
    sound: bool(i.sound, d.sound),
    reducedMotion: bool(i.reducedMotion, d.reducedMotion),
    widget: {
      enabled: bool(w.enabled, d.widget.enabled),
      alwaysOnTop: bool(w.alwaysOnTop, d.widget.alwaysOnTop),
      clickThrough: bool(w.clickThrough, d.widget.clickThrough),
      scale: Math.round(num(w.scale, d.widget.scale, 1, 3)),
      bounds,
      form,
      placed: bool(w.placed, d.widget.placed),
      placement,
      rosterMax: Math.round(num(w.rosterMax, d.widget.rosterMax, 3, 12)),
      focusUntil,
      awayDigest: bool(w.awayDigest, d.widget.awayDigest)
    },
    hooks: {
      enabled: bool(h.enabled, d.hooks.enabled),
      port: Math.round(num(h.port, d.hooks.port, 1024, 65535)),
      token: typeof h.token === 'string' && /^[A-Za-z0-9_-]{0,64}$/.test(h.token) ? h.token : d.hooks.token,
      transport: h.transport === 'auto' || h.transport === 'http' || h.transport === 'command' ? h.transport : d.hooks.transport
    },
    launchAtLogin: bool(i.launchAtLogin, d.launchAtLogin),
    dispatch: {
      model: typeof dp.model === 'string' && dp.model.length < 80 ? dp.model : d.dispatch.model,
      permissionMode:
        pm === 'default' || pm === 'acceptEdits' || pm === 'plan' || pm === 'bypassPermissions' ? pm : d.dispatch.permissionMode,
      recentCwds: 'recentCwds' in dp ? strArr(dp.recentCwds, 5) : d.dispatch.recentCwds,
      roleId: typeof dp.roleId === 'string' && dp.roleId.length < 64 ? dp.roleId : d.dispatch.roleId
    },
    nicknames: nick,
    onboardingDone: bool(i.onboardingDone, d.onboardingDone),
    autoUpdate: bool(i.autoUpdate, d.autoUpdate),
    board: { enabled: bool(b.enabled, d.board?.enabled ?? false), ...(boardDisplay ? { display: boardDisplay } : {}) }
  };
}

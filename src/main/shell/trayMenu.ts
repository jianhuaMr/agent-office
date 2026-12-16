/**
 * Pure tray menu model: agents + stats → menu items (Electron-free, unit-tested).
 * tray.ts turns the model into an Electron `Menu`.
 */
import { activityLabel, statusLabel } from '@shared/tools';
import type { AgentSnapshot, AgentStatus, Locale, OfficeStats } from '@shared/types';
import { t } from './i18n';

export type TrayAction = 'showMain' | 'dispatch' | 'toggleWidget' | 'installUpdate' | 'quit';

export type TrayMenuItem =
  | { kind: 'header'; label: string }
  | { kind: 'agent'; agentId: string; label: string }
  | { kind: 'more'; label: string }
  | { kind: 'separator' }
  | { kind: 'action'; action: Exclude<TrayAction, 'toggleWidget'>; label: string }
  | { kind: 'toggle'; action: 'toggleWidget'; label: string; checked: boolean };

export const MAX_TRAY_AGENTS = 10;
const LABEL_MAX = 60;

const STATUS_GLYPH: Record<AgentStatus, string> = {
  waiting: '!',
  working: '●',
  error: '✗',
  done: '✓',
  idle: '○',
  resting: 'z',
  offline: '·'
};

const STATUS_ORDER: Record<AgentStatus, number> = {
  waiting: 0,
  working: 1,
  error: 2,
  done: 3,
  idle: 4,
  resting: 5,
  offline: 6
};

function clip(s: string, n: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
}

/** "● 小橙 — 写代码 App.tsx" */
export function agentMenuLabel(agent: AgentSnapshot, locale: Locale): string {
  let detail: string;
  if (agent.status === 'working') {
    detail = agent.activity !== 'none' ? activityLabel(agent.activity, locale) : statusLabel('working', locale);
    if (agent.currentTool?.summary) detail += ` ${agent.currentTool.summary}`;
  } else if (agent.status === 'waiting') {
    detail = statusLabel('waiting', locale);
    const tool = agent.waiting?.approval?.toolName ?? agent.currentTool?.name;
    if (tool) detail += ` · ${tool}`;
  } else {
    detail = statusLabel(agent.status, locale);
  }
  // '&' starts a mnemonic in Windows/Linux menus
  return clip(`${STATUS_GLYPH[agent.status]} ${agent.displayName} — ${detail}`, LABEL_MAX).replace(/&/g, '&&');
}

/** Non-offline main agents, most urgent first, then most recently active. */
export function trayAgents(agents: readonly AgentSnapshot[]): AgentSnapshot[] {
  return agents
    .filter((a) => a.status !== 'offline' && a.kind === 'main')
    .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.lastActivityAt - a.lastActivityAt);
}

export function trayTooltip(stats: OfficeStats, locale: Locale): string {
  return t(locale, 'tray.tooltip', { working: stats.working, waiting: stats.waiting, idle: stats.idle });
}

export function buildTrayMenuModel(input: {
  agents: readonly AgentSnapshot[];
  stats: OfficeStats;
  locale: Locale;
  widgetEnabled: boolean;
  /** version of a downloaded update waiting for a restart */
  updateReadyVersion?: string;
}): TrayMenuItem[] {
  const { stats, locale } = input;
  const items: TrayMenuItem[] = [
    { kind: 'header', label: t(locale, 'tray.header', { working: stats.working, waiting: stats.waiting, idle: stats.idle }) }
  ];
  const agents = trayAgents(input.agents);
  if (agents.length === 0) {
    items.push({ kind: 'header', label: t(locale, 'tray.empty') });
  } else {
    for (const a of agents.slice(0, MAX_TRAY_AGENTS)) items.push({ kind: 'agent', agentId: a.id, label: agentMenuLabel(a, locale) });
    if (agents.length > MAX_TRAY_AGENTS) items.push({ kind: 'more', label: t(locale, 'tray.more', { n: agents.length - MAX_TRAY_AGENTS }) });
  }
  items.push(
    { kind: 'separator' },
    { kind: 'action', action: 'showMain', label: t(locale, 'tray.showOffice') },
    { kind: 'toggle', action: 'toggleWidget', label: t(locale, 'tray.widget'), checked: input.widgetEnabled },
    { kind: 'action', action: 'dispatch', label: t(locale, 'tray.dispatch') },
    { kind: 'separator' }
  );
  if (input.updateReadyVersion) {
    const version = input.updateReadyVersion.replace(/&/g, '&&');
    items.push({ kind: 'action', action: 'installUpdate', label: t(locale, 'tray.updateReady', { version }) });
  }
  items.push({ kind: 'action', action: 'quit', label: t(locale, 'tray.quit') });
  return items;
}

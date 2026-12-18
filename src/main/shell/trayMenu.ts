/**
 * Pure tray menu model: agents → menu items (Electron-free, unit-tested). Agents are ordered by
 * the shared attention model (`buildRoster`): whoever needs the user comes first, with a level mark.
 * tray.ts turns the model into an Electron `Menu`.
 */
import { attentionOf, buildRoster, countAttention, type AttentionLevel, type RosterEntry } from '@shared/attention';
import { activityLabel, statusLabel } from '@shared/tools';
import type { AgentSnapshot, BoardPhase, Locale, OfficeStats } from '@shared/types';
import { t } from './i18n';

export type TrayAction = 'showMain' | 'dispatch' | 'toggleWidget' | 'toggleBoard' | 'installUpdate' | 'quit';

export type TrayMenuItem =
  | { kind: 'header'; label: string }
  | { kind: 'agent'; agentId: string; label: string }
  | { kind: 'more'; label: string }
  | { kind: 'separator' }
  | { kind: 'action'; action: Exclude<TrayAction, 'toggleWidget' | 'toggleBoard'>; label: string }
  | { kind: 'toggle'; action: 'toggleWidget' | 'toggleBoard'; label: string; checked: boolean; enabled?: boolean };

export const MAX_TRAY_AGENTS = 10;
const LABEL_MAX = 60;

/** Level marker, the same shape vocabulary as the widget (docs/WIDGET.md §1). */
const LEVEL_GLYPH: Record<AttentionLevel, string> = {
  waiting: '!',
  error: '×',
  maybeWaiting: '?',
  delivered: '✓',
  unconfirmed: '?',
  working: '●',
  calm: '○',
  offline: '·'
};

function clip(s: string, n: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
}

function waitingDetail(a: AgentSnapshot, locale: Locale): string {
  let detail = statusLabel('waiting', locale);
  const tool = a.waiting?.approval?.toolName ?? a.currentTool?.name;
  if (tool) detail += ` · ${tool}`;
  return detail;
}

/** "! 小橙 — 等你 · Bash" — level glyph, name, what it needs / does. */
export function agentMenuLabel(agent: AgentSnapshot, locale: Locale, entry?: Pick<RosterEntry, 'level' | 'urgentChild'>): string {
  const level = entry?.level ?? attentionOf(agent);
  const ref = entry?.urgentChild ?? agent;
  let detail: string;
  switch (level) {
    case 'waiting':
      detail = waitingDetail(ref, locale);
      break;
    case 'maybeWaiting': {
      // (WP9) a guess says it is a guess (TRUST.md §2.4)
      const tool = ref.waiting?.approval?.toolName ?? ref.currentTool?.name;
      detail = t(locale, 'tray.maybeDetail') + (tool ? ` · ${tool}` : '');
      break;
    }
    case 'unconfirmed':
      // (WP9) never "正在 X" without evidence
      detail = t(locale, 'tray.unconfirmed');
      break;
    case 'error':
      detail = statusLabel('error', locale);
      break;
    case 'delivered':
      detail = agent.title ? t(locale, 'tray.deliveredTitle', { title: agent.title }) : t(locale, 'tray.delivered');
      break;
    case 'working':
      detail = agent.activity !== 'none' ? activityLabel(agent.activity, locale) : statusLabel('working', locale);
      if (agent.currentTool?.summary) detail += ` ${agent.currentTool.summary}`;
      break;
    default:
      // calm: resting, or idle — never "just finished" (an acknowledged or empty turn is idle on
      // every other surface, TRUST.md §2.6)
      detail = statusLabel(agent.status === 'resting' || agent.status === 'offline' ? agent.status : 'idle', locale);
  }
  if (entry?.urgentChild) detail = `${entry.urgentChild.displayName}: ${detail}`;
  // a demo person says so (they are invented, not a session of the user's)
  const name = agent.origin === 'demo' ? t(locale, 'tray.demoName', { name: agent.displayName }) : agent.displayName;
  // '&' starts a mnemonic in Windows/Linux menus
  return clip(`${LEVEL_GLYPH[level]} ${name} — ${detail}`, LABEL_MAX).replace(/&/g, '&&');
}

/** Present main agents (subagents rolled up), "needs me" first — the widget's order (`buildRoster`). */
export function trayAgents(agents: readonly AgentSnapshot[]): RosterEntry[] {
  return buildRoster(agents);
}

/** Demo people among the roster (main agents): the tray says how many are not real. */
function demoCount(entries: readonly RosterEntry[]): number {
  return entries.filter((e) => e.agent.origin === 'demo').length;
}

/** "Agent Office · 2 人等你 · 3 份交付" (+ working count when nobody needs the user; + a demo note). */
export function trayTooltip(agents: readonly AgentSnapshot[], locale: Locale): string {
  const roster = buildRoster(agents);
  const c = countAttention(roster);
  const demo = demoCount(roster);
  // (WP9) certain waits, errors and guessed waits apart: "1 人等你 · 1 人出错 · 1 人可能在等你"
  // (TRUST.md §2.4): an agent that failed is not waiting for anyone. English counts errors as
  // the other surfaces do: "1 error" / "2 errors"
  const errors = c.error > 0 ? t(locale, c.error === 1 ? 'tray.errorTooltipOne' : 'tray.errorTooltip', { n: c.error }) : '';
  const maybe = c.maybeWaiting > 0 ? t(locale, 'tray.maybeTooltip', { n: c.maybeWaiting }) : '';
  const params = { needs: c.waiting, errors, maybe, deliveries: c.delivered, working: c.working };
  const base = t(locale, c.needsMe === 0 && c.working > 0 ? 'tray.tooltipWorking' : 'tray.tooltip', params);
  return demo > 0 ? base + t(locale, 'tray.demoTooltip', { n: demo }) : base;
}

/**
 * (v0.3.0) "副屏模式": checked while on; says "display not connected" while it waits for its
 * display; disabled while off when there is no display to put it on.
 */
function boardItem(b: { phase: BoardPhase; available: boolean }, locale: Locale): TrayMenuItem {
  return {
    kind: 'toggle',
    action: 'toggleBoard',
    label: t(locale, b.phase === 'waiting' ? 'tray.boardWaiting' : 'tray.board'),
    checked: b.phase !== 'off',
    enabled: b.phase !== 'off' || b.available
  };
}

export function buildTrayMenuModel(input: {
  agents: readonly AgentSnapshot[];
  /** unused since WP8 (counts come from the attention model); kept for callers */
  stats?: OfficeStats;
  locale: Locale;
  widgetEnabled: boolean;
  /** version of a downloaded update waiting for a restart */
  updateReadyVersion?: string;
  /**
   * (v0.3.0) board mode (docs/BOARD.md): its phase, and whether turning it on would find a display
   * (no item when absent)
   */
  board?: { phase: BoardPhase; available: boolean };
}): TrayMenuItem[] {
  const { locale } = input;
  const agents = trayAgents(input.agents);
  const c = countAttention(agents);
  const items: TrayMenuItem[] = [
    {
      kind: 'header',
      label: t(locale, 'tray.header', {
        needs: c.waiting,
        errors: c.error > 0 ? t(locale, c.error === 1 ? 'tray.errorHeaderOne' : 'tray.errorHeader', { n: c.error }) : '',
        maybe: c.maybeWaiting > 0 ? t(locale, 'tray.maybeHeader', { n: c.maybeWaiting }) : '',
        deliveries: c.delivered,
        working: c.working
      })
    }
  ];
  const demo = demoCount(agents);
  if (demo > 0) items.push({ kind: 'header', label: t(locale, 'tray.demoHeader', { n: demo }) });
  if (agents.length === 0) {
    items.push({ kind: 'header', label: t(locale, 'tray.empty') });
  } else {
    // the item opens whoever the label is about: the intern that needs the user, else the agent
    // (the top bar's firstAtLevel does the same)
    for (const e of agents.slice(0, MAX_TRAY_AGENTS)) {
      items.push({ kind: 'agent', agentId: e.urgentChild?.id ?? e.agent.id, label: agentMenuLabel(e.agent, locale, e) });
    }
    if (agents.length > MAX_TRAY_AGENTS) items.push({ kind: 'more', label: t(locale, 'tray.more', { n: agents.length - MAX_TRAY_AGENTS }) });
  }
  items.push(
    { kind: 'separator' },
    { kind: 'action', action: 'showMain', label: t(locale, 'tray.showOffice') },
    { kind: 'toggle', action: 'toggleWidget', label: t(locale, 'tray.widget'), checked: input.widgetEnabled },
    ...(input.board ? [boardItem(input.board, locale)] : []),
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

/**
 * (v0.3.0) The self-check as words: light lines, entrance names and the plain-text block the
 * "复制自检结果" button copies. Built only from the `SelfCheck` object (counts, flags, ports,
 * versions, machine tokens), so it can hold nothing the object does not (tests/unit/diagnostics
 * checks both against sentinel paths, prompts, ids and names). Pure, no DOM.
 */
import { sourceI18nKey, sourceOf } from '@shared/sources';
import { hookEventTotal, hookRejectedTotal, sessionsScanCutShort, STARTUP_STEPS, type SelfCheck, type StartupIssue, type SelfCheckDir, type SelfCheckEntrance, type SelfCheckHookCounts, type SelfCheckLights } from '@shared/selfCheck';
import type { Locale } from '@shared/types';
import { formatRelativeTime } from '../../i18n/format';
import { signalFactsFromSelfCheck, signalLevel } from '@shared/signal';
import { signalText } from './signalText';
import type { MessageKey, TFunction } from '../../i18n';

/** (v0.3.0) one plain-language line for a part that failed at startup ("员工名册没能读取…（EACCES）") */
export function startupLine(issue: StartupIssue, t: TFunction): string {
  const key = STARTUP_STEPS.includes(issue.step) ? (`sc.startup.${issue.step}` as MessageKey) : 'sc.startup.other';
  return `${t(key)} (${issue.error})`;
}

export const LIGHT_KEYS: readonly (keyof SelfCheckLights)[] = ['sessions', 'entrypoints', 'live', 'waiting'];

/** "cli（终端）", "claude-desktop（Claude 桌面版）", "未标明", "没对上会话". */
export function entranceName(entrypoint: string | null, t: TFunction): string {
  if (entrypoint === null) return t('sc.entrance.none');
  if (entrypoint === '-') return t('sc.entrance.unattributed');
  const kind = sourceOf({ entrypoint, origin: 'cli' });
  if (kind === 'other' || kind === 'unknown') return entrypoint;
  return `${entrypoint} (${t(sourceI18nKey(kind) as MessageKey, { raw: entrypoint })})`;
}

export function dirName(d: SelfCheckDir, t: TFunction): string {
  return d.kind === 'home' ? t('sc.dir.home') : d.kind === 'env' ? t('sc.dir.env') : t('sc.dir.extra', { n: d.index });
}

export function dirLine(d: SelfCheckDir, t: TFunction): string {
  if (!d.exists) return t('sc.dir.missing');
  if (!d.readable) return t('sc.dir.unreadable');
  return t('sc.dir.ok', { d: d.files24h, w: d.files7d });
}

/** The one line under a light. */
export function lightLine(key: keyof SelfCheckLights, sc: SelfCheck, t: TFunction, locale: Locale, now: number): string {
  const state = sc.lights[key];
  const p = sc.precise;
  switch (key) {
    case 'sessions': {
      const n = sc.sessions.last24h.reduce((s, e) => s + e.main, 0);
      if (state === 'amber' && sessionsScanCutShort(sc)) return t('sc.sessions.amberCut');
      return state === 'green' ? t('sc.sessions.green', { n }) : state === 'amber' ? t('sc.sessions.amber') : t('sc.sessions.grey');
    }
    case 'entrypoints': {
      const n = sc.sessions.last24h.filter((e) => e.entrypoint === null).reduce((s, e) => s + e.main, 0);
      if (state === 'amber' && sessionsScanCutShort(sc)) return t('sc.entrypoints.amberCut');
      return state === 'green' ? t('sc.entrypoints.green') : state === 'amber' ? t('sc.entrypoints.amber', { n }) : t('sc.entrypoints.grey');
    }
    case 'live': {
      if (state === 'green' && p.lastEventAt !== undefined) return t('sc.live.green', { ago: formatRelativeTime(p.lastEventAt, now, locale) });
      if (state === 'amber') {
        if (!p.serverRunning) return t('sc.live.amberServer');
        if (p.serverPort !== undefined && p.hookPorts.length > 0 && !p.hookPorts.includes(p.serverPort)) {
          return t('sc.live.amberPort', { hooks: p.hookPorts.join(', '), server: p.serverPort });
        }
        if (p.partial) return t('sc.live.amberPartial');
        return t('sc.live.amberSilent');
      }
      // not installed now, but events came in before (e.g. until an uninstall)
      if (!p.installed && !p.partial && p.lastEventAt !== undefined) {
        return t('sc.live.greyOff', { ago: formatRelativeTime(p.lastEventAt, now, locale) });
      }
      return t('sc.live.grey');
    }
    case 'waiting':
      return state === 'green' && p.lastWaitingAt !== undefined ? t('sc.waiting.green', { ago: formatRelativeTime(p.lastWaitingAt, now, locale) }) : t('sc.waiting.grey');
  }
}

function entrances(list: readonly SelfCheckEntrance[], t: TFunction): string {
  if (list.length === 0) return t('sc.none');
  return list.map((e) => `${entranceName(e.entrypoint, t)}: ${t('sc.col.main')} ${e.main}, ${t('sc.col.subagent')} ${e.subagent}`).join('; ');
}

function countList(rec: Record<string, number>, t: TFunction): string {
  const entries = Object.entries(rec).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return entries.length ? entries.map(([k, v]) => `${k} ${v}`).join(', ') : t('sc.none');
}

function promptLines(c: SelfCheckHookCounts, t: TFunction): string {
  const rows = Object.entries(c.promptSources);
  if (rows.length === 0) return t('sc.prompts.empty');
  return rows
    .map(([e, sources]) => {
      const named: Record<string, number> = {};
      for (const [s, n] of Object.entries(sources)) named[s === '(none)' ? t('sc.source.none') : s] = n;
      return `${entranceName(e, t)}: ${countList(named, t)}`;
    })
    .join('; ');
}

function waitingLine(c: SelfCheckHookCounts, t: TFunction): string {
  const rows = Object.entries(c.waiting);
  return rows.length ? rows.map(([e, n]) => `${entranceName(e, t)} ${n}`).join(', ') : t('sc.none');
}

/** The plain-text block for the clipboard: exactly what the card shows, nothing else. */
export function selfCheckText(sc: SelfCheck, t: TFunction, locale: Locale, now: number = sc.generatedAt): string {
  const p = sc.precise;
  const a = sc.app;
  const lines: string[] = [];
  lines.push(t('sc.text.header'));
  lines.push(
    `${t('sc.section.app')}: ${a.version} · ${a.os}${a.osMajor ? ` ${a.osMajor}` : ''} · ${a.arch} · Electron ${a.electron} · ${a.packaged ? t('sc.app.packaged') : t('sc.app.dev')}`
  );
  if (sc.startup?.length) {
    lines.push(`${t('sc.section.startup')}:`);
    for (const s of sc.startup) lines.push(`  ${startupLine(s, t)}`);
  }
  lines.push(`${t('sc.section.cli')}: ${sc.cli.found ? t('sc.cli.found') : t('sc.cli.notFound')}${sc.cli.version ? ` · ${t('sc.cli.version', { v: sc.cli.version })}` : ''}`);
  lines.push(`${t('sc.signal')}: ${signalText(signalLevel(signalFactsFromSelfCheck(sc), now), t).line}`);
  lines.push(`${t('sc.text.lights')}:`);
  for (const k of LIGHT_KEYS) {
    lines.push(`  ${t(`sc.light.${k}` as MessageKey)} = ${t(`sc.state.${sc.lights[k]}` as MessageKey)} · ${lightLine(k, sc, t, locale, now)}`);
  }
  lines.push(`${t('sc.section.dirs')}:`);
  if (sc.dirs.length === 0) lines.push(`  ${t('sc.none')}`);
  for (const d of sc.dirs) lines.push(`  ${dirName(d, t)}: ${dirLine(d, t)}`);
  lines.push(`${t('sc.section.sessions')}:`);
  lines.push(`  ${t('sc.window.24h')}: ${entrances(sc.sessions.last24h, t)}`);
  lines.push(`  ${t('sc.window.7d')}: ${entrances(sc.sessions.last7d, t)}`);
  if (sc.sessions.truncated) lines.push(`  ${t('sc.truncated')}`);
  lines.push(`${t('sc.section.precise')}: ${p.installed ? t('sc.precise.installed') : p.partial ? t('sc.precise.partial') : t('sc.precise.notInstalled')}`);
  if (p.transport) lines.push(`  ${t('sc.precise.transport')}: ${p.transport}`);
  lines.push(`  ${t('sc.precise.hookPorts')}: ${p.hookPorts.length ? p.hookPorts.join(', ') : '—'}`);
  lines.push(`  ${t('sc.precise.serverPort')}: ${p.serverPort ?? '—'} · ${t('sc.precise.server')} ${p.serverRunning ? t('sc.precise.running') : t('sc.precise.stopped')}`);
  for (const [label, c] of [
    [t('sc.sinceStart'), p.sinceStart],
    [t('sc.window.7d'), p.last7d]
  ] as const) {
    lines.push(`  ${label}: ${t('sc.precise.events')} ${hookEventTotal(c)} (${countList(c.events, t)}); ${t('sc.precise.rejected')} ${hookRejectedTotal(c)} (${countList(c.rejected, t)})`);
  }
  lines.push(`  ${t('sc.precise.lastEvent')}: ${p.lastEventAt !== undefined ? formatRelativeTime(p.lastEventAt, now, locale) : t('sc.never')}`);
  lines.push(`  ${t('sc.precise.lastWaiting')}: ${p.lastWaitingAt !== undefined ? formatRelativeTime(p.lastWaitingAt, now, locale) : t('sc.never')}`);
  lines.push(`${t('sc.section.prompts')} (${t('sc.window.7d')}): ${promptLines(p.last7d, t)}`);
  lines.push(`${t('sc.section.waiting')} (${t('sc.window.7d')}): ${waitingLine(p.last7d, t)}`);
  lines.push(`  ${t('sc.waiting.ever')}: ${p.waitingEntrances.length ? p.waitingEntrances.map((e) => entranceName(e, t)).join(', ') : t('sc.none')}`);
  return lines.join('\n') + '\n';
}

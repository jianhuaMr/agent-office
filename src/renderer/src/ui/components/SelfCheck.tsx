/**
 * (v0.3.0) Settings → About: "本机自检" — what the office can see on this computer. Read-only:
 * one `diagnostics:selfCheck` request when the card opens and on "重新检查" (no polling). Four
 * lights on top (green / amber / grey = no data yet), then the facts behind them, counts only,
 * and a button that copies the same facts as plain text (ui/lib/selfCheckText.ts).
 */
import { useCallback, useEffect, useState } from 'react';
import type { SelfCheck as SelfCheckData, SelfCheckEntrance, SelfCheckHookCounts } from '@shared/selfCheck';
import { hookEventTotal, hookRejectedTotal } from '@shared/selfCheck';
import { formatRelativeTime } from '../../i18n/format';
import type { MessageKey } from '../../i18n';
import { officeActions, useOffice } from '../../store/store';
import { useNow, useT } from '../hooks';
import { localizeError } from '../lib/errors';
import { dirLine, dirName, entranceName, LIGHT_KEYS, lightLine, selfCheckText, startupLine } from '../lib/selfCheckText';
import { signalFactsFromSelfCheck, signalLevel } from '@shared/signal';
import { signalText } from '../lib/signalText';
import { Icon } from './Icon';

function EntranceTable({ title, rows }: { title: string; rows: readonly SelfCheckEntrance[] }): React.JSX.Element {
  const t = useT();
  return (
    <div className="ao-sc-table">
      <h5>{title}</h5>
      {rows.length === 0 ? (
        <p className="ao-dim-small">{t('sc.none')}</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>{t('sc.col.entrance')}</th>
              <th>{t('sc.col.main')}</th>
              <th>{t('sc.col.subagent')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={String(r.entrypoint)} data-entrypoint={r.entrypoint ?? ''}>
                <td>{entranceName(r.entrypoint, t)}</td>
                <td>{r.main}</td>
                <td>{r.subagent}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function Counts({ label, c, testId }: { label: string; c: SelfCheckHookCounts; testId: string }): React.JSX.Element {
  const t = useT();
  const list = (rec: Record<string, number>): string =>
    Object.entries(rec)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([k, v]) => `${k} ${v}`)
      .join(', ') || t('sc.none');
  return (
    <>
      <dt>{label}</dt>
      <dd data-testid={testId} data-events={hookEventTotal(c)} data-rejected={hookRejectedTotal(c)}>
        {t('sc.precise.events')} {hookEventTotal(c)} ({list(c.events)}) · {t('sc.precise.rejected')} {hookRejectedTotal(c)} ({list(c.rejected)})
      </dd>
    </>
  );
}

export function SelfCheck(): React.JSX.Element {
  const t = useT();
  const locale = useOffice((s) => s.locale);
  const now = useNow(30_000);
  const [data, setData] = useState<SelfCheckData | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const available = typeof window.office.selfCheck === 'function';

  const run = useCallback(async (): Promise<void> => {
    if (!window.office.selfCheck) return;
    setBusy(true);
    setError(null);
    try {
      setData(await window.office.selfCheck());
    } catch (err) {
      setError(localizeError(err, locale));
    } finally {
      setBusy(false);
    }
  }, [locale]);

  // once when the card opens (and when the language changes); "重新检查" for more
  useEffect(() => {
    void run();
  }, [run]);

  const copy = async (): Promise<void> => {
    if (!data) return;
    try {
      await window.office.copyText(selfCheckText(data, t, locale, Date.now()));
      officeActions().pushToast({ level: 'success', text: t('sc.copied') });
    } catch (err) {
      officeActions().pushToast({ level: 'error', text: localizeError(err, locale) });
    }
  };

  const openLogs = async (): Promise<void> => {
    try {
      await window.office.openLogFolder?.();
    } catch (err) {
      officeActions().pushToast({ level: 'error', text: localizeError(err, locale) });
    }
  };

  const p = data?.precise;
  const signal = data ? signalLevel(signalFactsFromSelfCheck(data), now) : null;
  return (
    <div className="ao-sc" data-testid="selfcheck" data-ready={data ? 'true' : 'false'}>
      <p className="ao-group-desc">{t('sc.intro')}</p>
      {!available ? <p className="ao-dim-small">{t('sc.unavailable')}</p> : null}
      {error ? (
        <div className="ao-callout tone-danger" role="alert">
          <Icon name="warning" size={14} />
          <span>{t('sc.failed', { error })}</span>
        </div>
      ) : null}
      {data?.startup?.length ? (
        <div className="ao-callout tone-danger" role="status" data-testid="selfcheck-startup">
          <Icon name="warning" size={14} />
          <div>
            <b>{t('sc.section.startup')}</b>
            <ul>
              {data.startup.map((s) => (
                <li key={s.step} data-step={s.step}>
                  {startupLine(s, t)}
                </li>
              ))}
            </ul>
            <span className="ao-dim-small">{t('sc.startup.hint')}</span>
          </div>
        </div>
      ) : null}
      {data ? (
        <>
          {/* (v0.3.0) the same light and words as the main window's top bar */}
          {signal ? (
            <p className={`ao-sc-signal ao-signal is-${signal}`} data-testid="selfcheck-signal" data-level={signal}>
              <span className="ao-signal-dot" aria-hidden="true" />
              <span>{signalText(signal, t).line}</span>
            </p>
          ) : null}
          <ul className="ao-sc-lights" data-testid="selfcheck-lights">
            {LIGHT_KEYS.map((k) => (
              <li key={k} className={`ao-sc-light is-${data.lights[k]}`} data-testid={`selfcheck-light-${k}`} data-state={data.lights[k]}>
                <span className="ao-sc-dot" aria-hidden="true" />
                <div>
                  <b>{t(`sc.light.${k}` as MessageKey)}</b>
                  <span className="ao-sc-state">{t(`sc.state.${data.lights[k]}` as MessageKey)}</span>
                  <p>{lightLine(k, data, t, locale, now)}</p>
                </div>
              </li>
            ))}
          </ul>

          <div className="ao-sc-grid">
            <section>
              <h4>{t('sc.section.dirs')}</h4>
              <ul className="ao-sc-dirs">
                {data.dirs.length === 0 ? <li className="ao-dim-small">{t('sc.none')}</li> : null}
                {data.dirs.map((d) => (
                  <li key={`${d.kind}-${d.index}`} data-testid="selfcheck-dir" data-files24h={d.files24h}>
                    <code>{dirName(d, t)}</code> <span className="ao-dim-small">{dirLine(d, t)}</span>
                  </li>
                ))}
              </ul>
            </section>
            <section data-testid="selfcheck-sessions">
              <h4>{t('sc.section.sessions')}</h4>
              <EntranceTable title={t('sc.window.24h')} rows={data.sessions.last24h} />
              <EntranceTable title={t('sc.window.7d')} rows={data.sessions.last7d} />
              {data.sessions.truncated ? <p className="ao-dim-small">{t('sc.truncated')}</p> : null}
            </section>
          </div>

          {p ? (
            <section className="ao-sc-precise">
              <h4>{t('sc.section.precise')}</h4>
              <dl className="ao-kv">
                <dt>{t('hooks.status')}</dt>
                <dd>
                  {p.installed ? t('sc.precise.installed') : p.partial ? t('sc.precise.partial') : t('sc.precise.notInstalled')}
                  {p.transport ? ` · ${t('sc.precise.transport')} ${p.transport}` : ''}
                </dd>
                <dt>{t('sc.precise.hookPorts')}</dt>
                <dd>{p.hookPorts.length ? p.hookPorts.join(', ') : '—'}</dd>
                <dt>{t('sc.precise.serverPort')}</dt>
                <dd>
                  {p.serverPort ?? '—'} · {t('sc.precise.server')} {p.serverRunning ? t('sc.precise.running') : t('sc.precise.stopped')}
                </dd>
                <Counts label={t('sc.sinceStart')} c={p.sinceStart} testId="selfcheck-since-start" />
                <Counts label={t('sc.window.7d')} c={p.last7d} testId="selfcheck-7d" />
                <dt>{t('sc.precise.lastEvent')}</dt>
                <dd>{p.lastEventAt !== undefined ? formatRelativeTime(p.lastEventAt, now, locale) : t('sc.never')}</dd>
                <dt>{t('sc.section.prompts')}</dt>
                <dd data-testid="selfcheck-prompts">
                  {Object.keys(p.last7d.promptSources).length === 0
                    ? t('sc.prompts.empty')
                    : Object.entries(p.last7d.promptSources)
                        .map(
                          ([e, sources]) =>
                            `${entranceName(e, t)}: ${Object.entries(sources)
                              .map(([s, n]) => `${s === '(none)' ? t('sc.source.none') : s} ${n}`)
                              .join(', ')}`
                        )
                        .join('; ')}
                </dd>
                <dt>{t('sc.section.waiting')}</dt>
                <dd data-testid="selfcheck-waiting">
                  {Object.keys(p.last7d.waiting).length === 0
                    ? t('sc.none')
                    : Object.entries(p.last7d.waiting)
                        .map(([e, n]) => `${entranceName(e, t)} ${n}`)
                        .join(', ')}
                  {' · '}
                  {t('sc.waiting.ever')}: {p.waitingEntrances.length ? p.waitingEntrances.map((e) => entranceName(e, t)).join(', ') : t('sc.none')}
                </dd>
              </dl>
            </section>
          ) : null}

          <dl className="ao-kv ao-sc-facts">
            <dt>{t('sc.section.cli')}</dt>
            <dd data-testid="selfcheck-cli">
              {data.cli.found ? t('sc.cli.found') : t('sc.cli.notFound')}
              {data.cli.version ? ` · ${t('sc.cli.version', { v: data.cli.version })}` : ''}
            </dd>
            <dt>{t('sc.section.app')}</dt>
            <dd>
              {data.app.version} · {data.app.os}
              {data.app.osMajor ? ` ${data.app.osMajor}` : ''} · {data.app.arch} · Electron {data.app.electron} ·{' '}
              {data.app.packaged ? t('sc.app.packaged') : t('sc.app.dev')}
            </dd>
          </dl>
        </>
      ) : null}

      <div className="ao-sc-actions">
        <button type="button" className="ao-btn sm" onClick={() => void run()} disabled={busy || !available} data-testid="selfcheck-refresh">
          <Icon name="refresh" size={14} />
          {busy ? t('sc.checking') : t('sc.refresh')}
        </button>
        <button type="button" className="ao-btn sm primary" onClick={() => void copy()} disabled={!data} data-testid="selfcheck-copy">
          <Icon name="copy" size={14} />
          {t('sc.copy')}
        </button>
        {typeof window.office.openLogFolder === 'function' ? (
          <button type="button" className="ao-btn sm" onClick={() => void openLogs()} data-testid="selfcheck-open-logs">
            <Icon name="folder" size={14} />
            {t('sc.openLogs')}
          </button>
        ) : null}
      </div>
      {typeof window.office.openLogFolder === 'function' ? <p className="ao-dim-small" data-testid="selfcheck-logs-note">{t('sc.logsNote')}</p> : null}
      <p className="ao-dim-small ao-sc-privacy" data-testid="selfcheck-privacy">
        <Icon name="shield" size={12} /> {t('sc.privacy')}
      </p>
    </div>
  );
}

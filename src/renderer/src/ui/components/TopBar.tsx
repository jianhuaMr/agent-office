/** Top bar: logo, live status counters, today's tokens, primary actions. */
import { useMemo, useState } from 'react';
import { formatCount, formatTokens } from '../../i18n/format';
import { countAttention, type AttentionLevel } from '@shared/attention';
import { signalFactsFromEnv, signalLevel } from '@shared/signal';
import { firstAtLevel, officeRoster } from '../../store/selectors';
import { officeActions, useOffice } from '../../store/store';
import { useNow, useT } from '../hooks';
import { localizeError } from '../lib/errors';
import { signalText } from '../lib/signalText';
import { Icon, LogoMark } from './Icon';

export function TopBar({ narrow }: { narrow: boolean }): React.JSX.Element {
  const t = useT();
  const stats = useOffice((s) => s.stats);
  const agents = useOffice((s) => s.agents);
  // one way to count (TRUST.md §2.6): the roster the info screen, the widget and the tray count
  const roster = useMemo(() => officeRoster(agents), [agents]);
  const lc = useMemo(() => countAttention(roster), [roster]);
  // demo people are counted above like everyone else, so the bar says plainly that they are a demo
  const demoCount = useMemo(() => roster.filter((e) => e.agent.origin === 'demo').length, [roster]);
  const locale = useOffice((s) => s.locale);
  const widgetEnabled = useOffice((s) => s.settings.widget.enabled);
  const panelCollapsed = useOffice((s) => s.ui.panelCollapsed);
  const drawerOpen = useOffice((s) => s.ui.drawerOpen);
  const [widgetBusy, setWidgetBusy] = useState(false);
  // (v0.3.0) where the picture comes from: precise / estimating / not connected (the same words as
  // the self-check card); unknown until the environment info has arrived
  const env = useOffice((s) => s.env);
  const now = useNow(60_000);
  const signal = env ? signalLevel(signalFactsFromEnv(env), now) : null;
  const signalWords = signal ? signalText(signal, t) : null;

  const u = stats.today.usage;
  const todayTokens = u.input + u.output + u.cacheRead + u.cacheWrite;
  const panelVisible = narrow ? drawerOpen : !panelCollapsed;

  // each counter jumps only to its own kind: 等你 to a certain wait, 可能在等 to a guess, 出错 to an error
  const jumpTo = (level: AttentionLevel): void => {
    const s = officeActions();
    const id = firstAtLevel(officeRoster(s.agents), level);
    if (!id) return;
    s.select(id, { focus: true });
    if (narrow) s.setDrawerOpen(true);
    else if (s.ui.panelCollapsed) s.setPanelCollapsed(false);
  };

  const toggleWidget = async (): Promise<void> => {
    setWidgetBusy(true);
    try {
      await window.office.setWidgetEnabled(!widgetEnabled);
    } catch (err) {
      officeActions().pushToast({ level: 'error', text: localizeError(err, locale) });
    } finally {
      setWidgetBusy(false);
    }
  };

  const togglePanel = (): void => {
    const s = officeActions();
    if (narrow) s.setDrawerOpen(!s.ui.drawerOpen);
    else s.setPanelCollapsed(!s.ui.panelCollapsed);
  };

  return (
    <header className="ao-topbar" data-testid="topbar">
      <div className="ao-brand">
        <LogoMark size={32} />
        <span className="ao-brand-name">{t('app.title')}</span>
      </div>

      <div className="ao-counters" role="group">
        <span className="ao-counter st-working" title={t('top.working')}>
          <span className="ao-dot st-working" />
          <span className="ao-counter-label">{t('top.working')}</span>
          <b data-testid="count-working">{lc.working}</b>
        </span>
        <button
          type="button"
          className={`ao-counter st-waiting is-button${lc.waiting > 0 ? ' is-hot' : ''}`}
          onClick={() => jumpTo('waiting')}
          disabled={lc.waiting === 0}
          title={t('top.waitingHint')}
          data-testid="counter-waiting"
        >
          <span className={`ao-dot st-waiting${lc.waiting > 0 ? ' is-pulsing' : ''}`} />
          <span className="ao-counter-label">{t('top.waiting')}</span>
          <b data-testid="count-waiting">{lc.waiting}</b>
        </button>
        {lc.maybeWaiting > 0 ? (
          <button type="button" className="ao-counter st-maybeWaiting is-button" onClick={() => jumpTo('maybeWaiting')} title={t('top.maybeHint')} data-testid="counter-maybe">
            <span className="ao-dot st-maybeWaiting" />
            <span className="ao-counter-label">{t('top.maybe')}</span>
            <b data-testid="count-maybe">{lc.maybeWaiting}</b>
          </button>
        ) : null}
        {lc.error > 0 ? (
          <button type="button" className="ao-counter st-error is-button is-hot" onClick={() => jumpTo('error')} title={t('top.errorHint')} data-testid="counter-error">
            <span className="ao-dot st-error" />
            <span className="ao-counter-label">{t('top.error')}</span>
            <b data-testid="count-error">{lc.error}</b>
          </button>
        ) : null}
        {lc.delivered > 0 ? (
          <button type="button" className="ao-counter st-delivered is-button is-hot" onClick={() => jumpTo('delivered')} title={t('top.deliveredHint')} data-testid="counter-delivered">
            <span className="ao-dot st-delivered" />
            <span className="ao-counter-label">{t('top.delivered')}</span>
            <b data-testid="count-delivered">{lc.delivered}</b>
          </button>
        ) : null}
        {lc.unconfirmed > 0 ? (
          <span className="ao-counter st-unconfirmed" title={t('top.unconfirmedHint')}>
            <span className="ao-dot st-unconfirmed" />
            <span className="ao-counter-label">{t('top.unconfirmed')}</span>
            <b data-testid="count-unconfirmed">{lc.unconfirmed}</b>
          </span>
        ) : null}
        <span className="ao-counter st-idle" title={t('top.idleHint')}>
          <span className="ao-dot st-idle" />
          <span className="ao-counter-label">{t('top.idle')}</span>
          <b data-testid="count-idle">{lc.calm}</b>
        </span>
        {demoCount > 0 ? (
          <button
            type="button"
            className="ao-counter st-demo is-button"
            onClick={() => officeActions().openDialog({ kind: 'settings', tab: 'office' })}
            title={t('top.demoHint')}
            data-testid="demo-indicator"
          >
            <span className="ao-counter-label">{t('top.demo', { n: demoCount })}</span>
            <span className="ao-demo-short">{t('top.demoShort', { n: demoCount })}</span>
          </button>
        ) : null}
      </div>

      {signal && signalWords ? (
        <span
          className={`ao-signal is-${signal}`}
          role="img"
          aria-label={signalWords.line}
          title={signalWords.line}
          data-testid="signal-light"
          data-level={signal}
        >
          <span className="ao-signal-dot" aria-hidden="true" />
          <span className="ao-signal-label" aria-hidden="true">
            {signalWords.label}
          </span>
        </span>
      ) : null}

      <div
        className="ao-tokens"
        title={t('top.tokensTitle', {
          input: formatCount(u.input),
          output: formatCount(u.output),
          cacheRead: formatCount(u.cacheRead),
          cacheWrite: formatCount(u.cacheWrite)
        })}
      >
        <Icon name="coin" size={14} />
        <span className="ao-tokens-label">{t('top.today')}</span>
        <b>{formatTokens(todayTokens)}</b>
        <span className="ao-tokens-unit">tok</span>
      </div>

      <div className="ao-top-actions">
        <button
          type="button"
          className="ao-btn"
          onClick={() => officeActions().openPanel({ kind: 'team' })}
          title={t('top.teamHint')}
          data-testid="open-team"
        >
          <Icon name="team" size={14} />
          {t('top.team')}
        </button>
        <button
          type="button"
          className={`ao-btn${widgetEnabled ? ' is-toggled' : ''}`}
          aria-pressed={widgetEnabled}
          disabled={widgetBusy}
          data-testid="toggle-widget"
          onClick={() => void toggleWidget()}
          title={widgetEnabled ? t('top.widgetOnHint') : t('top.widgetOffHint')}
        >
          <Icon name="widget" size={14} />
          {t('top.widget')}
        </button>
        <button
          type="button"
          className="ao-btn"
          onClick={() => officeActions().openDialog({ kind: 'settings', tab: 'general' })}
          title={t('top.settings')}
          data-testid="open-settings"
        >
          <Icon name="gear" size={14} />
          {t('top.settings')}
        </button>
        <button
          type="button"
          className={`ao-icon-btn${panelVisible ? ' is-toggled' : ''}`}
          aria-pressed={panelVisible}
          onClick={togglePanel}
          data-testid="toggle-panel"
          title={panelVisible ? t('top.panelHide') : t('top.panelShow')}
          aria-label={panelVisible ? t('top.panelHide') : t('top.panelShow')}
        >
          <Icon name="sidebar" size={14} />
        </button>
      </div>
    </header>
  );
}

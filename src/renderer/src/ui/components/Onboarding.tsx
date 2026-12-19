/** First-run onboarding overlay: three illustrated steps, what it can see (WP9), env detection, demo / start. */
import type { ReactNode } from 'react';
import { officeActions, useOffice } from '../../store/store';
import { useT } from '../hooks';
import { localizeError } from '../lib/errors';
import { Avatar } from './common';
import { Coverage } from './Coverage';
import { Icon, LogoMark } from './Icon';

/** fixed seeds so the illustrations always show the same cast */
const CAST = [0x1a2b3c4d, 0x9e3779b9, 0x51ed270b, 0x2545f491, 0xc2b2ae35, 0x7f4a7c15];

export function Onboarding(): React.JSX.Element {
  const t = useT();
  const env = useOffice((s) => s.env);
  const envLoading = useOffice((s) => s.envLoading);
  const locale = useOffice((s) => s.locale);
  const sessions = env?.configDirs.reduce((n, d) => n + (d.sessionCount ?? 0), 0) ?? 0;

  const finish = async (demo: boolean): Promise<void> => {
    try {
      const next = await window.office.updateSettings(demo ? { onboardingDone: true, demoMode: 'on' } : { onboardingDone: true });
      officeActions().setSettings(next);
    } catch (err) {
      officeActions().pushToast({ level: 'error', text: localizeError(err, locale) });
    }
    officeActions().setOnboardingOpen(false);
  };

  let envLine: ReactNode;
  if (!env) {
    envLine = (
      <span className="ao-status-line is-unknown">
        <Icon name="dots" size={14} />
        {t('onb.envChecking')}
      </span>
    );
  } else if (env.cliFound) {
    envLine = (
      <span className="ao-status-line is-ok">
        <Icon name="check" size={14} />
        {env.cliVersion ? t('onb.envFound', { version: env.cliVersion }) : t('onb.envFoundNoVersion')}
        {sessions > 0 ? <span className="ao-dim"> · {t('onb.envSessions', { n: sessions })}</span> : null}
      </span>
    );
  } else {
    envLine = (
      <span className="ao-status-line is-warn">
        <Icon name="warning" size={14} />
        {t('onb.envNotFound')}
      </span>
    );
  }

  return (
    <div className="ao-onboarding" role="dialog" aria-modal="true" aria-labelledby="ao-onb-title" data-testid="onboarding">
      <div className="ao-onb-card">
        <header className="ao-onb-head">
          <LogoMark size={48} />
          <div>
            <h1 id="ao-onb-title">{t('onb.title')}</h1>
            <p>{t('onb.subtitle')}</p>
          </div>
        </header>

        <ol className="ao-onb-steps">
          <Step n={1} title={t('onb.step1.title')} body={t('onb.step1.body')}>
            <div className="onb-scene">
              <Desk seed={CAST[0] ?? 1} status="working" />
              <Desk seed={CAST[1] ?? 2} status="waiting" bubble="!" />
              <Desk seed={CAST[2] ?? 3} status="done" bubble="✓" />
            </div>
          </Step>
          <Step n={2} title={t('onb.step2.title')} body={t('onb.step2.body')}>
            <div className="onb-scene">
              <Desk seed={CAST[3] ?? 4} status="working" />
              <span className="onb-wire" aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
              <span className="onb-plug">
                <Icon name="plug" size={28} />
              </span>
            </div>
          </Step>
          <Step n={3} title={t('onb.step3.title')} body={t('onb.step3.body')}>
            <div className="onb-scene">
              <Desk seed={CAST[4] ?? 5} status="waiting" bubble="!" />
              <span className="onb-arrow">
                <Icon name="arrowRight" size={14} />
              </span>
              <span className="onb-note">
                <Icon name="terminal" size={21} />
              </span>
            </div>
          </Step>
          <li className="ao-onb-step ao-onb-coverage">
            <div className="ao-onb-text">
              <span className="ao-onb-num">4</span>
              <h2>{t('onb.step4.title')}</h2>
              <Coverage compact />
            </div>
          </li>
        </ol>

        <footer className="ao-onb-foot">
          <div className="ao-onb-env" data-loading={envLoading || undefined}>
            {envLine}
          </div>
          <div className="ao-onb-actions">
            <button type="button" className="ao-btn" onClick={() => void finish(true)}>
              <Icon name="sparkle" size={14} />
              {t('onb.demo')}
            </button>
            <button type="button" className="ao-btn primary" onClick={() => void finish(false)} data-autofocus autoFocus data-testid="onboarding-start">
              {t('onb.start')}
              <Icon name="arrowRight" size={14} />
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}

function Step({ n, title, body, children }: { n: number; title: string; body: string; children: ReactNode }): React.JSX.Element {
  return (
    <li className="ao-onb-step">
      <div className="ao-onb-art">{children}</div>
      <div className="ao-onb-text">
        <span className="ao-onb-num">{n}</span>
        <h2>{title}</h2>
        <p>{body}</p>
      </div>
    </li>
  );
}

function Desk({ seed, status, bubble }: { seed: number; status: 'working' | 'waiting' | 'done'; bubble?: string }): React.JSX.Element {
  return (
    <span className={`onb-desk st-${status}`}>
      {bubble ? <span className="onb-bubble">{bubble}</span> : null}
      <Avatar seed={seed} size={48} />
      <span className="onb-table" />
    </span>
  );
}

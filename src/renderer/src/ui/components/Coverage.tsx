/**
 * (WP9) "Which conversations can Agent Office see?" (docs/TRUST.md §2.5) — shown as a step of the
 * first-run onboarding and under Settings → About. Only what we could verify is stated as fact.
 */
import { useT } from '../hooks';
import { Icon } from './Icon';

export function Coverage({ compact }: { compact?: boolean }): React.JSX.Element {
  const t = useT();
  return (
    <div className={`ao-coverage${compact ? ' is-compact' : ''}`} data-testid="coverage">
      <section className="ao-coverage-col is-yes">
        <h4>
          <Icon name="check" size={14} />
          {t('cov.sees')}
        </h4>
        <ul>
          <li>{t('cov.sees.terminal')}</li>
          <li>{t('cov.sees.ide')}</li>
          <li>{t('cov.sees.sdk')}</li>
          <li>{t('cov.sees.office')}</li>
          <li>{t('cov.sees.desktop')}</li>
        </ul>
      </section>
      <section className="ao-coverage-col is-no">
        <h4>
          <Icon name="close" size={14} />
          {t('cov.misses')}
        </h4>
        <ul>
          <li>{t('cov.misses.chat')}</li>
          <li>{t('cov.misses.cloud')}</li>
          <li>{t('cov.misses.other')}</li>
        </ul>
      </section>
      <section className="ao-coverage-col is-precision">
        <h4>
          <Icon name="info" size={14} />
          {t('cov.precision')}
        </h4>
        <ul>
          <li>{t('cov.precision.off')}</li>
          <li>{t('cov.precision.on')}</li>
        </ul>
      </section>
    </div>
  );
}

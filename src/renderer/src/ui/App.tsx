/**
 * WP0 placeholder UI — WP4 replaces src/ui/** (top bar, office canvas, lists, panels, i18n).
 */
import { useEffect, useState } from 'react';
import type { InitialState } from '@shared/ipc';
import type { Locale, OfficeStats } from '@shared/types';

const TEXT: Record<Locale, { agents: string; working: string; waiting: string; error: string; loading: string }> = {
  'zh-CN': { agents: '名员工在办公室', working: '忙碌', waiting: '等你', error: '加载失败', loading: '加载中…' },
  en: { agents: 'agents in the office', working: 'Working', waiting: 'Waiting', error: 'Failed to load', loading: 'Loading…' }
};

export function App(): React.JSX.Element {
  const [state, setState] = useState<InitialState | null>(null);
  const [stats, setStats] = useState<OfficeStats | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    window.office.getInitialState().then(
      (s) => {
        if (!alive) return;
        setState(s);
        setStats(s.agents.stats);
      },
      (err: unknown) => alive && setError(err instanceof Error ? err.message : String(err))
    );
    const off = window.office.onAgents((u) => setStats(u.stats));
    return () => {
      alive = false;
      off();
    };
  }, []);

  const t = TEXT[state?.locale ?? 'zh-CN'];
  return (
    <div className="ao-app">
      <header className="ao-topbar">
        <span className="ao-logo">
          <span className="ao-logo-dot">◉</span>Agent Office
        </span>
        <span className="ao-version" data-testid="app-version">
          {state ? `v${state.appVersion}` : ''}
        </span>
      </header>
      <main className="ao-stage">
        <div className="ao-card">
          {error ? (
            <div className="ao-label" data-testid="load-error">
              {t.error}: {error}
            </div>
          ) : stats ? (
            <>
              <div className="ao-count" data-testid="agent-count">
                {stats.total}
              </div>
              <div className="ao-label">{t.agents}</div>
              <div className="ao-pills">
                <span className="ao-pill working">
                  {t.working} {stats.working}
                </span>
                <span className="ao-pill waiting">
                  {t.waiting} {stats.waiting}
                </span>
              </div>
              <div className="ao-meta">
                {window.office.windowKind} · {window.office.platform} · {state?.locale}
              </div>
            </>
          ) : (
            <div className="ao-label">{t.loading}</div>
          )}
        </div>
      </main>
    </div>
  );
}

/** Desktop widget entry — WP0 placeholder (transparent background). WP4 replaces the content. */
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { OfficeStats } from '@shared/types';
import './widget.css';

function Widget(): React.JSX.Element {
  const [stats, setStats] = useState<OfficeStats | null>(null);
  useEffect(() => {
    void window.office.getInitialState().then((s) => setStats(s.agents.stats));
    return window.office.onAgents((u) => setStats(u.stats));
  }, []);
  return (
    <div className="ao-widget" data-testid="widget">
      <span className="ao-widget-dot" />
      Agent Office · {stats ? `${stats.working} / ${stats.waiting}` : '…'}
    </div>
  );
}

async function bootstrap(): Promise<void> {
  if (typeof window.office === 'undefined') {
    const { installOfficeApiMock } = await import('./mock/officeApiMock');
    installOfficeApiMock({ windowKind: 'widget' });
  }
  const root = document.getElementById('root');
  if (!root) throw new Error('#root element missing');
  createRoot(root).render(
    <StrictMode>
      <Widget />
    </StrictMode>
  );
}

void bootstrap();

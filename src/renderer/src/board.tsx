/**
 * Board page entry (docs/BOARD.md): the read-only office on a second display. In a plain browser
 * (no preload) the OfficeAPI mock is installed first.
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { installRendererErrorReporting, RootErrorBoundary } from './ui/RootErrorBoundary';
import { startHeartbeat } from './ui/lib/heartbeat';
import { BoardApp } from './ui/board/BoardApp';
import './ui/theme.css';

async function bootstrap(): Promise<void> {
  if (typeof window.office === 'undefined') {
    const { installOfficeApiMock } = await import('./mock/officeApiMock');
    installOfficeApiMock({ windowKind: 'board' });
  }
  installRendererErrorReporting();
  startHeartbeat();
  const root = document.getElementById('root');
  if (!root) throw new Error('#root element missing');
  createRoot(root).render(
    <StrictMode>
      <RootErrorBoundary autoRetry>
        <BoardApp />
      </RootErrorBoundary>
    </StrictMode>
  );
}

void bootstrap();

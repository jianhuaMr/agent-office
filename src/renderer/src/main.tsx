/** Main window entry. In a plain browser (no preload) the OfficeAPI mock is installed first. */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { installRendererErrorReporting, RootErrorBoundary } from './ui/RootErrorBoundary';
import { App } from './ui/App';
import { officeStore } from './store/store';
import './ui/theme.css';

async function bootstrap(): Promise<void> {
  let mocked = false;
  if (typeof window.office === 'undefined') {
    const { installOfficeApiMock } = await import('./mock/officeApiMock');
    installOfficeApiMock();
    mocked = true;
  }
  installRendererErrorReporting();
  const root = document.getElementById('root');
  if (!root) throw new Error('#root element missing');
  createRoot(root).render(
    <StrictMode>
      <RootErrorBoundary>
        <App />
      </RootErrorBoundary>
    </StrictMode>
  );
  if (mocked) {
    const [{ applyMockParams }, { readMockParams }] = await Promise.all([import('./mock/applyParams'), import('./mock/params')]);
    applyMockParams(officeStore, readMockParams());
  }
}

void bootstrap();

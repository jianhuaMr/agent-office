/** Desktop widget entry (transparent window). In a plain browser the OfficeAPI mock is installed first. */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { officeStore } from './store/store';
import { WidgetApp } from './ui/widget/WidgetApp';

declare global {
  interface Window {
    __aoReady?: boolean;
  }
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
      <WidgetApp />
    </StrictMode>
  );
  const unsub = officeStore.subscribe((s) => {
    if (!s.ready) return;
    unsub();
    setTimeout(() => (window.__aoReady = true), 400);
  });
}

void bootstrap();

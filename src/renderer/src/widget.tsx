/** Desktop widget entry (transparent window). In a plain browser the OfficeAPI mock is installed first. */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { installRendererErrorReporting, RootErrorBoundary } from './ui/RootErrorBoundary';
import { startHeartbeat } from './ui/lib/heartbeat';
import { officeStore } from './store/store';
import { WidgetApp } from './ui/widget/WidgetApp';

declare global {
  interface Window {
    __aoReady?: boolean;
  }
}

/** the error panel replaced the widget: make room for it and take clicks (WidgetApp, unmounted, no longer reports the pointer) */
function widgetErrorPanel(): void {
  window.office.resizeWidget(240, 110);
  window.office.setWidgetInteractive(true);
}

async function bootstrap(): Promise<void> {
  if (typeof window.office === 'undefined') {
    const { installOfficeApiMock } = await import('./mock/officeApiMock');
    installOfficeApiMock({ windowKind: 'widget' });
  }
  installRendererErrorReporting();
  startHeartbeat();
  const root = document.getElementById('root');
  if (!root) throw new Error('#root element missing');
  createRoot(root).render(
    <StrictMode>
      <RootErrorBoundary compact autoRetry onPanel={widgetErrorPanel}>
        <WidgetApp />
      </RootErrorBoundary>
    </StrictMode>
  );
  const unsub = officeStore.subscribe((s) => {
    if (!s.ready) return;
    unsub();
    setTimeout(() => (window.__aoReady = true), 400);
  });
}

void bootstrap();

/**
 * Applies the UI-level mock URL params (`select`, `dialog`) once the store is ready, then
 * sets `window.__aoReady = true` (used by screenshot scripts as `--wait-for`).
 */
import { SETTINGS_TABS, type OfficeStore, type SettingsTab } from '../store/store';
import type { StoreApi } from 'zustand/vanilla';
import type { MockParams } from './params';

declare global {
  interface Window {
    __aoReady?: boolean;
  }
}

function applyNow(store: StoreApi<OfficeStore>, p: MockParams): void {
  const s = store.getState();
  if (p.select !== undefined) {
    const id = s.order[p.select];
    if (id) {
      s.select(id, { focus: true });
      s.setDrawerOpen(true); // only visible in the narrow layout
    }
  }
  const d = p.dialog;
  if (d === 'dispatch') s.openDialog({ kind: 'dispatch' });
  else if (d === 'onboarding') s.setOnboardingOpen(true);
  else if (d === 'hooksPreview') {
    s.openDialog({ kind: 'settings', tab: 'hooks' });
    s.setHooksPreviewOpen(true);
  } else if (d?.startsWith('settings')) {
    const tab = d.split(':')[1] as SettingsTab | undefined;
    s.openDialog({ kind: 'settings', tab: tab && SETTINGS_TABS.includes(tab) ? tab : 'general' });
  }
}

export function applyMockParams(store: StoreApi<OfficeStore>, p: MockParams): void {
  const finish = (): void => {
    applyNow(store, p);
    // let React commit, the engine paint and async panels (timeline, env) settle
    setTimeout(() => {
      window.__aoReady = true;
    }, 600);
  };
  if (store.getState().ready) {
    finish();
    return;
  }
  const unsub = store.subscribe((s) => {
    if (!s.ready) return;
    unsub();
    finish();
  });
}

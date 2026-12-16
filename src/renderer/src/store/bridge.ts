/**
 * Wires `window.office` (OfficeAPI) into the store: subscribes to every push event
 * BEFORE requesting the initial state, buffers agent updates that race the initial
 * snapshot and replays the newer ones afterwards (stale seqs are dropped by the reducer).
 */
import type { OfficeAPI, Unsubscribe } from '@shared/ipc';
import type { AgentsUpdate } from '@shared/types';
import type { StoreApi } from 'zustand/vanilla';
import type { OfficeStore } from './store';

export interface ConnectOptions {
  /** whether the window currently has focus (toasts are only shown when focused) */
  isFocused?: () => boolean;
  now?: () => number;
}

/** feed items older than this are history, not news: no toast */
export const TOAST_MAX_AGE_MS = 30_000;

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : typeof err === 'string' ? err : String(err);
}

export function connectOffice(api: OfficeAPI, store: StoreApi<OfficeStore>, opts: ConnectOptions = {}): Unsubscribe {
  const isFocused =
    opts.isFocused ?? ((): boolean => (typeof document !== 'undefined' ? document.hasFocus() : true));
  const now = opts.now ?? Date.now;
  const s = (): OfficeStore => store.getState();
  let pending: AgentsUpdate[] | null = [];
  let alive = true;

  const subs: Unsubscribe[] = [
    api.onAgents((u) => {
      if (pending) pending.push(u);
      else s().applyUpdate(u);
    }),
    api.onFeed((f) => s().addFeed(f, isFocused() && now() - f.at < TOAST_MAX_AGE_MS)),
    api.onSettings((settings) => s().setSettings(settings)),
    api.onEnv((env) => s().setEnv(env)),
    api.onFocusAgent((id) => {
      s().select(id, { focus: true });
      s().setDrawerOpen(true);
      if (s().ui.panelCollapsed) s().setPanelCollapsed(false);
    }),
    api.onOpenDispatch(() => s().openDialog({ kind: 'dispatch' })),
    api.onOpenSettings((tab) => {
      if (tab === 'hooks' || tab === 'about') s().openDialog({ kind: 'settings', tab });
    }),
    // (WP12) the staff directory (absent from older preloads: optional)
    ...(typeof api.onStaff === 'function' ? [api.onStaff((dir) => s().setStaff(dir))] : [])
  ];

  const loadInitial = (): void => {
    api.getInitialState().then(
      (init) => {
        if (!alive) return;
        s().init(init);
        // (WP12) a main process that predates `InitialState.staff`: ask once (may be unsupported)
        if (!init.staff && typeof api.getStaff === 'function') {
          api.getStaff().then(
            (dir) => alive && !s().staff && s().setStaff(dir),
            () => undefined
          );
        }
        const buffered = pending ?? [];
        pending = null;
        for (const u of buffered) s().applyUpdate(u);
      },
      (err: unknown) => {
        pending = null; // apply live updates directly from now on
        if (alive) s().setLoadError(errorMessage(err));
      }
    );
  };
  loadInitial();

  s().setEnvLoading(true);
  api.getEnv().then(
    (env) => alive && s().setEnv(env),
    () => alive && s().setEnvLoading(false)
  );
  api.listRoles().then(
    (roles) => alive && s().setRoles(roles),
    () => {
      /* roles are optional: dispatch shows no role cards */
    }
  );

  return () => {
    alive = false;
    for (const off of subs) off();
  };
}

/** Re-run the initial load after a failure (keeps subscriptions). */
export async function reloadInitialState(api: OfficeAPI, store: StoreApi<OfficeStore>): Promise<void> {
  store.getState().setLoadError(null);
  try {
    store.getState().init(await api.getInitialState());
  } catch (err) {
    store.getState().setLoadError(errorMessage(err));
  }
}

/**
 * (v0.3.0) Where the notifier reads "me": am I at the computer, is do-not-disturb on.
 *
 * The state itself is made by the presence / do-not-disturb module (`src/main/shell/me.ts`,
 * `meState()` + `onMeState(cb)`, type `MeState` in `src/shared/me.ts`). This adapter is the only
 * place the notifier touches it, so the notifier and its tests depend on the shape below and
 * nothing else.
 *
 * E2E mode can override the state (`setMeOverride`), so end-to-end tests can turn
 * do-not-disturb on and off without the tray menu.
 */

import type { MeState } from '@shared/me';
import * as me from './me';

export type { MeState };

export interface MeSource {
  meState(): MeState;
  onMeState(cb: (s: MeState) => void): () => void;
}

/** The presence / do-not-disturb module. */
const base: MeSource = { meState: me.meState, onMeState: me.onMeState };

let override: MeState | null = null;
const overrideListeners = new Set<(s: MeState) => void>();

export function meState(): MeState {
  return override ?? base.meState();
}

export function onMeState(cb: (s: MeState) => void): () => void {
  const offBase = base.onMeState((s) => {
    if (!override) cb(s);
  });
  overrideListeners.add(cb);
  return () => {
    offBase();
    overrideListeners.delete(cb);
  };
}

/** (E2E only) replace the state; null goes back to the real one. Listeners hear the change. */
export function setMeOverride(s: MeState | null): void {
  override = s;
  const now = meState();
  for (const cb of [...overrideListeners]) cb(now);
}

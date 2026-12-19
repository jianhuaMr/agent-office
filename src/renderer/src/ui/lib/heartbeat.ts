/**
 * (v0.3.0) The widget and the board tell the main process they are alive ('shell:heartbeat',
 * shared/ipc.ts): a page stuck in a loop stops beating, and the main process restarts it
 * (shell/rendererGuard.ts). Nobody clicks these windows, so Electron's own "unresponsive" report,
 * which needs input, would never come.
 */
import { RENDERER_HEARTBEAT_MS } from '@shared/ipc';
import { IS_E2E } from './e2e';

/** the beat interval: the default, or (E2E only) the page's `?hb=` */
export function heartbeatMs(search: string, e2e: boolean): number {
  if (e2e) {
    const hb = Number(new URLSearchParams(search).get('hb'));
    if (Number.isFinite(hb) && hb >= 50 && hb <= 60_000) return hb;
  }
  return RENDERER_HEARTBEAT_MS;
}

let started = false;

export function startHeartbeat(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  const beat = (): void => {
    try {
      window.office?.heartbeat?.();
    } catch {
      /* never throws */
    }
  };
  beat();
  setInterval(beat, heartbeatMs(location.search, IS_E2E));
}

/**
 * (v0.3.0) Where the office's picture of the sessions comes from, in one word — the signal light
 * in the main window's top bar and the first line of the self-check card. One function, so both
 * always say the same thing:
 *
 * - 'precise'    precise mode is installed (for the port the hook server listens on, the server
 *                running) and hook events are arriving (one in the last 24 h — the window the
 *                self-check's "收得到实时信号" light uses)
 * - 'estimating' the transcripts can be read, the states are derived from them (precise mode off,
 *                broken, or quiet)
 * - 'none'       neither: no readable config dir and no live hook events
 *
 * Pure; the facts come from the environment info (main window) or from the self-check.
 */
import { DAY_MS, type SelfCheck } from './selfCheck';
import type { ClaudeEnvInfo } from './types';

export type SignalLevel = 'precise' | 'estimating' | 'none';

export interface SignalFacts {
  /** precise mode installed in the primary settings.json for the current port */
  hooksInstalled: boolean;
  serverRunning: boolean;
  /** the installed hooks point to another port than the server's */
  portMismatch: boolean;
  /** last accepted hook event (ms) */
  lastEventAt?: number;
  /** at least one Claude config dir exists and can be read */
  transcriptsReadable: boolean;
}

/** How recent the last hook event must be to count as "arriving". */
export const SIGNAL_RECENT_MS = DAY_MS;

export function signalLevel(f: SignalFacts, now: number): SignalLevel {
  const arriving = f.lastEventAt !== undefined && now - f.lastEventAt < SIGNAL_RECENT_MS;
  if (f.hooksInstalled && f.serverRunning && !f.portMismatch && arriving) return 'precise';
  if (f.transcriptsReadable) return 'estimating';
  return 'none';
}

/** The facts as the main window has them (`env:get` / `env:changed`). */
export function signalFactsFromEnv(env: Pick<ClaudeEnvInfo, 'hooks' | 'configDirs'>): SignalFacts {
  const h = env.hooks;
  return {
    hooksInstalled: h.installed,
    serverRunning: h.serverRunning,
    portMismatch: !!h.error?.startsWith('PORT_MISMATCH:'),
    ...(h.lastEventAt !== undefined ? { lastEventAt: h.lastEventAt } : {}),
    transcriptsReadable: env.configDirs.some((d) => d.exists)
  };
}

/** The same facts from the self-check. */
export function signalFactsFromSelfCheck(sc: Pick<SelfCheck, 'precise' | 'dirs'>): SignalFacts {
  const p = sc.precise;
  return {
    hooksInstalled: p.installed,
    serverRunning: p.serverRunning,
    portMismatch: p.serverRunning && p.serverPort !== undefined && p.hookPorts.length > 0 && !p.hookPorts.includes(p.serverPort),
    ...(p.lastEventAt !== undefined ? { lastEventAt: p.lastEventAt } : {}),
    transcriptsReadable: sc.dirs.some((d) => d.exists && d.readable)
  };
}

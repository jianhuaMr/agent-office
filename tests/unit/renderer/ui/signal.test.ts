/**
 * (v0.3.0) The signal light: one function decides precise / estimating / not connected, the top
 * bar (environment info) and the self-check card (self-check facts) feed it the same facts, and
 * both use the same words.
 */
import { describe, expect, it } from 'vitest';
import { SIGNAL_RECENT_MS, signalFactsFromEnv, signalFactsFromSelfCheck, signalLevel, type SignalFacts, type SignalLevel } from '@shared/signal';
import { selfCheckLights, type SelfCheck } from '@shared/selfCheck';
import type { ClaudeEnvInfo, HooksStatus } from '@shared/types';
import { makeT } from '../../../../src/renderer/src/i18n';
import { signalText } from '../../../../src/renderer/src/ui/lib/signalText';
import { selfCheckText } from '../../../../src/renderer/src/ui/lib/selfCheckText';

const NOW = Date.UTC(2026, 4, 20, 12);
const HOUR = 3_600_000;

const facts = (f: Partial<SignalFacts> = {}): SignalFacts => ({
  hooksInstalled: true,
  serverRunning: true,
  portMismatch: false,
  lastEventAt: NOW - HOUR,
  transcriptsReadable: true,
  ...f
});

describe('signalLevel', () => {
  it.each<[string, Partial<SignalFacts>, SignalLevel]>([
    ['installed, server up, an event within 24 h', {}, 'precise'],
    ['no event yet', { lastEventAt: undefined }, 'estimating'],
    ['last event more than 24 h ago', { lastEventAt: NOW - SIGNAL_RECENT_MS }, 'estimating'],
    ['not installed (events from before an uninstall)', { hooksInstalled: false }, 'estimating'],
    ['server stopped', { serverRunning: false }, 'estimating'],
    ['hooks point to another port', { portMismatch: true }, 'estimating'],
    ['no transcripts, no hooks', { hooksInstalled: false, transcriptsReadable: false }, 'none'],
    ['hooks working but no readable transcripts', { transcriptsReadable: false }, 'precise'],
    ['hooks broken and no readable transcripts', { serverRunning: false, transcriptsReadable: false }, 'none']
  ])('%s → %s', (_name, f, level) => {
    expect(signalLevel(facts(f), NOW)).toBe(level);
  });
});

/** One state of the machine, seen as the main window's env and as the self-check. */
interface MachineState {
  installed: boolean;
  running: boolean;
  hookPort: number;
  serverPort: number;
  lastEventAt?: number;
  dirs: boolean;
}

function both(o: MachineState): {
  env: ClaudeEnvInfo;
  sc: SelfCheck;
} {
  const mismatch = o.installed && o.running && o.hookPort !== o.serverPort;
  const hooks: HooksStatus = {
    installed: o.installed && !mismatch,
    partial: o.installed && mismatch,
    settingsPath: '/x/settings.json',
    serverRunning: o.running,
    port: o.serverPort,
    ...(o.lastEventAt !== undefined ? { lastEventAt: o.lastEventAt } : {}),
    ...(mismatch ? { error: `PORT_MISMATCH: the installed hooks point to port ${o.hookPort} but the hook server listens on ${o.serverPort}.` } : {})
  };
  const env: ClaudeEnvInfo = { cliFound: true, configDirs: [{ path: '/x', exists: o.dirs }], hooks, platform: 'linux', appVersion: '0.3.0' };
  const counts = { events: {}, rejected: {}, promptSources: {}, waiting: {} };
  const facts: Omit<SelfCheck, 'lights'> = {
    generatedAt: NOW,
    app: { version: '0.3.0', os: 'Linux', arch: 'x64', electron: '1.0.0', packaged: false },
    cli: { found: true },
    dirs: [{ kind: 'home', index: 1, exists: o.dirs, readable: o.dirs, files24h: 0, files7d: 0 }],
    sessions: { last24h: [], last7d: [], truncated: false },
    precise: {
      installed: hooks.installed,
      partial: hooks.partial,
      hookPorts: o.installed ? [o.hookPort] : [],
      ...(o.running ? { serverPort: o.serverPort } : {}),
      serverRunning: o.running,
      sinceStart: counts,
      last7d: counts,
      ...(o.lastEventAt !== undefined ? { lastEventAt: o.lastEventAt } : {}),
      waitingEntrances: []
    }
  };
  return { env, sc: { ...facts, lights: selfCheckLights(facts, NOW) } };
}

describe('the top bar and the self-check card agree', () => {
  const cases: MachineState[] = [];
  for (const installed of [true, false])
    for (const running of [true, false])
      for (const serverPort of [47821, 47822])
        for (const lastEventAt of [undefined, NOW - HOUR, NOW - 2 * SIGNAL_RECENT_MS])
          for (const dirs of [true, false]) cases.push({ installed, running, hookPort: 47821, serverPort, ...(lastEventAt !== undefined ? { lastEventAt } : {}), dirs });

  it('gives the same level from the env info and from the self-check, for every state', () => {
    const seen = new Set<SignalLevel>();
    for (const c of cases) {
      const { env, sc } = both(c);
      const fromEnv = signalLevel(signalFactsFromEnv(env), NOW);
      expect(signalLevel(signalFactsFromSelfCheck(sc), NOW), JSON.stringify(c)).toBe(fromEnv);
      seen.add(fromEnv);
    }
    expect([...seen].sort()).toEqual(['estimating', 'none', 'precise']);
  });

  it('precise only where the self-check\'s live-signal light is green', () => {
    for (const c of cases) {
      const { sc } = both(c);
      if (signalLevel(signalFactsFromSelfCheck(sc), NOW) === 'precise') expect(sc.lights.live).toBe('green');
    }
  });

  it('uses the same words: a short label and one plain line, in both languages; the copied self-check carries the line', () => {
    for (const locale of ['zh-CN', 'en'] as const) {
      const t = makeT(locale);
      const lines = new Set<string>();
      for (const level of ['precise', 'estimating', 'none'] as const) {
        const w = signalText(level, t);
        expect(w.label.length).toBeGreaterThan(0);
        expect(w.line).not.toContain('\n');
        expect(w.line.startsWith(w.label)).toBe(true);
        lines.add(w.line);
      }
      expect(lines.size).toBe(3);
      const { sc } = both({ installed: true, running: true, hookPort: 47821, serverPort: 47821, lastEventAt: NOW - HOUR, dirs: true });
      expect(selfCheckText(sc, t, locale, NOW)).toContain(signalText('precise', t).line);
    }
  });
});

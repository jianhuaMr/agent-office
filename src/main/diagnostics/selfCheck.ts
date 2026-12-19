/**
 * (v0.3.0) Assemble the self-check (`diagnostics:selfCheck`) from facts gathered elsewhere:
 * the transcript scan, the hook counters, the precise-mode status, the CLI probe and the app.
 * Pure: every input is passed in, every output field is a count, a flag, a port, a version or a
 * short machine token (see src/shared/selfCheck.ts). No Electron imports.
 */
import { selfCheckLights, type SelfCheck, type SelfCheckApp, type StartupIssue } from '@shared/selfCheck';
import type { HookCountsSnapshot } from './hookCounters';
import type { ScanResult } from './transcriptScan';

export interface SelfCheckInputs {
  now: number;
  app: SelfCheckApp;
  cli: { found: boolean; version?: string };
  scan: ScanResult;
  hooks: {
    installed: boolean;
    partial: boolean;
    transport?: 'http' | 'command';
    /** ports our installed entries point at */
    ports: readonly number[];
    serverRunning: boolean;
    serverPort?: number;
  };
  counts: HookCountsSnapshot;
  /** (v0.3.0) parts that failed at startup (diagnostics/startupIssues.ts) */
  startup?: readonly StartupIssue[];
}

const OS_NAMES: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };

/** "2.1.347" from "2.1.347" / "v2.1.347"; anything else is dropped. */
export function cleanVersion(v: string | undefined): string | undefined {
  const m = /^v?(\d{1,4}\.\d{1,4}\.\d{1,6}(?:[-+.][0-9A-Za-z.-]{1,20})?)$/.exec((v ?? '').trim());
  return m?.[1];
}

/** App facts: version, OS family + major version, CPU architecture, Electron, packaged or not. */
export function appFacts(input: {
  version: string;
  platform: string;
  /** `process.getSystemVersion()` (macOS: the product version, not the kernel's) */
  systemVersion?: string;
  arch: string;
  electron?: string;
  packaged: boolean;
}): SelfCheckApp {
  const major = /^(\d{1,4})(?:\.|$)/.exec((input.systemVersion ?? '').trim())?.[1];
  return {
    version: cleanVersion(input.version) ?? 'unknown',
    os: OS_NAMES[input.platform] ?? (/^[a-z0-9]{1,16}$/.test(input.platform) ? input.platform : 'unknown'),
    ...(major ? { osMajor: major } : {}),
    arch: /^[a-z0-9_]{1,16}$/.test(input.arch) ? input.arch : 'unknown',
    electron: cleanVersion(input.electron) ?? 'unknown',
    packaged: input.packaged
  };
}

export function buildSelfCheck(i: SelfCheckInputs): SelfCheck {
  const ports = [...new Set(i.hooks.ports.filter((p) => Number.isInteger(p) && p > 0 && p < 65536))].sort((a, b) => a - b);
  const version = cleanVersion(i.cli.version);
  const facts: Omit<SelfCheck, 'lights'> = {
    generatedAt: i.now,
    app: i.app,
    cli: { found: i.cli.found, ...(version ? { version } : {}) },
    dirs: i.scan.dirs,
    sessions: i.scan.sessions,
    precise: {
      installed: i.hooks.installed,
      partial: i.hooks.partial,
      ...(i.hooks.transport && (i.hooks.installed || i.hooks.partial) ? { transport: i.hooks.transport } : {}),
      hookPorts: ports,
      ...(i.hooks.serverRunning && i.hooks.serverPort !== undefined ? { serverPort: i.hooks.serverPort } : {}),
      serverRunning: i.hooks.serverRunning,
      sinceStart: i.counts.sinceStart,
      last7d: i.counts.last7d,
      ...(i.counts.lastEventAt !== undefined ? { lastEventAt: i.counts.lastEventAt } : {}),
      ...(i.counts.lastWaitingAt !== undefined ? { lastWaitingAt: i.counts.lastWaitingAt } : {}),
      waitingEntrances: i.counts.waitingEntrances
    }
  };
  const startup = (i.startup ?? []).map((s) => ({ step: s.step, error: /^[A-Za-z][\w-]{0,31}$/.test(s.error) ? s.error : 'error' }));
  return { ...facts, lights: selfCheckLights(facts, i.now), ...(startup.length ? { startup } : {}) };
}

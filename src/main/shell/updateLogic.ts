/**
 * Pure parts of the in-app updater (Electron-free, unit-tested): which builds can
 * self-update, and how electron-updater events map onto the `UpdateStatus` contract.
 */
import type { UpdateStatus } from '@shared/types';

export const RELEASES_PAGE_URL = 'https://github.com/jianhuaMr/agent-office/releases/latest';
/** periodic check interval (when settings.autoUpdate is on) */
export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export interface UpdateSupportInput {
  platform: string;
  isPackaged: boolean;
  env: Record<string, string | undefined>;
}

/**
 * Self-update works only for packaged builds installed by the Windows NSIS installer or run
 * as a Linux AppImage. Not: dev runs, E2E runs (no network), the Windows portable exe
 * (electron-builder sets PORTABLE_EXECUTABLE_FILE), deb installs, macOS (ad-hoc signed, not
 * notarized: the macOS updater only accepts an update signed with the same certificate).
 */
export function detectUpdateSupport(input: UpdateSupportInput): { supported: boolean; reason: string } {
  const { platform, isPackaged, env } = input;
  if (env.AGENT_OFFICE_E2E === '1') return { supported: false, reason: 'E2E mode' };
  if (!isPackaged) return { supported: false, reason: 'not packaged' };
  if (platform === 'win32') {
    return env.PORTABLE_EXECUTABLE_FILE ? { supported: false, reason: 'portable exe' } : { supported: true, reason: 'NSIS install' };
  }
  if (platform === 'linux') {
    return env.APPIMAGE ? { supported: true, reason: 'AppImage' } : { supported: false, reason: 'not an AppImage (deb?)' };
  }
  if (platform === 'darwin') return { supported: false, reason: 'macOS builds are ad-hoc signed, not notarized' };
  return { supported: false, reason: `unsupported platform ${platform}` };
}

/** Never let a token or credential-looking string reach the log or the UI. */
export function redactSecrets(text: string): string {
  return text
    .replace(/\b(gh[pousr]_|github_pat_)[A-Za-z0-9_]+/g, '$1***')
    .replace(/(authorization["']?\s*[:=]\s*["']?)(bearer\s+|token\s+)?[^\s"',}]+/gi, '$1$2***')
    .replace(/([?&](?:access_)?token=)[^&\s"']+/gi, '$1***')
    .replace(/(x-amz-[a-z-]*(?:signature|credential|security-token)=)[^&\s"']+/gi, '$1***');
}

/** first line of an error, redacted and clipped (electron-updater dumps whole HTTP responses) */
export function updateErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message || err.name : typeof err === 'string' ? err : 'unknown error';
  const line = redactSecrets(raw.split('\n')[0]?.trim() || 'unknown error');
  return line.length > 200 ? line.slice(0, 199) + '…' : line;
}

export type UpdaterEvent =
  | { type: 'checking' }
  | { type: 'available'; version: string }
  | { type: 'notAvailable' }
  | { type: 'progress'; percent: number }
  | { type: 'downloaded'; version: string }
  | { type: 'error'; message: string };

/** electron-updater event -> next status. `now` = epoch ms (for checkedAt). */
export function reduceUpdateStatus(prev: UpdateStatus, ev: UpdaterEvent, now: number): UpdateStatus {
  const base = { supported: prev.supported, currentVersion: prev.currentVersion };
  switch (ev.type) {
    case 'checking':
      // a downloaded update stays ready
      return prev.state === 'ready' || prev.state === 'downloading' ? prev : { ...base, state: 'checking', checkedAt: prev.checkedAt };
    case 'available':
      return { ...base, state: 'available', version: ev.version, percent: 0, checkedAt: now };
    case 'notAvailable':
      return prev.state === 'ready' ? prev : { ...base, state: 'none', checkedAt: now };
    case 'progress': {
      const percent = Math.max(0, Math.min(100, Math.floor(Number.isFinite(ev.percent) ? ev.percent : 0)));
      return { ...base, state: 'downloading', version: prev.version, percent, checkedAt: prev.checkedAt };
    }
    case 'downloaded':
      return { ...base, state: 'ready', version: ev.version, percent: 100, checkedAt: prev.checkedAt ?? now };
    case 'error':
      // a failed background re-check must not hide an update that is already downloaded
      return prev.state === 'ready' ? prev : { ...base, state: 'error', version: prev.version, error: ev.message, checkedAt: now };
  }
}

/** a check is pointless while one runs, a download is in flight or an update waits for a restart */
export function canStartCheck(status: UpdateStatus): boolean {
  return status.supported && status.state !== 'checking' && status.state !== 'downloading' && status.state !== 'ready' && status.state !== 'available';
}

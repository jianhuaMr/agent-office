import { describe, expect, it } from 'vitest';
import type { UpdateStatus } from '@shared/types';
import {
  canStartCheck,
  detectUpdateSupport,
  reduceUpdateStatus,
  redactSecrets,
  updateErrorMessage
} from '../../../src/main/shell/updateLogic';

describe('detectUpdateSupport', () => {
  const packaged = { isPackaged: true };
  it('supports the Windows NSIS install', () => {
    expect(detectUpdateSupport({ ...packaged, platform: 'win32', env: {} }).supported).toBe(true);
  });
  it('rejects the Windows portable exe', () => {
    expect(detectUpdateSupport({ ...packaged, platform: 'win32', env: { PORTABLE_EXECUTABLE_FILE: 'D:\\a.exe' } }).supported).toBe(false);
  });
  it('supports the Linux AppImage only', () => {
    expect(detectUpdateSupport({ ...packaged, platform: 'linux', env: { APPIMAGE: '/home/u/a.AppImage' } }).supported).toBe(true);
    expect(detectUpdateSupport({ ...packaged, platform: 'linux', env: {} }).supported).toBe(false);
  });
  it('rejects macOS, dev runs and E2E mode', () => {
    expect(detectUpdateSupport({ ...packaged, platform: 'darwin', env: {} }).supported).toBe(false);
    expect(detectUpdateSupport({ isPackaged: false, platform: 'win32', env: {} }).supported).toBe(false);
    expect(detectUpdateSupport({ ...packaged, platform: 'win32', env: { AGENT_OFFICE_E2E: '1' } }).supported).toBe(false);
    expect(detectUpdateSupport({ ...packaged, platform: 'linux', env: { AGENT_OFFICE_E2E: '1', APPIMAGE: '/a' } }).supported).toBe(false);
  });
});

describe('reduceUpdateStatus', () => {
  const idle: UpdateStatus = { supported: true, state: 'idle', currentVersion: '0.1.5' };
  it('walks checking -> available -> downloading -> ready', () => {
    let s = reduceUpdateStatus(idle, { type: 'checking' }, 1);
    expect(s.state).toBe('checking');
    s = reduceUpdateStatus(s, { type: 'available', version: '0.1.9' }, 2);
    expect(s).toMatchObject({ state: 'available', version: '0.1.9', checkedAt: 2 });
    s = reduceUpdateStatus(s, { type: 'progress', percent: 37.6 }, 3);
    expect(s).toMatchObject({ state: 'downloading', version: '0.1.9', percent: 37 });
    s = reduceUpdateStatus(s, { type: 'downloaded', version: '0.1.9' }, 4);
    expect(s).toMatchObject({ state: 'ready', version: '0.1.9', percent: 100, currentVersion: '0.1.5', supported: true });
    expect(canStartCheck(s)).toBe(false);
  });
  it('reports none / error with checkedAt', () => {
    expect(reduceUpdateStatus(idle, { type: 'notAvailable' }, 9)).toMatchObject({ state: 'none', checkedAt: 9 });
    expect(reduceUpdateStatus(idle, { type: 'error', message: 'net' }, 9)).toMatchObject({ state: 'error', error: 'net', checkedAt: 9 });
  });
  it('keeps a downloaded update ready through later checks and errors', () => {
    const ready: UpdateStatus = { ...idle, state: 'ready', version: '0.2.0', percent: 100 };
    expect(reduceUpdateStatus(ready, { type: 'checking' }, 1)).toBe(ready);
    expect(reduceUpdateStatus(ready, { type: 'error', message: 'x' }, 1)).toBe(ready);
    expect(reduceUpdateStatus(ready, { type: 'notAvailable' }, 1)).toBe(ready);
  });
  it('allows checks only when supported and idle/none/error', () => {
    expect(canStartCheck(idle)).toBe(true);
    expect(canStartCheck({ ...idle, state: 'error' })).toBe(true);
    expect(canStartCheck({ ...idle, state: 'checking' })).toBe(false);
    expect(canStartCheck({ ...idle, supported: false })).toBe(false);
  });
});

describe('secrets in updater messages', () => {
  it('redacts tokens', () => {
    const out = redactSecrets('Authorization: token ghp_abcdef123 url?token=xyz&a=1 github_pat_ABC_def');
    expect(out).not.toMatch(/abcdef123|xyz|ABC_def/);
  });
  it('keeps only the first, clipped line of an error', () => {
    const msg = updateErrorMessage(new Error('HttpError: 404\n' + 'headers: '.repeat(100)));
    expect(msg).toBe('HttpError: 404');
    expect(updateErrorMessage(new Error('x'.repeat(500))).length).toBeLessThanOrEqual(200);
  });
});

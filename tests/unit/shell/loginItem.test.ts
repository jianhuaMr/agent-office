import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: {}, globalShortcut: {} }));

const { loginItemPath } = await import('../../../src/main/shell/shortcuts');

describe('loginItemPath (launch at login)', () => {
  it('registers the portable exe the user started, not its temporary copy (Windows)', () => {
    const exe = 'D:\\Tools\\agent-office-0.1.0-portable-x64.exe';
    expect(loginItemPath('win32', { PORTABLE_EXECUTABLE_FILE: exe })).toBe(exe);
  });

  it('keeps Electron’s default (process.execPath) for installed builds and other platforms', () => {
    expect(loginItemPath('win32', {})).toBeUndefined();
    expect(loginItemPath('win32', { PORTABLE_EXECUTABLE_FILE: '  ' })).toBeUndefined();
    expect(loginItemPath('darwin', { PORTABLE_EXECUTABLE_FILE: '/x' })).toBeUndefined();
  });
});

import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { openPathAction } from '../../../src/main/shell/openPath';

const dir = mkdtempSync(join(tmpdir(), 'ao-openpath-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const isDir = (p: string): boolean => statSync(p).isDirectory();

describe('shell:openPath policy', () => {
  it('opens directories, only reveals files', () => {
    const file = join(dir, 'run.sh');
    writeFileSync(file, '#!/bin/sh\necho hi\n', { mode: 0o755 });
    expect(openPathAction(dir, isDir, 'linux')).toBe('open');
    expect(openPathAction(file, isDir, 'linux')).toBe('reveal');
    expect(openPathAction(file, isDir, 'win32')).toBe('reveal');
  });

  it('reveals instead of launching macOS bundles (directories that open like apps)', () => {
    const appBundle = join(dir, 'Evil.app');
    mkdirSync(appBundle);
    expect(openPathAction(appBundle, isDir, 'darwin')).toBe('reveal');
    expect(openPathAction(`${appBundle}/`, isDir, 'darwin')).toBe('reveal');
    expect(openPathAction(appBundle, isDir, 'linux')).toBe('open'); // just a folder elsewhere
    expect(openPathAction(dir, isDir, 'darwin')).toBe('open');
  });

  it('reveals when the type cannot be determined', () => {
    expect(openPathAction(join(dir, 'missing'), isDir, 'linux')).toBe('reveal');
  });
});

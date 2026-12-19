import { mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

// expected absolute paths in the host's own form (resolveConfigDirs uses node:path of the host)
const abs = (p: string): string => resolve(p);
import { afterEach, describe, expect, it } from 'vitest';
import { dirExists, resolveConfigDirs, shellConfigDirOverride, watchesHomeDir } from '../../../src/main/core/configDirs';
import { tempDir } from './helpers';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('resolveConfigDirs', () => {
  it('orders $CLAUDE_CONFIG_DIR, ~/.claude, extras; expands ~; dedupes; checks existence', async () => {
    const home = tempDir('ao-home-');
    dirs.push(home);
    mkdirSync(join(home, '.claude'));
    mkdirSync(join(home, 'alt'));
    const out = resolveConfigDirs({
      env: { CLAUDE_CONFIG_DIR: `${home}/alt/` },
      homeDir: home,
      extra: ['~/.claude', '~/work/claude', 'relative/dir', '  ', `${home}/alt`, '/opt/claude//']
    });
    expect(out).toEqual([
      { path: join(home, 'alt'), exists: true, origin: 'env' },
      { path: join(home, '.claude'), exists: true, origin: 'home' },
      { path: join(home, 'work', 'claude'), exists: false, origin: 'extra' },
      { path: join(home, 'relative', 'dir'), exists: false, origin: 'extra' },
      { path: abs('/opt/claude'), exists: false, origin: 'extra' }
    ]);
    expect(await dirExists(join(home, 'alt'))).toBe(true);
    expect(await dirExists(join(home, 'nope'))).toBe(false);
  });

  it('ignores an empty $CLAUDE_CONFIG_DIR and works without extras', () => {
    const out = resolveConfigDirs({ env: { CLAUDE_CONFIG_DIR: ' ' }, homeDir: '/home/u' });
    expect(out.map((d) => [d.path, d.origin])).toEqual([[abs('/home/u/.claude'), 'home']]);
  });

  it('dedupes case-insensitively on win32 only', () => {
    const linux = resolveConfigDirs({ env: {}, homeDir: '/home/u', extra: ['/home/u/.CLAUDE'], platform: 'linux' });
    expect(linux).toHaveLength(2);
    const win = resolveConfigDirs({ env: {}, homeDir: '/home/u', extra: ['/HOME/U/.claude'], platform: 'win32' });
    expect(win).toHaveLength(1);
  });

  it('E2E isolation: skips ~/.claude unless AGENT_OFFICE_E2E_REAL_HOME=1', () => {
    expect(watchesHomeDir({})).toBe(true);
    expect(watchesHomeDir({ AGENT_OFFICE_E2E: '0' })).toBe(true);
    expect(watchesHomeDir({ AGENT_OFFICE_E2E: '1' })).toBe(false);
    expect(watchesHomeDir({ AGENT_OFFICE_E2E: '1', AGENT_OFFICE_E2E_REAL_HOME: '1' })).toBe(true);

    const env = { AGENT_OFFICE_E2E: '1', CLAUDE_CONFIG_DIR: '/tmp/e2e/claude' };
    const out = resolveConfigDirs({ env, homeDir: '/home/u', extra: ['/opt/extra'], includeHome: watchesHomeDir(env), platform: 'linux' });
    expect(out.map((d) => [d.path, d.origin])).toEqual([
      [abs('/tmp/e2e/claude'), 'env'],
      [abs('/opt/extra'), 'extra']
    ]);
    // an explicitly added ~/.claude still counts as an extra dir
    const explicit = resolveConfigDirs({ env, homeDir: '/home/u', extra: ['~/.claude'], includeHome: false, platform: 'linux' });
    expect(explicit.map((d) => d.path)).toEqual([abs('/tmp/e2e/claude'), abs('/home/u/.claude')]);
  });
});

describe('shellConfigDirOverride (CLAUDE_CONFIG_DIR from the login shell)', () => {
  it('macOS: adopted when the app was started without one (Finder / Dock)', () => {
    expect(shellConfigDirOverride({ platform: 'darwin', processEnv: {}, shellValue: '~/.claude-work' })).toBe('~/.claude-work');
    expect(shellConfigDirOverride({ platform: 'darwin', processEnv: { CLAUDE_CONFIG_DIR: '  ' }, shellValue: ' /cc ' })).toBe('/cc');
  });

  it('a value the app was started with wins; nothing to adopt without a shell value', () => {
    expect(shellConfigDirOverride({ platform: 'darwin', processEnv: { CLAUDE_CONFIG_DIR: '/from-launch' }, shellValue: '/from-shell' })).toBeUndefined();
    expect(shellConfigDirOverride({ platform: 'darwin', processEnv: {}, shellValue: undefined })).toBeUndefined();
    expect(shellConfigDirOverride({ platform: 'darwin', processEnv: {}, shellValue: '   ' })).toBeUndefined();
  });

  it('other platforms keep their behaviour', () => {
    expect(shellConfigDirOverride({ platform: 'linux', processEnv: {}, shellValue: '/cc' })).toBeUndefined();
    expect(shellConfigDirOverride({ platform: 'win32', processEnv: {}, shellValue: '/cc' })).toBeUndefined();
  });
});

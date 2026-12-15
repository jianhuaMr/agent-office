import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { dirExists, resolveConfigDirs } from '../../../src/main/core/configDirs';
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
      { path: '/opt/claude', exists: false, origin: 'extra' }
    ]);
    expect(await dirExists(join(home, 'alt'))).toBe(true);
    expect(await dirExists(join(home, 'nope'))).toBe(false);
  });

  it('ignores an empty $CLAUDE_CONFIG_DIR and works without extras', () => {
    const out = resolveConfigDirs({ env: { CLAUDE_CONFIG_DIR: ' ' }, homeDir: '/home/u' });
    expect(out.map((d) => [d.path, d.origin])).toEqual([['/home/u/.claude', 'home']]);
  });

  it('dedupes case-insensitively on win32 only', () => {
    const linux = resolveConfigDirs({ env: {}, homeDir: '/home/u', extra: ['/home/u/.CLAUDE'], platform: 'linux' });
    expect(linux).toHaveLength(2);
    const win = resolveConfigDirs({ env: {}, homeDir: '/home/u', extra: ['/HOME/U/.claude'], platform: 'win32' });
    expect(win).toHaveLength(1);
  });
});

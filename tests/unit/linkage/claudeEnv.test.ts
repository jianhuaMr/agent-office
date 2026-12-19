import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { claudeEnvFor, otherHookConfigDirs, primaryConfigDir } from '../../../src/main/linkage/claudeEnv';

const HOME = resolve('/home/u');

describe('primaryConfigDir', () => {
  it('defaults to ~/.claude and expands ~ and relative values from home', () => {
    expect(primaryConfigDir({}, HOME)).toBe(join(HOME, '.claude'));
    expect(primaryConfigDir({ CLAUDE_CONFIG_DIR: '  ' }, HOME)).toBe(join(HOME, '.claude'));
    expect(primaryConfigDir({ CLAUDE_CONFIG_DIR: '~' }, HOME)).toBe(HOME);
    expect(primaryConfigDir({ CLAUDE_CONFIG_DIR: '~/.claude-work' }, HOME)).toBe(join(HOME, '.claude-work'));
    expect(primaryConfigDir({ CLAUDE_CONFIG_DIR: 'cc' }, HOME)).toBe(join(HOME, 'cc'));
    expect(primaryConfigDir({ CLAUDE_CONFIG_DIR: resolve('/cc') }, HOME)).toBe(resolve('/cc'));
  });
});

describe('precise mode and watching use the login shell config dir', () => {
  const processEnv = { PATH: '/usr/bin', HOME, ELECTRON_RUN_AS_NODE: '1' };

  it('adopts the login shell CLAUDE_CONFIG_DIR, resolved to the dir precise mode writes into', () => {
    const env = claudeEnvFor(processEnv, '~/.claude-work', HOME);
    expect(env.CLAUDE_CONFIG_DIR).toBe(join(HOME, '.claude-work'));
    expect(primaryConfigDir(env, HOME)).toBe(env.CLAUDE_CONFIG_DIR); // what the installer writes into
    expect(env.PATH).toBe('/usr/bin');
    expect(env).not.toBe(processEnv);
    expect('CLAUDE_CONFIG_DIR' in processEnv).toBe(false); // the app's own env is not touched
  });

  it('without an override: the process environment as it is (a CLAUDE_CONFIG_DIR it was started with is kept verbatim)', () => {
    expect(claudeEnvFor(processEnv, undefined, HOME)).toBe(processEnv);
    const started = { ...processEnv, CLAUDE_CONFIG_DIR: 'relative-dir' };
    expect(claudeEnvFor(started, undefined, HOME).CLAUDE_CONFIG_DIR).toBe('relative-dir');
    expect(claudeEnvFor(processEnv, undefined, HOME).CLAUDE_CONFIG_DIR).toBeUndefined();
  });
});

describe('otherHookConfigDirs', () => {
  it('lists the launch-time dir only when the primary dir moved away from it', () => {
    expect(otherHookConfigDirs(join(HOME, '.claude'), join(HOME, '.claude'))).toEqual([]);
    expect(otherHookConfigDirs(join(HOME, '.claude-work'), join(HOME, '.claude'))).toEqual([join(HOME, '.claude')]);
  });
});

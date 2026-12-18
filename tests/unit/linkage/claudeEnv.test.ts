import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { claudeEnvFor, dispatchBaseEnv, otherHookConfigDirs, primaryConfigDir } from '../../../src/main/linkage/claudeEnv';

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

describe('dispatch uses the same config dir as hooks and watching', () => {
  const processEnv = { PATH: '/usr/bin', HOME, ELECTRON_RUN_AS_NODE: '1' };

  it('adopts the login shell CLAUDE_CONFIG_DIR, resolved to the dir precise mode writes into', () => {
    const env = claudeEnvFor(processEnv, '~/.claude-work', HOME);
    expect(env.CLAUDE_CONFIG_DIR).toBe(join(HOME, '.claude-work'));
    expect(primaryConfigDir(env, HOME)).toBe(env.CLAUDE_CONFIG_DIR); // what the installer writes into
    const base = dispatchBaseEnv(env, 'agent-office/9.9.9');
    expect(base.CLAUDE_CONFIG_DIR).toBe(join(HOME, '.claude-work'));
    expect(base.CLAUDE_AGENT_SDK_CLIENT_APP).toBe('agent-office/9.9.9');
    expect(base.PATH).toBe('/usr/bin');
    expect('ELECTRON_RUN_AS_NODE' in base).toBe(false);
    expect(processEnv.ELECTRON_RUN_AS_NODE).toBe('1'); // the app's own env is not touched
  });

  it('without an override: the process environment as it is (a CLAUDE_CONFIG_DIR it was started with is kept verbatim)', () => {
    expect(claudeEnvFor(processEnv, undefined, HOME)).toBe(processEnv);
    const started = { ...processEnv, CLAUDE_CONFIG_DIR: 'relative-dir' };
    const base = dispatchBaseEnv(claudeEnvFor(started, undefined, HOME), 'agent-office/1');
    expect(base.CLAUDE_CONFIG_DIR).toBe('relative-dir');
    expect(dispatchBaseEnv(claudeEnvFor(processEnv, undefined, HOME), 'x').CLAUDE_CONFIG_DIR).toBeUndefined();
  });
});

describe('otherHookConfigDirs', () => {
  it('lists the launch-time dir only when the primary dir moved away from it', () => {
    expect(otherHookConfigDirs(join(HOME, '.claude'), join(HOME, '.claude'))).toEqual([]);
    expect(otherHookConfigDirs(join(HOME, '.claude-work'), join(HOME, '.claude'))).toEqual([join(HOME, '.claude')]);
  });
});

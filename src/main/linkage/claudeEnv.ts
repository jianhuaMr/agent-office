/**
 * The environment Claude Code runs in, as far as the office decides it: which config dir
 * (CLAUDE_CONFIG_DIR) precise mode writes into and which one dispatched sessions use. Pure, so
 * the rule "hooks, watching and dispatch all use the same config dir" is unit-tested.
 */
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * `$CLAUDE_CONFIG_DIR` or `~/.claude` (Windows: `%USERPROFILE%\.claude`), where the user-level
 * settings.json lives. `~`, `~/` and `~\` are expanded and a relative value is taken from the
 * home dir, exactly as core/configDirs.ts does, so the dir we write is the dir we watch.
 */
export function primaryConfigDir(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  const fromEnv = env.CLAUDE_CONFIG_DIR?.trim();
  if (!fromEnv) return join(home, '.claude');
  const expanded = fromEnv === '~' ? home : /^~[\\/]/.test(fromEnv) ? join(home, fromEnv.slice(2)) : fromEnv;
  return resolve(home, expanded);
}

/**
 * The app's environment with the CLAUDE_CONFIG_DIR adopted from the login shell (see
 * core/configDirs.ts shellConfigDirOverride), resolved to the absolute dir precise mode and the
 * watcher use — a child process would not expand a quoted `~`. Without an override: the process
 * environment unchanged.
 */
export function claudeEnvFor(processEnv: NodeJS.ProcessEnv, shellConfigDir: string | undefined, home = homedir()): NodeJS.ProcessEnv {
  if (!shellConfigDir) return processEnv;
  return { ...processEnv, CLAUDE_CONFIG_DIR: primaryConfigDir({ CLAUDE_CONFIG_DIR: shellConfigDir }, home) };
}

/**
 * Base environment of a session the office dispatches (the SDK's Claude Code child): built from
 * the same environment hooks and watching use, so the child reads the settings.json precise mode
 * wrote, logs in with the same account dir and writes its transcript where "continue in
 * terminal" (a login shell with the same CLAUDE_CONFIG_DIR) looks for it.
 */
export function dispatchBaseEnv(claudeEnv: NodeJS.ProcessEnv, clientApp: string): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = { ...claudeEnv, CLAUDE_AGENT_SDK_CLIENT_APP: clientApp };
  delete base.ELECTRON_RUN_AS_NODE;
  return base;
}

/**
 * Config dirs other than the primary one where precise mode may have been installed before: the
 * dir the app's own environment points at (`~/.claude` from Finder / the Dock) once the primary
 * dir follows a login-shell CLAUDE_CONFIG_DIR. Status and uninstall look there for entries of
 * ours; install never writes there.
 */
export function otherHookConfigDirs(primary: string, launchPrimary: string): string[] {
  return primary === launchPrimary ? [] : [launchPrimary];
}

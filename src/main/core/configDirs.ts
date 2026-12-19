/**
 * Resolve the Claude Code config dirs to watch:
 *   1. $CLAUDE_CONFIG_DIR (if set)   — listed first: it is the one the CLI uses
 *   2. ~/.claude                     — skipped in E2E mode (see `watchesHomeDir`)
 *   3. settings.extraConfigDirs
 * Paths are absolute (`~` expanded), deduped (case-insensitively on win32).
 */
import { stat } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

export interface ConfigDirEntry {
  path: string;
  exists: boolean;
  /** where it came from */
  origin: 'env' | 'home' | 'extra';
}

export interface ResolveConfigDirsOptions {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  extra?: readonly string[];
  platform?: NodeJS.Platform | string;
  /** include ~/.claude (default true; core passes `watchesHomeDir(env)`) */
  includeHome?: boolean;
}

/**
 * E2E isolation: with AGENT_OFFICE_E2E=1 only $CLAUDE_CONFIG_DIR and the extra dirs are
 * watched — never the real ~/.claude of the machine running the tests — unless
 * AGENT_OFFICE_E2E_REAL_HOME=1 opts back in.
 */
export function watchesHomeDir(env: NodeJS.ProcessEnv): boolean {
  return env.AGENT_OFFICE_E2E !== '1' || env.AGENT_OFFICE_E2E_REAL_HOME === '1';
}

function expandHome(p: string, home: string): string {
  if (p === '~') return home;
  if (p.startsWith('~/') || p.startsWith('~\\')) return join(home, p.slice(2));
  return p;
}

function normalizeDir(p: string, home: string): string | undefined {
  const raw = p.trim();
  if (!raw) return undefined;
  const expanded = expandHome(raw, home);
  let abs = isAbsolute(expanded) ? resolve(expanded) : resolve(home, expanded);
  // strip trailing separators (but keep roots like "/" or "C:\")
  while (abs.length > 1 && /[\\/]$/.test(abs) && !/^[A-Za-z]:[\\/]$/.test(abs)) abs = abs.slice(0, -1);
  return abs;
}

/** Ordered, deduped list of config dirs (existence checked synchronously; small list). */
export function resolveConfigDirs(opts: ResolveConfigDirsOptions = {}): ConfigDirEntry[] {
  const env = opts.env ?? process.env;
  const home = opts.homeDir ?? homedir();
  const platform = opts.platform ?? process.platform;
  const keyOf = (p: string): string => (platform === 'win32' ? p.toLowerCase() : p);
  const seen = new Set<string>();
  const out: ConfigDirEntry[] = [];
  const add = (p: string | undefined, origin: ConfigDirEntry['origin']): void => {
    if (!p) return;
    const abs = normalizeDir(p, home);
    if (!abs) return;
    const key = keyOf(abs);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ path: abs, exists: dirExistsSync(abs), origin });
  };
  const envDir = env.CLAUDE_CONFIG_DIR;
  if (typeof envDir === 'string' && envDir.trim()) add(envDir, 'env');
  if (opts.includeHome !== false) add(join(home, '.claude'), 'home');
  for (const d of opts.extra ?? []) if (typeof d === 'string') add(d, 'extra');
  return out;
}

function dirExistsSync(p: string): boolean {
  try {
    return existsSync(p) && statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Async existence check (for refreshing cached info off the hot path). */
export async function dirExists(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The CLAUDE_CONFIG_DIR to adopt from the user's login shell, or undefined to keep what the app
 * started with. macOS only: an app started from Finder / the Dock gets launchd's environment,
 * not the exports of ~/.zshrc / ~/.zprofile, so it would watch (and install precise mode into)
 * ~/.claude while the user's Claude Code uses another dir. A value the app was started with
 * (from a terminal: `open -a`, `npm run dev`) wins: it is what that launch asked for. Other
 * platforms keep today's behaviour. Extra dirs from settings are added as before either way.
 */
export function shellConfigDirOverride(opts: {
  platform: NodeJS.Platform | string;
  processEnv: NodeJS.ProcessEnv;
  shellValue: string | undefined;
}): string | undefined {
  if (opts.platform !== 'darwin') return undefined;
  if (opts.processEnv.CLAUDE_CONFIG_DIR?.trim()) return undefined;
  const v = opts.shellValue?.trim();
  return v ? v : undefined;
}

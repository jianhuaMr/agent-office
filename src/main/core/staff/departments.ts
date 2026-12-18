/**
 * (WP12) Department keys (docs/OFFICE.md §1.2): a department is a project. Its key is the nearest
 * ancestor of the session cwd that contains `.git` (a directory, or a file for worktrees and
 * submodules), never the home directory itself and never above it; without one, the cwd. So the
 * sub-folders of one repository are one department.
 *
 * Sessions in the home directory itself, Desktop, Downloads or a temp directory (and below) are
 * "temporary": they all share ONE department, the temporary project group (`TEMP_PROJECT_KEY`,
 * area 4) — not one department per folder.
 *
 * Pure: the `.git` probe is injected (store.ts does the I/O).
 */
import nodePath from 'node:path';

export interface DepartmentKeyEnv {
  homeDir: string;
  /** system temp directories (os.tmpdir(), /tmp, …) */
  tmpDirs: readonly string[];
  platform: NodeJS.Platform;
}

export interface DepartmentKey {
  /** normalized root (win32: lower-case, backslashes; no trailing separator) */
  projectKey: string;
  /** the root as found (original case) */
  root: string;
  /** basename of the root: the default department name (never translated, never invented) */
  folderName: string;
  temporary: boolean;
  /**
   * a `.git` probe on the way could not answer (no permission, timed out): the key is a guess.
   * It must not be cached or persisted; the folder is looked at again later.
   */
  uncertain?: true;
}

/**
 * What a `.git` probe found: true = there, false = not there, 'unknown' = it could not be checked
 * (permission denied — e.g. a macOS privacy-protected folder — or no answer in time).
 */
export type GitProbe = boolean | 'unknown';

/** the project key of the one shared temporary project group */
export const TEMP_PROJECT_KEY = 'temporary';

/** names of the Desktop / Downloads folders under home (English and common localized ones) */
const TEMP_HOME_FOLDERS = ['Desktop', 'Downloads', '桌面', '下载', '下載'];

function pathFor(platform: NodeJS.Platform): typeof nodePath.posix {
  return platform === 'win32' ? nodePath.win32 : nodePath.posix;
}

/** Trim trailing separators (keeping a root); win32: backslashes, lower-case. */
export function normalizeDir(p: string, platform: NodeJS.Platform): string {
  let c = p.trim();
  while (c.length > 1 && /[\\/]$/.test(c) && !/^[A-Za-z]:[\\/]$/.test(c)) c = c.slice(0, -1);
  return platform === 'win32' ? c.replace(/\//g, '\\').toLowerCase() : c;
}

/** `child` is `parent` or inside it (both normalized). */
function within(child: string, parent: string, platform: NodeJS.Platform): boolean {
  if (!parent) return false;
  if (child === parent) return true;
  const sep = platform === 'win32' ? '\\' : '/';
  return child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
}

/** home itself, Desktop / Downloads (and below), temp directories (and below) unless home is inside one */
export function isTemporaryDir(cwd: string, env: DepartmentKeyEnv): boolean {
  const c = normalizeDir(cwd, env.platform);
  const home = env.homeDir ? normalizeDir(env.homeDir, env.platform) : '';
  if (home && c === home) return true;
  const path = pathFor(env.platform);
  for (const f of TEMP_HOME_FOLDERS) {
    if (home && within(c, normalizeDir(path.join(env.homeDir, f), env.platform), env.platform)) return true;
  }
  for (const t of env.tmpDirs) {
    if (!t) continue;
    const tn = normalizeDir(t, env.platform);
    // a temp directory that holds the home directory (sandboxed / throw-away accounts) would make
    // every project temporary: then only home itself, Desktop and Downloads count
    if (home && within(home, tn, env.platform)) continue;
    if (within(c, tn, env.platform)) return true;
  }
  return false;
}

/**
 * The system temp directories for `DepartmentKeyEnv.tmpDirs`: `os.tmpdir()` and, outside Windows,
 * `/tmp`, `/var/tmp`, `/private/tmp`. On macOS also the real path of `os.tmpdir()` and
 * `/private/var/tmp`: `$TMPDIR` is `/var/folders/…/T`, but `/var` is a link to `/private/var`, and
 * a process working there reports its cwd as `/private/var/folders/…/T/…` (getcwd returns the
 * real path). The I/O is injected: `realpath` is only called on darwin, and may throw.
 */
export function systemTempDirs(opts: {
  platform: NodeJS.Platform;
  tmpdir: () => string;
  realpath?: (p: string) => string;
}): string[] {
  const out = new Set<string>();
  let tmp = '';
  try {
    tmp = opts.tmpdir();
  } catch {
    tmp = '';
  }
  if (tmp) out.add(tmp);
  if (opts.platform !== 'win32') for (const d of ['/tmp', '/var/tmp', '/private/tmp']) out.add(d);
  if (opts.platform === 'darwin') {
    out.add('/private/var/tmp');
    if (tmp && opts.realpath) {
      try {
        const real = opts.realpath(tmp);
        if (real) out.add(real);
      } catch {
        /* no real path: the configured one stays */
      }
    }
  }
  return [...out];
}

function folderOf(p: string, platform: NodeJS.Platform): string {
  const base = pathFor(platform).basename(p);
  return base || p;
}

/**
 * The department key of `cwd`: walk up to the nearest directory containing `.git`, stopping
 * before the home directory (and at the file system root); the cwd itself when none is found.
 * A probe that cannot answer ('unknown') stops the walk (the folders above are usually just as
 * unreachable, and each blocked probe holds a thread): the result is the cwd, marked `uncertain`.
 */
export async function findDepartmentKey(
  cwd: string,
  env: DepartmentKeyEnv,
  hasGitEntry: (dir: string) => Promise<GitProbe>
): Promise<DepartmentKey> {
  const path = pathFor(env.platform);
  const start = trimDir(cwd);
  // temporary whatever the walk finds: no file system access at all (on macOS the first access
  // to Desktop / Downloads raises a permission prompt)
  if (isTemporaryDir(start, env)) return temporaryKey(env, start);
  const home = env.homeDir ? normalizeDir(env.homeDir, env.platform) : '';
  let root = start;
  let uncertain = false;
  if (path.isAbsolute(start)) {
    let dir = start;
    for (let depth = 0; depth < 64; depth++) {
      const key = normalizeDir(dir, env.platform);
      if (home && key === home) break; // never the home directory itself, never above it
      let git: GitProbe = false;
      try {
        git = await hasGitEntry(dir);
      } catch {
        git = false;
      }
      if (git === 'unknown') {
        uncertain = true;
        root = start;
        break;
      }
      if (git) {
        root = dir;
        break;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  if (isTemporaryDir(root, env)) return temporaryKey(env, root);
  return {
    projectKey: normalizeDir(root, env.platform),
    root,
    folderName: folderOf(root, env.platform),
    temporary: false,
    ...(uncertain ? { uncertain: true as const } : {})
  };
}

function temporaryKey(env: DepartmentKeyEnv, root: string): DepartmentKey {
  return { projectKey: TEMP_PROJECT_KEY, root: env.homeDir || root, folderName: TEMP_PROJECT_KEY, temporary: true };
}

function trimDir(p: string): string {
  let c = p.trim();
  while (c.length > 1 && /[\\/]$/.test(c) && !/^[A-Za-z]:[\\/]$/.test(c)) c = c.slice(0, -1);
  return c;
}

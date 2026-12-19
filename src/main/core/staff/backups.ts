/**
 * File names and housekeeping decisions around `staff.json` (temp files, rolling backups, damaged
 * files kept for diagnosis). PURE: no fs — store.ts does the I/O.
 *
 *   staff.json                       the file
 *   staff.json.tmp-<pid>-<rand>      a write in progress (temp file, then rename)
 *   staff.json.bak-1 … bak-N         the last N good copies, newest first
 *   staff.json.bak-<n>.tmp-…         a backup being written
 *   staff.json.bad-<UTC stamp>       a damaged file kept aside (newest few only)
 */

/** temp files of `base` (`staff.json`) left behind by a write that never finished (crash, power loss) */
export function staleTempFiles(names: readonly string[], base: string): string[] {
  const bak = new RegExp(`^${escapeRe(base)}\\.bak-\\d+\\.tmp-`);
  return names.filter((n) => n.startsWith(`${base}.tmp-`) || bak.test(n));
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** good copies kept (`staff.json.bak-1` newest … `bak-3` oldest) */
export const STAFF_BACKUP_COUNT = 3;
/**
 * A new backup generation at most this often (checked at each save, against the newest backup's
 * time): the saves of one busy hour do not push every older copy out, so the copies span hours,
 * while a damaged file costs at most about this much of the latest changes.
 */
export const STAFF_BACKUP_INTERVAL_MS = 3_600_000;
/** a file larger than this is not copied into the backups (the staff file is a few KB; bounds the disk use) */
export const STAFF_BACKUP_MAX_BYTES = 8 * 1024 * 1024;
/** damaged files kept aside for diagnosis (`staff.json.bad-<stamp>`), newest first */
export const STAFF_BAD_KEEP = 3;

export function backupFileName(filePath: string, n: number): string {
  return `${filePath}.bak-${n}`;
}

/** the backups, newest first (the order recovery tries them in) */
export function backupFileNames(filePath: string, count: number): string[] {
  return Array.from({ length: Math.max(0, count) }, (_, i) => backupFileName(filePath, i + 1));
}

/** renames that free `bak-1` for a new copy: bak-(N-1) → bak-N, …, bak-1 → bak-2 (the oldest is replaced) */
export function backupShiftPlan(filePath: string, count: number): [from: string, to: string][] {
  const plan: [string, string][] = [];
  for (let n = count - 1; n >= 1; n--) plan.push([backupFileName(filePath, n), backupFileName(filePath, n + 1)]);
  return plan;
}

/**
 * Is a new backup generation due? Yes when there is none yet, when the interval has passed, or when
 * the clock went back past the newest backup (otherwise no backup would be made until it caught up).
 */
export function backupDue(lastBackupAt: number | undefined, now: number, intervalMs: number): boolean {
  return lastBackupAt === undefined || intervalMs <= 0 || now < lastBackupAt || now - lastBackupAt >= intervalMs;
}

/**
 * Only a file that parsed and validated completely goes into the backups: a damaged one (`report`
 * undefined) or one with entries that had to be left out (`dropped > 0`) would push a better copy
 * out. Oversized files are not copied either.
 */
export function keepAsBackup(report: { dropped: number } | undefined, bytes: number, maxBytes = STAFF_BACKUP_MAX_BYTES): boolean {
  return !!report && report.dropped === 0 && bytes <= maxBytes;
}

/** damaged files beyond the newest `keep` (the UTC stamps sort chronologically) */
export function badFilesToPrune(names: readonly string[], base: string, keep = STAFF_BAD_KEEP): string[] {
  return names
    .filter((n) => n.startsWith(`${base}.bad-`))
    .sort()
    .reverse()
    .slice(Math.max(0, keep));
}

/**
 * Recovery order: the first candidate (newest first) whose content parses as a staff file; a
 * missing or unreadable one (`content` undefined) or a damaged one is skipped.
 */
export function pickBackup<T>(candidates: readonly { name: string; content: string | undefined }[], parse: (content: string) => T | undefined): { name: string; parsed: T } | undefined {
  for (const c of candidates) {
    if (c.content === undefined) continue;
    const parsed = parse(c.content);
    if (parsed !== undefined) return { name: c.name, parsed };
  }
  return undefined;
}

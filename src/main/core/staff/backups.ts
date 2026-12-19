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

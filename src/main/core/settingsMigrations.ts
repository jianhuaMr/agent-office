/**
 * settings.json schema versions and one-time migrations (pure, no I/O).
 *
 * The file carries `schemaVersion` next to the settings (it is not part of the `Settings` type:
 * it describes the file, not a preference). A file without it is version 0 (every release up to
 * 0.2.1). On load the store applies, in order, every migration whose `to` is above the file's
 * version, then sanitizes; the next write stamps the new version, so each migration runs once.
 * A file from a newer release (version above ours) is not migrated and keeps its number.
 *
 * Older releases ignore unknown keys (`sanitizeSettings` builds a fresh object), so they read a
 * file written here and drop `schemaVersion` on their next write; coming back up then runs the
 * migrations again, which is why each one only rewrites a value the old default produced.
 */

import { defaultDndSettings, defaultMeSettings } from '@shared/me';

export const SETTINGS_SCHEMA_KEY = 'schemaVersion';

export interface SettingsMigration {
  /** the schema version this migration produces */
  to: number;
  /** what it changes (for the log) */
  what: string;
  apply(raw: Record<string, unknown>): Record<string, unknown>;
}

export const SETTINGS_MIGRATIONS: readonly SettingsMigration[] = [
  {
    // v0.3.0: demo mode is off by default. 'auto' was the old default and acted out invented
    // people (one "waiting for your approval", one "delivering a file") whenever no real
    // session was present — false state on screen. A stored 'auto' is the old default, so it
    // becomes 'off'; an explicit 'on' is kept. The demo stays one click away (empty office,
    // onboarding, Settings → Office).
    to: 1,
    what: "demoMode 'auto' -> 'off'",
    apply: (raw) => (raw.demoMode === 'auto' ? { ...raw, demoMode: 'off' } : raw)
  },
  {
    // v0.3.0: the office no longer starts sessions, so the dispatch dialog's remembered choices
    // (`dispatch`: model, permission mode, recent folders, role) have nothing left to configure.
    // Dropped from the file. 0.2.1 fills a missing `dispatch` with its defaults, so a downgrade
    // still loads the file.
    to: 2,
    what: 'drop dispatch settings',
    apply: (raw) => {
      if (!('dispatch' in raw)) return raw;
      const { dispatch: _dropped, ...rest } = raw;
      return rest;
    }
  },
  {
    // v0.3.0: "me" (Settings → 我: name tag, look, presence on/off) and do-not-disturb (a timed
    // one turned on by hand, the daily schedule) are new. The file gets them written out at their
    // defaults, so every file at this version carries both: a later release can tell "absent
    // because older" from "removed". Values already there (a file that went down to an older
    // release and came back keeps nothing of them: older releases drop unknown keys) are kept.
    // A downgrade still loads the file: 0.2.1 ignores both keys.
    to: 3,
    what: 'add me + do-not-disturb settings',
    apply: (raw) => ({ ...raw, me: raw.me ?? defaultMeSettings(), dnd: raw.dnd ?? defaultDndSettings() })
  }
];

export const SETTINGS_SCHEMA_VERSION = SETTINGS_MIGRATIONS.reduce((v, m) => Math.max(v, m.to), 0);

/** The schema version recorded in a parsed settings file (0 when absent or invalid). */
export function schemaVersionOf(raw: unknown): number {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 0;
  const v = (raw as Record<string, unknown>)[SETTINGS_SCHEMA_KEY];
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1_000_000 ? v : 0;
}

export interface MigrationResult {
  /** the migrated raw object (unknown keys kept; `sanitizeSettings` drops them) */
  value: unknown;
  /** version found in the file */
  from: number;
  /** version to write back: ours, or the file's when it is newer */
  version: number;
  /** migrations that ran, in order */
  applied: SettingsMigration[];
}

export function migrateSettings(raw: unknown, migrations: readonly SettingsMigration[] = SETTINGS_MIGRATIONS): MigrationResult {
  const from = schemaVersionOf(raw);
  const target = migrations.reduce((v, m) => Math.max(v, m.to), 0);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { value: raw, from, version: Math.max(from, target), applied: [] };
  let value = raw as Record<string, unknown>;
  const applied: SettingsMigration[] = [];
  for (const m of [...migrations].sort((a, b) => a.to - b.to)) {
    if (m.to <= from) continue;
    value = m.apply(value);
    applied.push(m);
  }
  return { value, from, version: Math.max(from, target), applied };
}

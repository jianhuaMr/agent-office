/**
 * (WP12) The persisted staff directory: `<userData>/staff.json` (docs/OFFICE.md §1.2–1.3, §3.4).
 *
 * The file holds more than the wire `StaffDirectory`: both generated names (zh-CN / en), the set
 * of local work days, the session → person bindings, and per session the end time of the last
 * turn already counted (so a history replay never counts a turn twice). `toDirectory` (logic.ts)
 * turns it into what the windows receive.
 *
 * PURE TS: parsing / sanitizing only. I/O lives in store.ts.
 */
import { DEPARTMENT_THEMES, sanitizeAppearance, type AppearanceOverride, type DeliveryRecord, type DepartmentTheme } from '@shared/staff';
import { deliveryKindOf, type DeliveryItem, type DeliveryKind } from '@shared/delivery';
import type { Locale } from '@shared/types';

export const STAFF_FILE = 'staff.json';
export const STAFF_FILE_VERSION = 1;

export interface StoredDepartment {
  id: string;
  /** the user's name for it (absent: the folder name) */
  customName?: string;
  folderName: string;
  /** normalized project root (the department key) */
  projectKey: string;
  /** the project root as found on disk */
  cwd: string;
  theme: DepartmentTheme;
  themeSource: 'auto' | 'user';
  area?: number;
  pinned: boolean;
  temporary: boolean;
  createdAt: number;
  lastActiveAt: number;
}

export interface StoredStaff {
  id: string;
  departmentId: string;
  kind: 'staff' | 'intern';
  internType?: string;
  slot: number;
  /** generated at hiring time in both languages: switching the language keeps the person */
  names: Record<Locale, string>;
  /** the user's name (used in both languages) */
  customName?: string;
  /** the user's title (absent: automatic) */
  title?: string;
  seed: number;
  appearance?: AppearanceOverride;
  hiredAt: number;
  /** distinct local dates with activity (YYYY-MM-DD, ascending) */
  days: string[];
  tasksDone: number;
  kindCounts: Partial<Record<DeliveryKind, number>>;
  /** newest first, <= RECENT_MAX */
  recent: DeliveryRecord[];
  lastWorkedAt?: number;
}

export interface StaffBinding {
  staffId: string;
  /** last time the binding was used (pruning) */
  at: number;
}

export interface StaffFile {
  version: typeof STAFF_FILE_VERSION;
  /** "记录始于": nothing earlier is counted (no backfill) */
  recordingSince: number;
  departments: StoredDepartment[];
  staff: StoredStaff[];
  /** AgentId -> person (main sessions and subagents) */
  bindings: Record<string, StaffBinding>;
  /**
   * AgentId -> end time (epoch ms) of the last turn counted into the person's stats. Kept as long
   * as the session's binding; dropped only together with it, folded into `countedFloor`.
   */
  counted: Record<string, number>;
  /**
   * The newest mark ever forgotten: a session without its own mark (its binding was pruned, or it
   * is new) counts only turns that end after this — a replayed or resumed old transcript can
   * never count its turns twice.
   */
  countedFloor?: number;
  /** cwd -> project key, so a known folder binds synchronously (no flash of a wrong name) */
  cwdKeys: Record<string, string>;
}

export const RECENT_MAX = 10;
export const SUMMARY_MAX = 200;
export const NAME_MAX = 40;
export const TITLE_MAX = 40;
const ID_MAX = 512;
const PATH_MAX = 4096;
const TYPE_MAX = 80;
const KINDS: readonly DeliveryKind[] = ['sheet', 'doc', 'slides', 'image', 'code', 'note'];

export function emptyStaffFile(now: number): StaffFile {
  return { version: STAFF_FILE_VERSION, recordingSince: now, departments: [], staff: [], bindings: {}, counted: {}, cwdKeys: {} };
}

/* ------------------------------------------------------------------ sanitizing */

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function time(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;
}
function count(v: unknown): number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0;
}
function text(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t && t.length <= max ? t : undefined;
}

/** Length in code points: names and titles are measured like this everywhere (edit and load). */
export function codePoints(s: string): number {
  return [...s].length;
}

/** A name / title: at most `max` code points (as staff:edit validates it), else dropped. */
function label(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t && codePoints(t) <= max ? t : undefined;
}

function sanitizeItems(v: unknown): DeliveryItem[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: DeliveryItem[] = [];
  for (const i of v.slice(0, 20)) {
    if (!isObj(i)) continue;
    const path = text(i.path, PATH_MAX);
    if (!path) continue;
    const name = text(i.name, PATH_MAX) ?? path.split(/[\\/]/).pop() ?? path;
    out.push({ path, name, kind: deliveryKindOf(path) });
  }
  return out.length ? out : undefined;
}

function sanitizeRecord(v: unknown): DeliveryRecord | undefined {
  if (!isObj(v)) return undefined;
  const at = time(v.at);
  if (at === undefined || !KINDS.includes(v.kind as DeliveryKind)) return undefined;
  const r: DeliveryRecord = { at, kind: v.kind as DeliveryKind };
  const summary = text(v.summary, SUMMARY_MAX);
  if (summary) r.summary = summary;
  const items = sanitizeItems(v.items);
  if (items) r.items = items;
  return r;
}

function sanitizeDepartment(v: unknown): StoredDepartment | undefined {
  if (!isObj(v)) return undefined;
  const id = text(v.id, ID_MAX);
  const projectKey = text(v.projectKey, PATH_MAX);
  if (!id || !projectKey) return undefined;
  const theme = DEPARTMENT_THEMES.includes(v.theme as DepartmentTheme) ? (v.theme as DepartmentTheme) : 'general';
  const createdAt = time(v.createdAt) ?? Date.now();
  const d: StoredDepartment = {
    id,
    folderName: text(v.folderName, PATH_MAX) ?? projectKey.split(/[\\/]/).filter(Boolean).pop() ?? projectKey,
    projectKey,
    cwd: text(v.cwd, PATH_MAX) ?? projectKey,
    theme,
    themeSource: v.themeSource === 'user' ? 'user' : 'auto',
    pinned: v.pinned === true,
    temporary: v.temporary === true,
    createdAt,
    lastActiveAt: time(v.lastActiveAt) ?? createdAt
  };
  const customName = label(v.customName, NAME_MAX);
  if (customName) d.customName = customName;
  if (typeof v.area === 'number' && Number.isInteger(v.area) && v.area >= 0 && v.area <= 4) d.area = v.area;
  return d;
}

function sanitizeStaff(v: unknown, deptIds: ReadonlySet<string>): StoredStaff | undefined {
  if (!isObj(v)) return undefined;
  const id = text(v.id, ID_MAX);
  const departmentId = text(v.departmentId, ID_MAX);
  if (!id || !departmentId || !deptIds.has(departmentId)) return undefined;
  const names = isObj(v.names) ? v.names : {};
  const zh = label(names['zh-CN'], NAME_MAX);
  const en = label(names.en, NAME_MAX);
  if (!zh || !en) return undefined;
  const kind = v.kind === 'intern' ? 'intern' : 'staff';
  const s: StoredStaff = {
    id,
    departmentId,
    kind,
    slot: count(v.slot),
    names: { 'zh-CN': zh, en },
    seed: typeof v.seed === 'number' && Number.isFinite(v.seed) ? v.seed >>> 0 : 0,
    hiredAt: time(v.hiredAt) ?? Date.now(),
    days: Array.isArray(v.days)
      ? [...new Set(v.days.filter((d): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort()
      : [],
    tasksDone: count(v.tasksDone),
    kindCounts: {},
    recent: Array.isArray(v.recent) ? v.recent.map(sanitizeRecord).filter((r): r is DeliveryRecord => !!r).slice(0, RECENT_MAX) : []
  };
  if (kind === 'intern') s.internType = text(v.internType, TYPE_MAX) ?? 'general-purpose';
  const customName = label(v.customName, NAME_MAX);
  if (customName) s.customName = customName;
  const title = label(v.title, TITLE_MAX);
  if (title) s.title = title;
  const appearance = sanitizeAppearance(v.appearance);
  if (appearance) s.appearance = appearance;
  if (isObj(v.kindCounts)) {
    for (const k of KINDS) {
      const n = count(v.kindCounts[k]);
      if (n > 0) s.kindCounts[k] = n;
    }
  }
  const lw = time(v.lastWorkedAt);
  if (lw !== undefined) s.lastWorkedAt = lw;
  return s;
}

/**
 * Parse `staff.json`. `undefined` when the content is not a usable file at all (not JSON, wrong
 * version, no recordingSince) — the store then restores a backup (or starts fresh). Individual bad
 * entries are dropped, the rest is kept.
 */
export function parseStaffFile(content: string): StaffFile | undefined {
  return parseStaffFileReport(content)?.file;
}

/**
 * `parseStaffFile` plus how many entries were damaged and left out (a department, a person, a
 * binding, a counted mark or a folder key that did not validate, or a whole section of the wrong
 * type). Every entry is validated on its own: one damaged record never takes the valid ones with
 * it. A person whose department is gone is left out too (nowhere to sit).
 */
export function parseStaffFileReport(content: string): { file: StaffFile; dropped: number } | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch {
    return undefined;
  }
  if (!isObj(raw) || raw.version !== STAFF_FILE_VERSION) return undefined;
  const recordingSince = time(raw.recordingSince);
  if (recordingSince === undefined) return undefined;
  const file = emptyStaffFile(recordingSince);
  let dropped = 0;
  /** the entries of an array section; a section that is there but not an array counts as one damaged entry */
  const list = (v: unknown): unknown[] => {
    if (Array.isArray(v)) return v;
    if (v !== undefined) dropped++;
    return [];
  };
  /** the same for a map section */
  const map = (v: unknown): [string, unknown][] => {
    if (isObj(v)) return Object.entries(v);
    if (v !== undefined) dropped++;
    return [];
  };
  const seenDept = new Set<string>();
  for (const d of list(raw.departments)) {
    const dep = sanitizeDepartment(d);
    if (dep && !seenDept.has(dep.id)) {
      seenDept.add(dep.id);
      file.departments.push(dep);
    } else dropped++;
  }
  // one department per area (a hand-edited file may say otherwise)
  const areaTaken = new Set<number>();
  for (const d of file.departments) {
    if (d.area === undefined || d.area === 4) continue;
    if (areaTaken.has(d.area)) delete d.area;
    else areaTaken.add(d.area);
  }
  const seenStaff = new Set<string>();
  for (const s of list(raw.staff)) {
    const st = sanitizeStaff(s, seenDept);
    if (st && !seenStaff.has(st.id)) {
      seenStaff.add(st.id);
      file.staff.push(st);
    } else dropped++;
  }
  for (const [k, b] of map(raw.bindings)) {
    const staffId = isObj(b) ? text(b.staffId, ID_MAX) : undefined;
    const at = isObj(b) ? time(b.at) : undefined;
    if (k.length <= ID_MAX && staffId && at !== undefined && seenStaff.has(staffId)) file.bindings[k] = { staffId, at };
    else dropped++;
  }
  for (const [k, at] of map(raw.counted)) {
    const t = time(at);
    if (k.length <= ID_MAX && t !== undefined) file.counted[k] = t;
    else dropped++;
  }
  const floor = time(raw.countedFloor);
  if (floor !== undefined) file.countedFloor = floor;
  for (const [k, key] of map(raw.cwdKeys)) {
    const t = text(key, PATH_MAX);
    if (k.length <= PATH_MAX && t) file.cwdKeys[k] = t;
    else dropped++;
  }
  return { file, dropped };
}

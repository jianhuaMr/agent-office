/**
 * (WP12) Staff and departments: the pure rules (docs/OFFICE.md §1.2–1.3, §3.4). Every function
 * here works on a `StaffFile` in memory, without I/O or clocks of its own (time is passed in), so
 * the rules are unit-tested directly. The service (service.ts) decides when to call them; the
 * store (store.ts) persists the result.
 *
 * - Binding: a session keeps the person it was bound to before (unless that person is busy with
 *   another session right now); otherwise the free person with the smallest seat number in its
 *   department; otherwise a new hire (seat = max + 1). Interns: per (department, subagent type),
 *   the smallest free intern seat.
 * - Names: hired with a zh-CN and an en name; all names unique across the whole directory.
 * - Stats: only events at or after `recordingSince`; a turn counts once per session (`counted`).
 * - Areas: the first free permanent area on first activity; full → the temporary group; an area
 *   unused for 14 days (and not pinned) is given to a new department when needed.
 */
import { autoTheme, autoTitle, DEPARTMENT_THEMES, PERMANENT_AREAS, sanitizeAppearance, TEMP_AREA, traitsOf } from '@shared/staff';
import type { DeliveryRecord, DepartmentInfo, DepartmentTheme, StaffDirectory, StaffInfo } from '@shared/staff';
import type { DeliveryItem, DeliveryKind } from '@shared/delivery';
import type { DepartmentPatch, StaffPatch } from '@shared/ipc';
import type { AgentId, Locale } from '@shared/types';
import { EN_NAMES, hash32, uniqueDisplayName, ZH_NAMES } from '../model/names';
import { TEMP_PROJECT_KEY, type DepartmentKey } from './departments';
import { codePoints, NAME_MAX, RECENT_MAX, SUMMARY_MAX, TITLE_MAX, type StaffFile, type StoredDepartment, type StoredStaff } from './file';

export const DAY_MS = 86_400_000;
/** an area unused this long (and not pinned) may be given to a new department */
export const AREA_IDLE_MS = 14 * DAY_MS;
/** session → person bindings unused this long are forgotten */
export const BINDING_TTL_MS = 90 * DAY_MS;
/**
 * The "counted up to" mark of a session: its own, else the floor of forgotten marks. A turn
 * counts only when it ends after this (and at or after `recordingSince`).
 */
export function countedMark(file: StaffFile, agentId: AgentId): number | undefined {
  return file.counted[agentId] ?? file.countedFloor;
}

/** would a turn of `agentId` ending at `endedAt` be counted now? */
export function turnCountable(file: StaffFile, agentId: AgentId, endedAt: number): boolean {
  if (!Number.isFinite(endedAt) || endedAt < file.recordingSince) return false;
  const mark = countedMark(file, agentId);
  return mark === undefined || endedAt > mark;
}
export const MAX_BINDINGS = 5000;
const LOCALES: readonly Locale[] = ['zh-CN', 'en'];

/** Local calendar date of `at` (YYYY-MM-DD): the unit of "worked N days". */
export function localDayKey(at: number): string {
  const d = new Date(at);
  const m = d.getMonth() + 1;
  const day = d.getDate();
  return `${d.getFullYear()}-${m < 10 ? '0' : ''}${m}-${day < 10 ? '0' : ''}${day}`;
}

/* ------------------------------------------------------------------ departments */

/** the default name of the shared temporary project group */
export const TEMP_DEPARTMENT_NAME: Record<Locale, string> = { 'zh-CN': '临时项目组', en: 'Temporary projects' };

export function isSharedTemporary(d: Pick<StoredDepartment, 'projectKey'>): boolean {
  return d.projectKey === TEMP_PROJECT_KEY;
}

export function departmentName(d: StoredDepartment, locale: Locale = 'zh-CN'): string {
  return d.customName ?? (isSharedTemporary(d) ? TEMP_DEPARTMENT_NAME[locale] : d.folderName);
}

export function findDepartment(file: StaffFile, id: string): StoredDepartment | undefined {
  return file.departments.find((d) => d.id === id);
}

export function departmentByKey(file: StaffFile, projectKey: string): StoredDepartment | undefined {
  return file.departments.find((d) => d.projectKey === projectKey);
}

/** Sum of the kind counts of everyone in a department (the auto theme's second input). */
export function departmentKindCounts(file: StaffFile, deptId: string): Partial<Record<DeliveryKind, number>> {
  const sum: Partial<Record<DeliveryKind, number>> = {};
  for (const s of file.staff) {
    if (s.departmentId !== deptId) continue;
    for (const [k, n] of Object.entries(s.kindCounts) as [DeliveryKind, number][]) sum[k] = (sum[k] ?? 0) + n;
  }
  return sum;
}

/** Re-guess an automatic theme (call when the name or the kind counts changed). */
export function refreshAutoTheme(file: StaffFile, d: StoredDepartment): boolean {
  if (d.themeSource !== 'auto') return false;
  const t = autoTheme(`${departmentName(d)} ${d.folderName}`, departmentKindCounts(file, d.id));
  if (t === d.theme) return false;
  d.theme = t;
  return true;
}

function newDepartmentId(file: StaffFile, projectKey: string): string {
  const base = projectKey === TEMP_PROJECT_KEY ? 'd-temporary' : `d-${hash32(projectKey).toString(36)}`;
  let id = base;
  for (let k = 2; file.departments.some((d) => d.id === id); k++) id = `${base}-${k}`;
  return id;
}

/** The department of a project key, created when new (no area yet: assigned on first activity). */
export function ensureDepartment(file: StaffFile, key: DepartmentKey, now: number): { dept: StoredDepartment; created: boolean } {
  // every temporary location works in the one shared temporary project group
  if (key.temporary && key.projectKey !== TEMP_PROJECT_KEY) key = { ...key, projectKey: TEMP_PROJECT_KEY, folderName: TEMP_PROJECT_KEY };
  const existing = departmentByKey(file, key.projectKey);
  if (existing) return { dept: existing, created: false };
  const dept: StoredDepartment = {
    id: newDepartmentId(file, key.projectKey),
    folderName: key.folderName,
    projectKey: key.projectKey,
    cwd: key.root,
    theme: 'general',
    themeSource: 'auto',
    pinned: false,
    temporary: key.temporary,
    createdAt: now,
    lastActiveAt: now
  };
  if (key.temporary) dept.area = TEMP_AREA;
  refreshAutoTheme(file, dept);
  file.departments.push(dept);
  return { dept, created: true };
}

/**
 * Older staff files kept one department per temporary folder. Fold them into the shared
 * temporary project group: their people move with their stats (each kind of seat renumbered after
 * the group's own), ids, names and bindings stay valid; folders map to the group. Returns true
 * when anything changed.
 */
export function foldTemporaryDepartments(file: StaffFile, homeDir: string, now: number): boolean {
  const old = file.departments.filter((d) => d.temporary && !isSharedTemporary(d)).sort((a, b) => a.createdAt - b.createdAt);
  if (old.length === 0) return false;
  const { dept: shared, created } = ensureDepartment(file, { projectKey: TEMP_PROJECT_KEY, root: homeDir, folderName: TEMP_PROJECT_KEY, temporary: true }, now);
  // the group is as old and as recently active as the folders it replaces (not "active now")
  shared.createdAt = Math.min(...(created ? [] : [shared.createdAt]), ...old.map((d) => d.createdAt));
  shared.lastActiveAt = Math.max(...(created ? [] : [shared.lastActiveAt]), ...old.map((d) => d.lastActiveAt));
  shared.area = TEMP_AREA;
  const seatKey = (s: StoredStaff): string => `${s.kind}/${s.internType ?? ''}`;
  const next = new Map<string, number>();
  for (const s of file.staff) {
    if (s.departmentId !== shared.id) continue;
    next.set(seatKey(s), Math.max(next.get(seatKey(s)) ?? 0, s.slot + 1));
  }
  const oldIds = new Set(old.map((d) => d.id));
  const oldKeys = new Set(old.map((d) => d.projectKey));
  for (const d of old) {
    const people = file.staff.filter((s) => s.departmentId === d.id).sort((a, b) => a.slot - b.slot || a.hiredAt - b.hiredAt);
    for (const s of people) {
      const slot = next.get(seatKey(s)) ?? 0;
      next.set(seatKey(s), slot + 1);
      s.departmentId = shared.id;
      s.slot = slot;
    }
  }
  file.departments = file.departments.filter((d) => !oldIds.has(d.id));
  for (const [cwd, key] of Object.entries(file.cwdKeys)) if (oldKeys.has(key)) file.cwdKeys[cwd] = TEMP_PROJECT_KEY;
  refreshAutoTheme(file, shared);
  return true;
}

function areaHolder(file: StaffFile, area: number, except?: StoredDepartment): StoredDepartment | undefined {
  return file.departments.find((d) => d !== except && d.area === area);
}

/**
 * Give a department a place when it becomes active (docs/OFFICE.md §3.4): keep a permanent area
 * it already holds; else the first free permanent area; else take the area of the department
 * idle the longest (>= 14 days, not pinned); else the temporary group. Temporary folders always
 * go to the temporary group. Returns true when anything changed.
 */
export function assignArea(file: StaffFile, d: StoredDepartment, now: number): boolean {
  if (d.temporary) {
    if (d.area === TEMP_AREA) return false;
    d.area = TEMP_AREA;
    return true;
  }
  if (d.area !== undefined && d.area < PERMANENT_AREAS) return false;
  for (let a = 0; a < PERMANENT_AREAS; a++) {
    if (!areaHolder(file, a, d)) {
      d.area = a;
      return true;
    }
  }
  let idle: StoredDepartment | undefined;
  for (const o of file.departments) {
    if (o === d || o.pinned || o.area === undefined || o.area >= PERMANENT_AREAS) continue;
    if (now - o.lastActiveAt < AREA_IDLE_MS) continue;
    if (!idle || o.lastActiveAt < idle.lastActiveAt) idle = o;
  }
  if (idle) {
    d.area = idle.area;
    delete idle.area; // keeps its people and history; placed again when it comes back
    return true;
  }
  if (d.area === TEMP_AREA) return false;
  d.area = TEMP_AREA;
  return true;
}

/* ------------------------------------------------------------------ names */

/** Every name in use in `locale` (generated and custom, present or not). */
export function takenNames(file: StaffFile, locale: Locale, except?: StoredStaff): Set<string> {
  const taken = new Set<string>();
  for (const s of file.staff) {
    if (s === except) continue;
    taken.add(s.names[locale]);
    if (s.customName) taken.add(s.customName);
  }
  return taken;
}

/** Both generated names of a new hire (deterministic for the seed key, unique in the directory). */
export function hireNames(file: StaffFile, seedKey: string, keep?: Partial<Record<Locale, string>>): Record<Locale, string> {
  const out = {} as Record<Locale, string>;
  for (const l of LOCALES) {
    const taken = takenNames(file, l);
    const given = keep?.[l];
    const fits = !!given?.trim() && codePoints(given) <= NAME_MAX;
    out[l] = given && fits && !taken.has(given) ? given : uniqueDisplayName(seedKey, l, taken);
  }
  return out;
}

/** a name from the generated pools (optionally numbered): not something the user typed */
export function isGeneratedName(name: string): boolean {
  const base = name.replace(/\s?\d+$/u, '');
  return ZH_NAMES.includes(base) || EN_NAMES.includes(base);
}

/* ------------------------------------------------------------------ staff */

export function findStaff(file: StaffFile, id: string): StoredStaff | undefined {
  return file.staff.find((s) => s.id === id);
}

function newStaffId(file: StaffFile, deptId: string, kind: string, internType: string | undefined, slot: number): string {
  const base = `s-${hash32(`${deptId}/${kind}/${internType ?? ''}/${slot}`).toString(36)}`;
  let id = base;
  for (let k = 2; file.staff.some((s) => s.id === id); k++) id = `${base}-${k}`;
  return id;
}

export interface HireSpec {
  departmentId: string;
  kind: 'staff' | 'intern';
  internType?: string;
  slot: number;
  /** generated names derive from it (the first session's AgentId) */
  seedKey: string;
  /** appearance seed (the first session's avatarSeed) */
  seed: number;
  /** keep these generated names when still free (migration: the names the user already knows) */
  names?: Partial<Record<Locale, string>>;
  customName?: string;
}

export function hireStaff(file: StaffFile, spec: HireSpec, now: number): StoredStaff {
  const s: StoredStaff = {
    id: newStaffId(file, spec.departmentId, spec.kind, spec.internType, spec.slot),
    departmentId: spec.departmentId,
    kind: spec.kind,
    slot: spec.slot,
    names: hireNames(file, spec.seedKey, spec.names),
    seed: spec.seed >>> 0,
    hiredAt: now,
    days: [],
    tasksDone: 0,
    kindCounts: {},
    recent: []
  };
  if (spec.kind === 'intern') s.internType = spec.internType ?? 'general-purpose';
  if (spec.customName) s.customName = uniqueCustomName(file, spec.customName);
  file.staff.push(s);
  return s;
}

/**
 * All names are unique (OFFICE §1.2): a custom name already used by anyone (custom or generated,
 * either language) gets a visible suffix — "小王 2", "小王 3"… — the first one keeps it as is.
 */
/** the first `max` code points (never half a surrogate pair) */
function clipName(s: string, max: number): string {
  return codePoints(s) <= max ? s : [...s].slice(0, max).join('');
}

export function uniqueCustomName(file: StaffFile, name: string): string {
  const taken = new Set<string>();
  for (const l of LOCALES) for (const n of takenNames(file, l)) taken.add(n);
  const base = clipName(name, NAME_MAX);
  if (!taken.has(base)) return base;
  for (let i = 2; i < 10_000; i++) {
    const suffix = ` ${i}`;
    const candidate = `${clipName(base, NAME_MAX - suffix.length).trimEnd()}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return base;
}

export interface BindQuery {
  agentId: AgentId;
  departmentId: string;
  kind: 'staff' | 'intern';
  /** interns: subagent_type ('general-purpose' when unknown) */
  internType?: string;
  /** the session's own avatar seed (used when hiring) */
  seed: number;
}

/**
 * Bind a session (or subagent) to a person (docs/OFFICE.md §1.2). `occupied`: people bound to
 * other sessions that are in the office at the same time. Records the binding.
 */
export function bindStaff(file: StaffFile, q: BindQuery, occupied: ReadonlySet<string>, now: number): { staff: StoredStaff; hired: boolean } {
  const type = q.kind === 'intern' ? (q.internType ?? 'general-purpose') : undefined;
  const prev = file.bindings[q.agentId];
  const known = prev ? findStaff(file, prev.staffId) : undefined;
  if (
    known &&
    !occupied.has(known.id) &&
    known.departmentId === q.departmentId &&
    known.kind === q.kind &&
    (q.kind === 'staff' || known.internType === type)
  ) {
    file.bindings[q.agentId] = { staffId: known.id, at: now };
    return { staff: known, hired: false };
  }
  const seats = file.staff
    .filter((s) => s.departmentId === q.departmentId && s.kind === q.kind && (q.kind === 'staff' || s.internType === type))
    .sort((a, b) => a.slot - b.slot);
  let staff = seats.find((s) => !occupied.has(s.id));
  let hired = false;
  if (!staff) {
    const slot = seats.length ? seats[seats.length - 1]!.slot + 1 : 0;
    staff = hireStaff(file, { departmentId: q.departmentId, kind: q.kind, ...(type ? { internType: type } : {}), slot, seedKey: q.agentId, seed: q.seed }, now);
    hired = true;
  }
  file.bindings[q.agentId] = { staffId: staff.id, at: now };
  return { staff, hired };
}

/** Who would take a new session in a department now (dispatch preview): undefined = a new hire. */
export function nextFreeStaff(file: StaffFile, departmentId: string, occupied: ReadonlySet<string>): StoredStaff | undefined {
  return file.staff
    .filter((s) => s.departmentId === departmentId && s.kind === 'staff' && !occupied.has(s.id))
    .sort((a, b) => a.slot - b.slot)[0];
}

/* ------------------------------------------------------------------ stats */

/**
 * Activity of a person at `at` (an event of a bound session): adds the local date to the work
 * days, moves "last worked" and the department's "last active". Earlier than `recordingSince`:
 * ignored (no backfill). Returns which parts changed ('day' also when a new day was added).
 */
export function recordActivity(file: StaffFile, staffId: string, at: number): { day: boolean; time: boolean } {
  const none = { day: false, time: false };
  if (!Number.isFinite(at) || at < file.recordingSince) return none;
  const s = findStaff(file, staffId);
  if (!s) return none;
  const key = localDayKey(at);
  let day = false;
  if (!s.days.includes(key)) {
    s.days.push(key);
    s.days.sort();
    day = true;
  }
  let time = false;
  if (s.lastWorkedAt === undefined || at > s.lastWorkedAt) {
    s.lastWorkedAt = at;
    time = true;
  }
  const d = findDepartment(file, s.departmentId);
  if (d && at > d.lastActiveAt) {
    d.lastActiveAt = at;
    time = true;
  }
  return { day, time };
}

export interface TurnRecord {
  /** epoch ms the turn ended */
  endedAt: number;
  kind: DeliveryKind;
  summary?: string;
  items?: DeliveryItem[];
}

/**
 * A turn of `agentId` ended normally: one more task, its kind, the recent list. Counted once per
 * session: a turn ending at or before the session's `counted` mark is not counted again (history
 * replay). Interns only count tasks (their report belongs to the parent's delivery).
 */
export function recordTurn(file: StaffFile, staffId: string, agentId: AgentId, t: TurnRecord): boolean {
  if (!turnCountable(file, agentId, t.endedAt)) return false;
  const s = findStaff(file, staffId);
  if (!s) return false;
  file.counted[agentId] = t.endedAt;
  s.tasksDone++;
  recordActivity(file, staffId, t.endedAt);
  if (s.kind === 'staff') {
    s.kindCounts[t.kind] = (s.kindCounts[t.kind] ?? 0) + 1;
    s.recent.unshift(toRecord(t));
    s.recent.sort((a, b) => b.at - a.at);
    if (s.recent.length > RECENT_MAX) s.recent.length = RECENT_MAX;
  }
  return true;
}

/**
 * The last counted turn of a session was re-verified (its reply arrived after the turn ended):
 * replace its record and move its kind count. Only the latest counted turn can be revised.
 */
export function reviseTurn(file: StaffFile, staffId: string, agentId: AgentId, t: TurnRecord): boolean {
  if (file.counted[agentId] !== t.endedAt) return false;
  const s = findStaff(file, staffId);
  if (!s || s.kind !== 'staff') return false;
  const i = s.recent.findIndex((r) => r.at === t.endedAt);
  if (i < 0) return false;
  const old = s.recent[i]!;
  if (old.kind !== t.kind) {
    const n = (s.kindCounts[old.kind] ?? 0) - 1;
    if (n > 0) s.kindCounts[old.kind] = n;
    else delete s.kindCounts[old.kind];
    s.kindCounts[t.kind] = (s.kindCounts[t.kind] ?? 0) + 1;
  }
  s.recent[i] = toRecord(t);
  return true;
}

function toRecord(t: TurnRecord): DeliveryRecord {
  const r: DeliveryRecord = { at: t.endedAt, kind: t.kind };
  if (t.summary) r.summary = t.summary.length > SUMMARY_MAX ? t.summary.slice(0, SUMMARY_MAX - 1) + '…' : t.summary;
  if (t.items?.length) r.items = t.items.map((i) => ({ ...i }));
  return r;
}

/** Forget old bindings and counted marks (keeps the file small). Returns true when changed. */
export function pruneFile(file: StaffFile, now: number): boolean {
  let changed = false;
  // a counted mark never disappears on its own: it goes with its binding, into the floor
  const forget = (id: string): void => {
    delete file.bindings[id];
    const mark = file.counted[id];
    if (mark !== undefined) {
      file.countedFloor = Math.max(file.countedFloor ?? Number.NEGATIVE_INFINITY, mark);
      delete file.counted[id];
    }
    changed = true;
  };
  for (const [id, b] of Object.entries(file.bindings)) {
    if (now - b.at > BINDING_TTL_MS || !findStaff(file, b.staffId)) forget(id);
  }
  const ids = Object.keys(file.bindings);
  if (ids.length > MAX_BINDINGS) {
    ids.sort((a, b) => file.bindings[a]!.at - file.bindings[b]!.at);
    for (const id of ids.slice(0, ids.length - MAX_BINDINGS)) forget(id);
  }
  // marks without a binding (older files): only once they are as old as a pruned binding
  for (const [id, at] of Object.entries(file.counted)) {
    if (!file.bindings[id] && now - at > BINDING_TTL_MS) forget(id);
  }
  const keys = Object.keys(file.cwdKeys);
  if (keys.length > MAX_BINDINGS) {
    for (const k of keys.slice(0, keys.length - MAX_BINDINGS)) delete file.cwdKeys[k];
    changed = true;
  }
  return changed;
}

/* ------------------------------------------------------------------ edits */

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

function cleanName(v: unknown, max: number, what: string): string {
  if (typeof v !== 'string') throw new Error(`INVALID_ARGS: ${what} must be a string or null`);
  // eslint-disable-next-line no-control-regex
  const t = v.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!t) throw new Error(`INVALID_ARGS: ${what} is empty`);
  if ([...t].length > max) throw new Error(`INVALID_ARGS: ${what} is too long (max ${max} chars)`);
  return t;
}

/**
 * `staff:edit` (validated: unknown keys, lengths, wardrobe indices per `APPEARANCE_LIMITS`).
 * `null` = back to automatic. A name already used by someone else is refused.
 */
export function editStaff(file: StaffFile, staffId: string, patch: unknown): StoredStaff {
  if (!isPlainObject(patch)) throw new Error('INVALID_ARGS: staff patch must be an object');
  const unknown = Object.keys(patch).filter((k) => k !== 'name' && k !== 'title' && k !== 'appearance');
  if (unknown.length) throw new Error(`INVALID_ARGS: unknown staff field(s): ${unknown.slice(0, 5).join(', ')}`);
  const s = findStaff(file, staffId);
  if (!s) throw new Error('NOT_FOUND: no such staff member');
  const p = patch as StaffPatch;
  let name: string | null | undefined;
  if (p.name !== undefined) {
    name = p.name === null ? null : cleanName(p.name, NAME_MAX, 'name');
    if (name !== null && name !== s.customName && name !== s.names['zh-CN'] && name !== s.names.en) {
      if (LOCALES.some((l) => takenNames(file, l, s).has(name as string))) throw new Error('staff:name-taken');
    }
  }
  let title: string | null | undefined;
  if (p.title !== undefined) title = p.title === null ? null : cleanName(p.title, TITLE_MAX, 'title');
  let appearance: StoredStaff['appearance'] | null | undefined;
  if (p.appearance !== undefined) {
    if (p.appearance === null) appearance = null;
    else {
      if (!isPlainObject(p.appearance)) throw new Error('INVALID_ARGS: appearance must be an object or null');
      const clean = sanitizeAppearance(p.appearance);
      if (Object.keys(p.appearance).length !== Object.keys(clean ?? {}).length) throw new Error('INVALID_ARGS: invalid appearance value(s)');
      appearance = clean ?? null;
    }
  }
  if (name !== undefined) {
    if (name === null) delete s.customName;
    else s.customName = name;
  }
  if (title !== undefined) {
    if (title === null) delete s.title;
    else s.title = title;
  }
  if (appearance !== undefined) {
    if (appearance === null) delete s.appearance;
    else s.appearance = appearance;
  }
  return s;
}

/**
 * `departments:edit`: name (null = the folder name), theme ('auto' = guessed again), area (0–3;
 * a held area is swapped with its holder; null = let the office choose), pinned.
 */
export function editDepartment(file: StaffFile, departmentId: string, patch: unknown, now: number): StoredDepartment {
  if (!isPlainObject(patch)) throw new Error('INVALID_ARGS: department patch must be an object');
  const unknown = Object.keys(patch).filter((k) => !['name', 'theme', 'area', 'pinned'].includes(k));
  if (unknown.length) throw new Error(`INVALID_ARGS: unknown department field(s): ${unknown.slice(0, 5).join(', ')}`);
  const d = findDepartment(file, departmentId);
  if (!d) throw new Error('NOT_FOUND: no such department');
  const p = patch as DepartmentPatch;
  const name = p.name === undefined ? undefined : p.name === null ? null : cleanName(p.name, NAME_MAX, 'name');
  if (p.theme !== undefined && p.theme !== 'auto' && !DEPARTMENT_THEMES.includes(p.theme as DepartmentTheme)) {
    throw new Error('INVALID_ARGS: invalid theme');
  }
  if (p.area !== undefined && p.area !== null && !(typeof p.area === 'number' && Number.isInteger(p.area) && p.area >= 0 && p.area < PERMANENT_AREAS)) {
    throw new Error('INVALID_ARGS: area must be 0..3 or null');
  }
  if (p.pinned !== undefined && typeof p.pinned !== 'boolean') throw new Error('INVALID_ARGS: pinned must be a boolean');
  if (p.area !== undefined && p.area !== null && d.temporary) throw new Error('INVALID_ARGS: a temporary folder always works in the temporary group');

  if (name !== undefined) {
    if (name === null) delete d.customName;
    else d.customName = name;
  }
  if (p.theme !== undefined) {
    if (p.theme === 'auto') d.themeSource = 'auto';
    else {
      d.themeSource = 'user';
      d.theme = p.theme as DepartmentTheme;
    }
  }
  if (p.pinned !== undefined) d.pinned = p.pinned;
  if (p.area !== undefined) {
    if (p.area === null) {
      if (!d.temporary) {
        delete d.area;
        assignArea(file, d, now);
      }
    } else if (d.area !== p.area) {
      const holder = areaHolder(file, p.area, d);
      const prev = d.area;
      d.area = p.area;
      if (holder) {
        // a swap: the holder takes the mover's place; when the mover had none (temporary group or
        // not placed), the holder goes to the temporary group — no other department is moved
        holder.area = prev !== undefined && prev < PERMANENT_AREAS ? prev : TEMP_AREA;
      }
    }
  }
  refreshAutoTheme(file, d);
  return d;
}

/* ------------------------------------------------------------------ output */

export function toDepartmentInfo(d: StoredDepartment, locale: Locale = 'zh-CN'): DepartmentInfo {
  const info: DepartmentInfo = {
    id: d.id,
    name: departmentName(d, locale),
    // the shared temporary group has no folder: its default name stands in (so the UI can tell
    // "not renamed" by name === folderName, as for every other department)
    folderName: isSharedTemporary(d) ? TEMP_DEPARTMENT_NAME[locale] : d.folderName,
    projectKey: d.projectKey,
    cwd: d.cwd,
    theme: d.theme,
    themeSource: d.themeSource,
    pinned: d.pinned,
    temporary: d.temporary,
    createdAt: d.createdAt,
    lastActiveAt: d.lastActiveAt
  };
  if (d.area !== undefined) info.area = d.area;
  return info;
}

export function staffName(s: StoredStaff, locale: Locale): string {
  return s.customName ?? s.names[locale];
}

export function toStaffInfo(file: StaffFile, s: StoredStaff, locale: Locale, presentAgentId?: AgentId): StaffInfo {
  const d = findDepartment(file, s.departmentId);
  const info: StaffInfo = {
    id: s.id,
    departmentId: s.departmentId,
    kind: s.kind,
    slot: s.slot,
    name: staffName(s, locale),
    customName: s.customName !== undefined,
    title: s.title ?? autoTitle(d?.theme ?? 'general', s.kind, s.internType, locale),
    titleSource: s.title !== undefined ? 'user' : 'auto',
    seed: s.seed,
    traits: traitsOf(s.seed),
    hiredAt: s.hiredAt,
    workDays: s.days.length,
    tasksDone: s.tasksDone,
    kindCounts: { ...s.kindCounts },
    recent: s.recent.map((r) => ({ ...r, ...(r.items ? { items: r.items.map((i) => ({ ...i })) } : {}) }))
  };
  if (s.internType !== undefined) info.internType = s.internType;
  if (s.appearance) info.appearance = { ...s.appearance };
  if (s.lastWorkedAt !== undefined) info.lastWorkedAt = s.lastWorkedAt;
  if (presentAgentId) info.presentAgentId = presentAgentId;
  return info;
}

/** The wire directory for `locale`; `present`: staffId → the agent bound to them in the office. */
export function toDirectory(file: StaffFile, locale: Locale, present: ReadonlyMap<string, AgentId>): StaffDirectory {
  return {
    departments: file.departments.map((d) => toDepartmentInfo(d, locale)),
    staff: file.staff.map((s) => toStaffInfo(file, s, locale, present.get(s.id))),
    recordingSince: file.recordingSince
  };
}

/* ------------------------------------------------------------------ migration */

export interface MigrationAgent {
  agentId: AgentId;
  departmentId: string;
  createdAt: number;
  /** the name the user knows today (nickname, dispatch name or generated) */
  displayName: string;
  avatarSeed: number;
  /** settings.nicknames entry, if any */
  nickname?: string;
}

/**
 * First run of v0.2.0 (no staff.json): hire one person per present main session, per department
 * in creation order (seats 0, 1, 2 …), keeping the name and look the user already knows. A
 * nickname or a typed name becomes the person's custom name; a generated name stays the
 * generated name of the current language (the other language gets its own). Returns the bindings.
 */
export function migrate(file: StaffFile, agents: readonly MigrationAgent[], locale: Locale, now: number): Map<AgentId, string> {
  const out = new Map<AgentId, string>();
  const sorted = [...agents].sort((a, b) => a.createdAt - b.createdAt || a.agentId.localeCompare(b.agentId));
  const nextSlot = new Map<string, number>();
  for (const a of sorted) {
    if (!findDepartment(file, a.departmentId) || out.has(a.agentId)) continue;
    const slot = nextSlot.get(a.departmentId) ?? 0;
    nextSlot.set(a.departmentId, slot + 1);
    const typed = a.nickname ?? (isGeneratedName(a.displayName) ? undefined : a.displayName);
    const s = hireStaff(
      file,
      {
        departmentId: a.departmentId,
        kind: 'staff',
        slot,
        seedKey: a.agentId,
        seed: a.avatarSeed,
        ...(typed ? { customName: clipName(typed, NAME_MAX) } : { names: { [locale]: a.displayName } })
      },
      now
    );
    file.bindings[a.agentId] = { staffId: s.id, at: now };
    out.set(a.agentId, s.id);
  }
  return out;
}

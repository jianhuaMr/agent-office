/**
 * staff.json across versions: a file written by 0.2.1 is read unchanged, and a file written by this
 * version (saves, restored backups) is still accepted — record for record — by the 0.2.1 reader.
 * Trial builds and releases share one userData directory, so going back to 0.2.1 after trying a
 * newer build must not reset anyone (0.2.1 resets a file it cannot parse).
 *
 * The fixture `fixtures/userdata/v0.2.1/staff.json` is synthetic: built field by field from the
 * 0.2.1 types and sanitizers (`git show 842f408:src/main/core/staff/file.ts`), with placeholder
 * names, paths, session ids and timestamps.
 */
import { copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { parseStaffFile, parseStaffFileReport, STAFF_FILE, STAFF_FILE_VERSION } from '../../../../src/main/core/staff/file';
import { bindStaff, ensureDepartment } from '../../../../src/main/core/staff/logic';
import { StaffStore } from '../../../../src/main/core/staff/store';
import { tempDir } from '../helpers';

const FIXTURE = fileURLToPath(new URL('../../../../fixtures/userdata/v0.2.1/staff.json', import.meta.url));

/* ---------------------------------------------------------------------------------------------
 * FROZEN: the 0.2.1 staff.json reader — `parseStaffFile` and the sanitizers it uses, copied from
 * commit 842f408 (release 0.2.1): src/main/core/staff/file.ts, plus `sanitizeAppearance` /
 * `APPEARANCE_LIMITS` / `DEPARTMENT_THEMES` from src/shared/staff.ts and `deliveryKindOf` from
 * src/shared/delivery.ts. Do NOT update it when the current code changes: it stands for the
 * installed 0.2.1 that a newer build's file must still satisfy. (0.2.1's store resets the
 * directory when this returns undefined.) Types are loosened to plain records.
 * ------------------------------------------------------------------------------------------- */
type Rec = Record<string, unknown>;
const V021 = (() => {
  const STAFF_FILE_VERSION = 1;
  const RECENT_MAX = 10;
  const SUMMARY_MAX = 200;
  const NAME_MAX = 40;
  const TITLE_MAX = 40;
  const ID_MAX = 512;
  const PATH_MAX = 4096;
  const TYPE_MAX = 80;
  const KINDS = ['sheet', 'doc', 'slides', 'image', 'code', 'note'];
  const DEPARTMENT_THEMES = ['finance', 'data', 'docs', 'engineering', 'design', 'general'];
  const APPEARANCE_LIMITS = {
    hairStyle: ['short', 'long', 'bun', 'curly', 'spiky', 'bob', 'bald', 'ponytail'],
    hair: 12,
    shirt: 16,
    pants: 6,
    shoes: 4,
    accessory: ['none', 'glasses', 'headphones', 'cap', 'beanie', 'bow', 'shades'],
    accColor: 8
  } as const;
  const EXT_KIND: Record<string, string> = {
    xlsx: 'sheet', xlsm: 'sheet', xls: 'sheet', csv: 'sheet', tsv: 'sheet', ods: 'sheet', numbers: 'sheet',
    docx: 'doc', doc: 'doc', docm: 'doc', md: 'doc', markdown: 'doc', txt: 'doc', rtf: 'doc', odt: 'doc', pages: 'doc', pdf: 'doc',
    pptx: 'slides', pptm: 'slides', ppt: 'slides', key: 'slides', odp: 'slides',
    png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', svg: 'image', bmp: 'image'
  }; // prettier-ignore
  function extOf(path: string): string {
    const base = path.split(/[\\/]/).pop() ?? '';
    const dot = base.lastIndexOf('.');
    return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
  }
  const deliveryKindOf = (path: string): string => EXT_KIND[extOf(path)] ?? 'code';
  function sanitizeAppearance(input: unknown): Rec | undefined {
    if (!input || typeof input !== 'object') return undefined;
    const i = input as Rec;
    const out: Rec = {};
    const idx = (v: unknown, n: number): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < n ? v : undefined);
    const name = (v: unknown, list: readonly string[]): string | undefined => (typeof v === 'string' && list.includes(v) ? v : undefined);
    const hairStyle = name(i.hairStyle, APPEARANCE_LIMITS.hairStyle);
    if (hairStyle !== undefined) out.hairStyle = hairStyle;
    const accessory = name(i.accessory, APPEARANCE_LIMITS.accessory);
    if (accessory !== undefined) out.accessory = accessory;
    for (const k of ['hair', 'shirt', 'pants', 'shoes', 'accColor'] as const) {
      const v = idx(i[k], APPEARANCE_LIMITS[k]);
      if (v !== undefined) out[k] = v;
    }
    if (typeof i.beard === 'boolean') out.beard = i.beard;
    return Object.keys(out).length ? out : undefined;
  }
  const isObj = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);
  const time = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined);
  const count = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0);
  function text(v: unknown, max: number): string | undefined {
    if (typeof v !== 'string') return undefined;
    const t = v.trim();
    return t && t.length <= max ? t : undefined;
  }
  function label(v: unknown, max: number): string | undefined {
    if (typeof v !== 'string') return undefined;
    const t = v.trim();
    return t && [...t].length <= max ? t : undefined;
  }
  function sanitizeItems(v: unknown): Rec[] | undefined {
    if (!Array.isArray(v)) return undefined;
    const out: Rec[] = [];
    for (const i of v.slice(0, 20)) {
      if (!isObj(i)) continue;
      const path = text(i.path, PATH_MAX);
      if (!path) continue;
      const name = text(i.name, PATH_MAX) ?? path.split(/[\\/]/).pop() ?? path;
      out.push({ path, name, kind: deliveryKindOf(path) });
    }
    return out.length ? out : undefined;
  }
  function sanitizeRecord(v: unknown): Rec | undefined {
    if (!isObj(v)) return undefined;
    const at = time(v.at);
    if (at === undefined || !KINDS.includes(v.kind as string)) return undefined;
    const r: Rec = { at, kind: v.kind };
    const summary = text(v.summary, SUMMARY_MAX);
    if (summary) r.summary = summary;
    const items = sanitizeItems(v.items);
    if (items) r.items = items;
    return r;
  }
  function sanitizeDepartment(v: unknown): Rec | undefined {
    if (!isObj(v)) return undefined;
    const id = text(v.id, ID_MAX);
    const projectKey = text(v.projectKey, PATH_MAX);
    if (!id || !projectKey) return undefined;
    const theme = DEPARTMENT_THEMES.includes(v.theme as string) ? v.theme : 'general';
    const createdAt = time(v.createdAt) ?? Date.now();
    const d: Rec = {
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
  function sanitizeStaff(v: unknown, deptIds: ReadonlySet<string>): Rec | undefined {
    if (!isObj(v)) return undefined;
    const id = text(v.id, ID_MAX);
    const departmentId = text(v.departmentId, ID_MAX);
    if (!id || !departmentId || !deptIds.has(departmentId)) return undefined;
    const names = isObj(v.names) ? v.names : {};
    const zh = label(names['zh-CN'], NAME_MAX);
    const en = label(names.en, NAME_MAX);
    if (!zh || !en) return undefined;
    const kind = v.kind === 'intern' ? 'intern' : 'staff';
    const s: Rec = {
      id,
      departmentId,
      kind,
      slot: count(v.slot),
      names: { 'zh-CN': zh, en },
      seed: typeof v.seed === 'number' && Number.isFinite(v.seed) ? v.seed >>> 0 : 0,
      hiredAt: time(v.hiredAt) ?? Date.now(),
      days: Array.isArray(v.days) ? [...new Set(v.days.filter((d): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort() : [],
      tasksDone: count(v.tasksDone),
      kindCounts: {},
      recent: Array.isArray(v.recent) ? v.recent.map(sanitizeRecord).filter((r): r is Rec => !!r).slice(0, RECENT_MAX) : []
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
        if (n > 0) (s.kindCounts as Rec)[k] = n;
      }
    }
    const lw = time(v.lastWorkedAt);
    if (lw !== undefined) s.lastWorkedAt = lw;
    return s;
  }
  function parseStaffFile(content: string): Rec | undefined {
    let raw: unknown;
    try {
      raw = JSON.parse(content);
    } catch {
      return undefined;
    }
    if (!isObj(raw) || raw.version !== STAFF_FILE_VERSION) return undefined;
    const recordingSince = time(raw.recordingSince);
    if (recordingSince === undefined) return undefined;
    const file = { version: STAFF_FILE_VERSION, recordingSince, departments: [] as Rec[], staff: [] as Rec[], bindings: {} as Rec, counted: {} as Rec, cwdKeys: {} as Rec } as Rec & { departments: Rec[]; staff: Rec[]; bindings: Rec; counted: Rec; cwdKeys: Rec };
    const seenDept = new Set<string>();
    for (const d of Array.isArray(raw.departments) ? raw.departments : []) {
      const dep = sanitizeDepartment(d);
      if (dep && !seenDept.has(dep.id as string)) {
        seenDept.add(dep.id as string);
        file.departments.push(dep);
      }
    }
    const areaTaken = new Set<number>();
    for (const d of file.departments) {
      if (d.area === undefined || d.area === 4) continue;
      if (areaTaken.has(d.area as number)) delete d.area;
      else areaTaken.add(d.area as number);
    }
    const seenStaff = new Set<string>();
    for (const s of Array.isArray(raw.staff) ? raw.staff : []) {
      const st = sanitizeStaff(s, seenDept);
      if (st && !seenStaff.has(st.id as string)) {
        seenStaff.add(st.id as string);
        file.staff.push(st);
      }
    }
    if (isObj(raw.bindings)) {
      for (const [k, b] of Object.entries(raw.bindings)) {
        if (k.length > ID_MAX || !isObj(b)) continue;
        const staffId = text(b.staffId, ID_MAX);
        const at = time(b.at);
        if (staffId && at !== undefined && seenStaff.has(staffId)) file.bindings[k] = { staffId, at };
      }
    }
    if (isObj(raw.counted)) {
      for (const [k, at] of Object.entries(raw.counted)) {
        const t = time(at);
        if (k.length <= ID_MAX && t !== undefined) file.counted[k] = t;
      }
    }
    const floor = time(raw.countedFloor);
    if (floor !== undefined) file.countedFloor = floor;
    if (isObj(raw.cwdKeys)) {
      for (const [k, key] of Object.entries(raw.cwdKeys)) {
        const t = text(key, PATH_MAX);
        if (k.length <= PATH_MAX && t) file.cwdKeys[k] = t;
      }
    }
    return file;
  }
  return { parseStaffFile, STAFF_FILE_VERSION };
})();
/* ------------------------------------------------------------------------- end of FROZEN 0.2.1 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function dir(): string {
  const d = tempDir('ao-staff-compat-');
  dirs.push(d);
  return d;
}
const quiet = { log: () => {} };
const fixture = (): string => readFileSync(FIXTURE, 'utf8');

describe('staff.json: 0.2.1 → this version', () => {
  it('the version number is still the one 0.2.1 reads (never bumped)', () => {
    expect(STAFF_FILE_VERSION).toBe(V021.STAFF_FILE_VERSION);
  });

  it('the fixture is what 0.2.1 itself accepts, entry for entry', () => {
    expect(V021.parseStaffFile(fixture())).toEqual(JSON.parse(fixture()));
  });

  it('a 0.2.1 file is read unchanged: nothing left out, every field kept', () => {
    const rep = parseStaffFileReport(fixture());
    expect(rep?.dropped).toBe(0);
    expect(rep?.file).toEqual(JSON.parse(fixture()));
    expect(rep?.file).toEqual(V021.parseStaffFile(fixture()));
  });

  it('a store opened on a 0.2.1 file loads it as is', async () => {
    const d = dir();
    const filePath = join(d, STAFF_FILE);
    copyFileSync(FIXTURE, filePath);
    const s = await StaffStore.open({ filePath, ...quiet });
    expect(s.state).toBe('loaded');
    expect(s.data).toEqual(JSON.parse(fixture()));
  });
});

describe('staff.json: this version → back to 0.2.1', () => {
  it('a file saved by this version is accepted by the 0.2.1 reader, record for record', async () => {
    const d = dir();
    const filePath = join(d, STAFF_FILE);
    copyFileSync(FIXTURE, filePath);
    const s = await StaffStore.open({ filePath, debounceMs: 60_000, ...quiet });
    const T = s.data.recordingSince + 10 * 3_600_000;
    // typical changes: a new department and a new person, a rename, a wardrobe edit
    const dept = ensureDepartment(s.data, { projectKey: '/work/demo-newproject', root: '/work/demo-newproject', folderName: 'demo-newproject', temporary: false }, T).dept;
    bindStaff(s.data, { agentId: 'fixture-session-0100', departmentId: dept.id, kind: 'staff', seed: 11 }, new Set(), T);
    s.data.staff[0]!.customName = 'Renamed Placeholder';
    s.data.staff[2]!.appearance = { hairStyle: 'bun', shirt: 3 };
    s.changed();
    await s.dispose();

    const written = readFileSync(filePath, 'utf8');
    const old = V021.parseStaffFile(written);
    expect(old).toBeDefined(); // 0.2.1 would not reset
    expect(old).toEqual(parseStaffFile(written)); // and drops nothing
    expect((old!.staff as Rec[]).map((p) => p.id)).toEqual(s.data.staff.map((p) => p.id));
    expect((old!.departments as Rec[]).length).toBe(6);
    // the copy kept as a backup is the 0.2.1 file byte for byte (also readable by 0.2.1)
    expect(readFileSync(`${filePath}.bak-1`, 'utf8')).toBe(fixture());
  });

  it('a staff.json restored from a backup is accepted by the 0.2.1 reader too', async () => {
    const d = dir();
    const filePath = join(d, STAFF_FILE);
    copyFileSync(FIXTURE, `${filePath}.bak-1`);
    writeFileSync(filePath, '{ "version": 1, "departments": [ ');
    const s = await StaffStore.open({ filePath, ...quiet });
    expect(s.state).toBe('restored');
    expect(V021.parseStaffFile(readFileSync(filePath, 'utf8'))).toEqual(JSON.parse(fixture()));
  });
});

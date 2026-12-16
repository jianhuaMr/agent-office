/**
 * (WP10/WP12) The staff side of the browser mock: the synthetic directory of
 * `buildDemoDirectory` made live — name / title / wardrobe and department edits apply in memory
 * and are pushed as `staff:update`, deliveries the user has seen stay in each person's history,
 * the dispatch preview names who would take a task, and `delivery:open` checks a path the way
 * the main process does (only verified files of that delivery or history; code is only
 * revealed; `demo://` files never open). Everything here is invented and never persisted.
 */
import { canOpenWithDefaultApp } from '@shared/delivery';
import { buildDemoDirectory, type DemoStaffResult } from '@shared/demoStaff';
import type { DeliveryRef, DepartmentPatch, StaffPatch, StaffPreview } from '@shared/ipc';
import {
  autoTheme,
  autoTitle,
  DEPARTMENT_THEMES,
  PERMANENT_AREAS,
  TEMP_AREA,
  sanitizeAppearance,
  type AppearanceOverride,
  type DeliveryRecord,
  type DepartmentInfo,
  type DepartmentTheme,
  type StaffDirectory,
  type StaffInfo
} from '@shared/staff';
import { deliveryKind, type AgentId, type AgentSnapshot, type AgentsUpdate, type Locale } from '@shared/types';

export interface StaffMockHost {
  agents(): AgentSnapshot[];
  locale(): Locale;
  now(): number;
  /** keep a present person's agent name in step with their (custom) name; null = automatic */
  renameAgent(agentId: AgentId, name: string | null): void;
  /** push `staff:update` */
  emit(dir: StaffDirectory): void;
  /** the staff record cannot be read (main: StaffDirectory.readOnly) */
  readOnly?(): boolean;
}

interface DepartmentEdit {
  /** null = the folder name */
  name?: string | null;
  theme?: DepartmentTheme | 'auto';
  pinned?: boolean;
}

/** ≤ 2 Hz, like the main process */
const THROTTLE_MS = 500;
const NAME_MAX = 24;
/** a department's name (main: staff/file.ts NAME_MAX; the settings field allows 40) */
const DEPARTMENT_NAME_MAX = 40;
const RECENT_MAX = 10;

function clean(v: unknown, what: string, max = NAME_MAX): string {
  if (typeof v !== 'string') throw new Error(`INVALID_ARGS: ${what} must be a string or null`);
  const t = v.trim();
  if (!t) throw new Error(`INVALID_ARGS: ${what} is empty`);
  if ([...t].length > max) throw new Error(`INVALID_ARGS: ${what} is too long`);
  return t;
}

export class StaffMock {
  private readonly names = new Map<string, string>();
  private readonly titles = new Map<string, string>();
  private readonly looks = new Map<string, AppearanceOverride>();
  private readonly departments = new Map<string, DepartmentEdit>();
  /** area of every department after the user's last move (swaps touch two) */
  private areas: Map<string, number | undefined> | null = null;
  /** deliveries seen on a person's agent, kept after the user has acknowledged them */
  private readonly history = new Map<string, DeliveryRecord[]>();
  private lastSent = '';
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastEmitAt = 0;

  /** agents created after this moment are new hires: their record starts today */
  private readonly openedAt: number;

  constructor(private readonly host: StaffMockHost) {
    this.openedAt = host.now();
  }

  /* ------------------------------------------------------------ directory */

  private build(): DemoStaffResult {
    const agents = this.host.agents();
    const locale = this.host.locale();
    const result = buildDemoDirectory(agents, this.host.now(), locale);
    const byId = new Map(agents.map((a) => [a.id, a]));
    const dir = result.directory;

    for (const d of dir.departments) this.applyDepartment(d, dir);
    const themeOf = new Map(dir.departments.map((d) => [d.id, d.theme]));

    for (const s of dir.staff) {
      const agent = s.presentAgentId ? byId.get(s.presentAgentId) : undefined;
      // "present" = in the office right now; an agent that clocked out is not
      if (agent?.status === 'offline') delete s.presentAgentId;
      if (agent && s.kind === 'staff' && agent.createdAt > this.openedAt) {
        // hired just now (a dispatched task): nothing invented, the record starts today
        s.hiredAt = agent.createdAt;
        s.workDays = 1;
        s.recent = [];
      }
      const newHire = !!agent && s.kind === 'staff' && agent.createdAt > this.openedAt;
      if (agent?.delivery) this.remember(s.id, { at: agent.delivery.at, kind: deliveryKind(agent.delivery), summary: agent.delivery.summary, items: agent.delivery.items });
      const custom = this.names.get(s.id);
      if (custom !== undefined) {
        s.name = custom;
        s.customName = true;
      }
      const title = this.titles.get(s.id);
      s.title = title ?? autoTitle(themeOf.get(s.departmentId) ?? 'general', s.kind, s.internType, locale);
      s.titleSource = title !== undefined ? 'user' : 'auto';
      const look = this.looks.get(s.id);
      if (look) s.appearance = { ...look };
      const seen = this.history.get(s.id);
      if (seen?.length) s.recent = mergeRecent(seen, s.recent);
      if (newHire) {
        s.tasksDone = s.recent.length;
        s.kindCounts = {};
        for (const r of s.recent) s.kindCounts[r.kind] = (s.kindCounts[r.kind] ?? 0) + 1;
      }
    }
    return result;
  }

  private applyDepartment(d: DepartmentInfo, dir: StaffDirectory): void {
    const e = this.departments.get(d.id);
    if (e?.name !== undefined) d.name = e.name ?? d.folderName;
    if (e?.theme === 'auto') {
      const counts: Partial<Record<string, number>> = {};
      for (const s of dir.staff) if (s.departmentId === d.id) for (const [k, n] of Object.entries(s.kindCounts)) counts[k] = (counts[k] ?? 0) + (n ?? 0);
      d.theme = autoTheme(d.folderName, counts);
      d.themeSource = 'auto';
    } else if (e?.theme) {
      d.theme = e.theme;
      d.themeSource = 'user';
    }
    if (e?.pinned !== undefined) d.pinned = e.pinned;
    if (this.areas?.has(d.id)) {
      const a = this.areas.get(d.id);
      if (a === undefined) delete d.area;
      else d.area = a;
    }
  }

  private remember(staffId: string, r: DeliveryRecord): void {
    const list = this.history.get(staffId) ?? [];
    if (list.some((x) => x.at === r.at)) return;
    this.history.set(staffId, mergeRecent([r], list));
  }

  directory(): StaffDirectory {
    const dir = this.build().directory;
    return this.host.readOnly?.() ? { ...dir, readOnly: true } : dir;
  }

  /** like main: nothing is saved while the record cannot be read (no fake "saved") */
  private writable(): void {
    if (this.host.readOnly?.()) throw new Error('staff:unavailable');
  }

  /** agent → person / department, as the main process stamps them on snapshots */
  bindings(): DemoStaffResult['byAgent'] {
    return this.build().byAgent;
  }

  /** `AgentSnapshot.staffId` / `departmentId` on an update (the contract the engine reads) */
  annotate(u: AgentsUpdate): AgentsUpdate {
    const by = this.bindings();
    const stamp = (a: AgentSnapshot): AgentSnapshot => {
      const b = by[a.id];
      return b ? { ...a, staffId: b.staffId, departmentId: b.departmentId } : a;
    };
    return { ...u, ...(u.full ? { full: u.full.map(stamp) } : {}), ...(u.upserts ? { upserts: u.upserts.map(stamp) } : {}) };
  }

  /** remember the deliveries on the desks now (call before they are acknowledged) */
  capture(): void {
    this.build();
  }

  /** agents changed: push the directory if it changed (throttled) */
  changed(): void {
    if (this.timer) return;
    const wait = Math.max(0, this.lastEmitAt + THROTTLE_MS - this.host.now());
    this.timer = setTimeout(() => {
      this.timer = null;
      this.push();
    }, wait);
  }

  private push(force = false): StaffDirectory {
    const dir = this.directory();
    const json = JSON.stringify(dir, (k, v: unknown) => (k === 'lastWorkedAt' || k === 'lastActiveAt' ? undefined : v));
    if (force || json !== this.lastSent) {
      this.lastSent = json;
      this.lastEmitAt = this.host.now();
      this.host.emit(dir);
    }
    return dir;
  }

  /* ------------------------------------------------------------ edits */

  editStaff(staffId: string, patch: StaffPatch): StaffInfo {
    this.writable();
    const dir = this.directory();
    const s = dir.staff.find((x) => x.id === staffId);
    if (!s) throw new Error('NOT_FOUND: no such staff member');
    if (patch.name !== undefined) {
      if (patch.name === null) {
        this.names.delete(staffId);
        if (s.presentAgentId) this.host.renameAgent(s.presentAgentId, null);
      } else {
        const name = clean(patch.name, 'name');
        if (name !== s.name && dir.staff.some((x) => x.id !== staffId && x.name === name)) throw new Error('staff:name-taken');
        this.names.set(staffId, name);
        if (s.presentAgentId) this.host.renameAgent(s.presentAgentId, name);
      }
    }
    if (patch.title !== undefined) {
      if (patch.title === null) this.titles.delete(staffId);
      else this.titles.set(staffId, clean(patch.title, 'title'));
    }
    if (patch.appearance !== undefined) {
      const look = patch.appearance === null ? undefined : sanitizeAppearance(patch.appearance);
      if (look) this.looks.set(staffId, look);
      else this.looks.delete(staffId);
    }
    // like main: the answer now, the `staff:update` push later (throttled, at most 2 Hz)
    const out = this.directory().staff.find((x) => x.id === staffId);
    if (!out) throw new Error('NOT_FOUND: no such staff member');
    this.changed();
    return out;
  }

  editDepartment(departmentId: string, patch: DepartmentPatch): StaffDirectory {
    this.writable();
    const dir = this.directory();
    const d = dir.departments.find((x) => x.id === departmentId);
    if (!d) throw new Error('NOT_FOUND: no such department');
    const e: DepartmentEdit = { ...this.departments.get(departmentId) };
    if (patch.name !== undefined) e.name = patch.name === null ? null : clean(patch.name, 'name', DEPARTMENT_NAME_MAX);
    if (patch.theme !== undefined) {
      if (patch.theme !== 'auto' && !DEPARTMENT_THEMES.includes(patch.theme)) throw new Error('INVALID_ARGS: invalid theme');
      e.theme = patch.theme;
    }
    if (patch.pinned !== undefined) e.pinned = !!patch.pinned;
    this.departments.set(departmentId, e);
    if (patch.area !== undefined) {
      if (patch.area !== null && !(Number.isInteger(patch.area) && patch.area >= 0 && patch.area < PERMANENT_AREAS)) {
        throw new Error('INVALID_ARGS: area must be 0..3 or null');
      }
      if (patch.area !== null && d.temporary) throw new Error('INVALID_ARGS: a temporary folder always works in the temporary group');
      const areas = new Map(dir.departments.map((x) => [x.id, x.area]));
      // null = let the office choose: no spot of its own until it is placed again
      if (patch.area === null) areas.set(departmentId, undefined);
      else if (d.area !== patch.area) {
        const holder = dir.departments.find((x) => x.id !== departmentId && x.area === patch.area);
        const prev = d.area;
        areas.set(departmentId, patch.area);
        // like main: the holder takes the mover's old spot; a mover without one sends it to the
        // temporary group (no other department moves)
        if (holder) areas.set(holder.id, prev !== undefined && prev < PERMANENT_AREAS ? prev : TEMP_AREA);
      }
      this.areas = areas;
    }
    return this.push(true);
  }

  /* ------------------------------------------------------------ dispatch preview */

  preview(cwd: string): StaffPreview {
    const key = cwd.replace(/[\\/]+$/, '');
    const dir = this.directory();
    const d = dir.departments.find((x) => key === x.projectKey || key.startsWith(`${x.projectKey}/`));
    if (!d) return { departmentName: key.split(/[\\/]/).filter(Boolean).pop() ?? key };
    const free = dir.staff
      .filter((s) => s.departmentId === d.id && s.kind === 'staff' && !s.presentAgentId)
      .sort((a, b) => a.slot - b.slot)[0];
    return free ? { departmentName: d.name, staffName: free.name } : { departmentName: d.name };
  }

  /* ------------------------------------------------------------ delivery:open */

  /** Rejects like the main process (`DeliveryOpenError` codes); resolves for an allowed path. */
  checkOpen(ref: DeliveryRef, path: string, action: 'open' | 'reveal'): void {
    const agents = this.host.agents();
    const dir = this.directory();
    const agent = ref.agentId ? agents.find((a) => a.id === ref.agentId) : undefined;
    const staffId = ref.staffId ?? (agent ? this.bindings()[agent.id]?.staffId : undefined);
    const staff = staffId ? dir.staff.find((s) => s.id === staffId) : undefined;
    const verified = [...(agent?.delivery?.items ?? []), ...(staff?.recent.flatMap((r) => r.items ?? []) ?? [])];
    if (!verified.some((i) => i.path === path)) throw new Error('delivery:not-allowed');
    if (path.startsWith('demo://') || agent?.origin === 'demo') throw new Error('delivery:demo');
    if (action === 'open' && !canOpenWithDefaultApp(path)) throw new Error('delivery:not-allowed');
  }
}

/** newest first, one record per delivery time, at most 10 */
export function mergeRecent(a: readonly DeliveryRecord[], b: readonly DeliveryRecord[]): DeliveryRecord[] {
  const seen = new Set<number>();
  const out: DeliveryRecord[] = [];
  for (const r of [...a, ...b].sort((x, y) => y.at - x.at)) {
    if (seen.has(r.at)) continue;
    seen.add(r.at);
    out.push(r);
  }
  return out.slice(0, RECENT_MAX);
}

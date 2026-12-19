/**
 * Demo staff directory (docs/OFFICE.md §6): a synthetic, in-memory directory for the demo
 * mode, the renderer mock, the engine playground and screenshots. Never persisted.
 *
 * Owned by the architect; the UI lane may enrich it. Everything here is invented: the
 * departments, people, numbers and `demo://` files (which the main process refuses to open).
 */
import { deliveryKindOf, primaryKind, type DeliveryItem, type DeliveryKind } from './delivery';
import {
  autoTheme,
  autoTitle,
  traitsOf,
  PERMANENT_AREAS,
  TEMP_AREA,
  type DeliveryRecord,
  type DepartmentInfo,
  type DepartmentTheme,
  type StaffDirectory,
  type StaffInfo
} from './staff';
import { deliveryKind, type AgentId, type AgentSnapshot, type Locale } from './types';

/**
 * The showcase departments, in area order (0 top-left, 1 top-right, 2 bottom-left, 3
 * bottom-right). Demo scenarios should put their agents in these folders so the demo office
 * shows four different departments.
 */
export const DEMO_DEPARTMENTS: readonly {
  cwd: string;
  name: Record<Locale, string>;
  theme: DepartmentTheme;
  /** sample deliverables of this department (file names, `demo://` paths are derived) */
  files: readonly string[];
}[] = [
  { cwd: '/work/finance-reports', name: { 'zh-CN': '财务部', en: 'Finance' }, theme: 'finance', files: ['12月对账表.xlsx', '物流费用汇总.csv', '利润表.xlsx'] },
  { cwd: '/work/sales-analytics', name: { 'zh-CN': '数据分析', en: 'Analytics' }, theme: 'data', files: ['销售趋势.png', '季度分析.pptx', '客户分层.xlsx'] },
  { cwd: '/work/handbook', name: { 'zh-CN': '文档部', en: 'Docs' }, theme: 'docs', files: ['员工手册.docx', '入职指南.md', '流程说明.pdf'] },
  { cwd: '/work/pixel-shop', name: { 'zh-CN': '工程部', en: 'Engineering' }, theme: 'engineering', files: ['checkout.ts', 'README.md', 'api.ts'] }
];

/** Absent veterans (one per department) so the demo shows desks with tenure items. */
const VETERANS: Record<Locale, readonly string[]> = {
  'zh-CN': ['阿青', '小米', '豆豆', '可可', '团团', '栗子'],
  en: ['Juniper', 'Miso', 'Pip', 'Cleo', 'Rowan', 'Sage']
};

const DAY = 86_400_000;

function fnv(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** The shared temporary project group's name (main: TEMP_DEPARTMENT_NAME, core/staff/logic.ts). */
const TEMP_GROUP_NAME: Record<Locale, string> = { 'zh-CN': '临时项目组', en: 'Temporary projects' };

/**
 * docs/OFFICE.md §3.4, for demo paths: a home directory, Desktop, Downloads or a temp dir (and
 * anything under them) is a temporary place, so it works in the one shared temporary group, as
 * main files it. Main decides with the real home and temp roots; the demo has none, so it
 * goes by the path's shape.
 */
export function isDemoTemporaryPlace(path: string): boolean {
  const p = path.replace(/\\/g, '/').replace(/\/+$/, '');
  if (/^(\/Users|\/home)\/[^/]+$/.test(p) || /^[A-Za-z]:\/Users\/[^/]+$/.test(p)) return true;
  if (/^(\/private)?\/tmp(\/|$)/.test(p) || p.startsWith('/var/folders/')) return true;
  return p.split('/').some((seg) => /^(desktop|downloads|temp|tmp|桌面|下载)$/i.test(seg));
}

function folderOf(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

export function demoPath(cwd: string, file: string): string {
  return `demo://${folderOf(cwd)}/${file}`;
}

function demoItem(cwd: string, file: string): DeliveryItem {
  const path = demoPath(cwd, file);
  return { path, name: file, kind: deliveryKindOf(path) };
}

export interface DemoStaffResult {
  directory: StaffDirectory;
  /** which staff / department each demo agent is bound to */
  byAgent: Record<AgentId, { staffId: string; departmentId: string }>;
}

/**
 * Build the demo directory from the demo agents: one department per project (showcase
 * departments keep their name, theme and area; others get their folder name and the temporary
 * project group), one staff member per main agent (slot by creation order), one intern per
 * subagent, plus an absent veteran per showcase department. Deterministic for a given input.
 */
export function buildDemoDirectory(agents: readonly AgentSnapshot[], now: number, locale: Locale): DemoStaffResult {
  const departments: DepartmentInfo[] = [];
  const staff: StaffInfo[] = [];
  const byAgent: Record<AgentId, { staffId: string; departmentId: string }> = {};
  const deptByKey = new Map<string, DepartmentInfo>();
  const taken = new Set(agents.map((a) => a.displayName));

  const department = (cwd: string): DepartmentInfo => {
    const path = cwd.replace(/[\\/]+$/, '');
    const showcase = DEMO_DEPARTMENTS.findIndex((d) => d.cwd === path);
    // temporary places share one group, like main (OFFICE.md §3.4)
    const shared = showcase < 0 && isDemoTemporaryPlace(path);
    const key = shared ? 'temporary' : path;
    const existing = deptByKey.get(key);
    if (existing) return existing;
    const sd = showcase >= 0 ? DEMO_DEPARTMENTS[showcase] : undefined;
    const folderName = shared ? TEMP_GROUP_NAME[locale] : folderOf(path);
    const d: DepartmentInfo = {
      id: shared ? 'demo-d-temporary' : `demo-d-${fnv(key).toString(36)}`,
      name: sd ? sd.name[locale] : folderName,
      folderName,
      projectKey: key,
      cwd: path,
      theme: sd ? sd.theme : autoTheme(folderName, {}),
      themeSource: sd ? 'user' : 'auto',
      area: showcase >= 0 && showcase < PERMANENT_AREAS ? showcase : TEMP_AREA,
      pinned: false,
      // only the shared group is temporary; another folder without a free area overflows into it
      temporary: shared,
      createdAt: now - 40 * DAY,
      lastActiveAt: now
    };
    deptByKey.set(key, d);
    departments.push(d);
    return d;
  };

  const records = (d: DepartmentInfo, seed: number, n: number): DeliveryRecord[] => {
    const sd = DEMO_DEPARTMENTS.find((x) => x.cwd === d.projectKey);
    const files = sd?.files ?? ['notes.md'];
    const out: DeliveryRecord[] = [];
    for (let i = 0; i < n; i++) {
      const file = files[(seed + i) % files.length]!;
      const items = [demoItem(d.cwd, file)];
      out.push({ at: now - (i + 1) * DAY + (seed % 3_600_000), kind: primaryKind(items), summary: file, items });
    }
    return out;
  };

  const counts = (theme: DepartmentTheme, tasks: number): Partial<Record<DeliveryKind, number>> => {
    const main: DeliveryKind = theme === 'finance' ? 'sheet' : theme === 'data' ? 'image' : theme === 'docs' ? 'doc' : theme === 'design' ? 'image' : 'code';
    const a = Math.round(tasks * 0.6);
    const b = Math.round(tasks * 0.25);
    return { [main]: a, note: b, doc: main === 'doc' ? a : tasks - a - b };
  };

  const hire = (d: DepartmentInfo, init: Pick<StaffInfo, 'kind' | 'slot' | 'name' | 'seed'> & Partial<StaffInfo>): StaffInfo => {
    const workDays = init.workDays ?? 1 + (init.seed % 40);
    const tasksDone = init.tasksDone ?? (init.kind === 'staff' ? workDays * 3 + (init.seed % 7) : 2 + (init.seed % 9));
    const s: StaffInfo = {
      id: `demo-s-${fnv(`${d.id}/${init.kind}/${init.internType ?? ''}/${init.slot}`).toString(36)}`,
      departmentId: d.id,
      kind: init.kind,
      internType: init.internType,
      slot: init.slot,
      name: init.name,
      customName: false,
      title: autoTitle(d.theme, init.kind, init.internType, locale),
      titleSource: 'auto',
      seed: init.seed >>> 0,
      traits: traitsOf(init.seed >>> 0),
      hiredAt: now - workDays * DAY - (init.seed % DAY),
      workDays,
      tasksDone,
      kindCounts: init.kind === 'staff' ? counts(d.theme, tasksDone) : {},
      recent: init.kind === 'staff' ? records(d, init.seed, Math.min(3, tasksDone)) : [],
      lastWorkedAt: init.lastWorkedAt ?? now,
      presentAgentId: init.presentAgentId,
      // (v0.3.0) like the real directory: everyone is in the office, with or without a session
      // (the office sends the team home at night), so the demo shows its residents too
      presence: init.presentAgentId ? 'bound' : 'unbound'
    };
    staff.push(s);
    return s;
  };

  // showcase departments exist even when no demo agent works there right now
  for (const sd of DEMO_DEPARTMENTS) department(sd.cwd);

  const mains = agents.filter((a) => a.kind === 'main').sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  const nextSlot = new Map<string, number>();
  for (const a of mains) {
    const d = department(a.project.cwd);
    const slot = nextSlot.get(d.id) ?? 0;
    nextSlot.set(d.id, slot + 1);
    const s = hire(d, { kind: 'staff', slot, name: a.displayName, seed: a.avatarSeed, presentAgentId: a.id, lastWorkedAt: a.statusSince });
    if (a.delivery) {
      const items = a.delivery.items;
      s.recent.unshift({ at: a.delivery.at, kind: deliveryKind(a.delivery), summary: a.delivery.summary, items });
      s.recent.length = Math.min(s.recent.length, 10);
    }
    byAgent[a.id] = { staffId: s.id, departmentId: d.id };
  }

  const internSlot = new Map<string, number>();
  for (const a of agents.filter((x) => x.kind === 'subagent')) {
    const d = department(a.project.cwd);
    const type = a.role ?? 'general-purpose';
    const k = `${d.id}/${type}`;
    const slot = internSlot.get(k) ?? 0;
    internSlot.set(k, slot + 1);
    const s = hire(d, { kind: 'intern', internType: type, slot, name: a.displayName, seed: a.avatarSeed, presentAgentId: a.id, lastWorkedAt: a.statusSince });
    byAgent[a.id] = { staffId: s.id, departmentId: d.id };
  }

  // one absent veteran per showcase department, at the next free desk (only if a desk is left)
  let v = 0;
  for (const sd of DEMO_DEPARTMENTS) {
    const d = department(sd.cwd);
    const slot = nextSlot.get(d.id) ?? 0;
    if (slot >= 4) continue;
    const list = VETERANS[locale];
    let name = list[v % list.length]!;
    for (let i = 1; taken.has(name) && i < list.length; i++) name = list[(v + i) % list.length]!;
    // every veteran name is taken by a demo agent: number it rather than loop forever
    for (let n = 2; taken.has(name); n++) name = `${list[v % list.length]!}${n}`;
    taken.add(name);
    v++;
    nextSlot.set(d.id, slot + 1);
    hire(d, { kind: 'staff', slot, name, seed: fnv(`veteran/${sd.cwd}`), workDays: 12 + v * 9, tasksDone: 20 + v * 17, lastWorkedAt: now - DAY });
  }

  return { directory: { departments, staff, recordingSince: now - 45 * DAY }, byAgent };
}

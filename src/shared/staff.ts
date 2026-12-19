/**
 * Persistent staff and departments (docs/OFFICE.md §1, §3.4). Owned by the architect.
 *
 * A department is a project; its staff are fixed: the project's first session is always the
 * same person, a concurrent second session the next one, and they keep their name, look,
 * desk and history across sessions and restarts. The main process persists the directory
 * (`staff.json`); every window receives it as a `StaffDirectory`.
 *
 * Pure functions here (traits, desk items, themes, titles) so main, engine and UI agree.
 */
import type { DeliveryItem, DeliveryKind } from './delivery';
import type { AgentId, Locale } from './types';

export type DepartmentTheme = 'finance' | 'data' | 'docs' | 'engineering' | 'design' | 'general';

export const DEPARTMENT_THEMES: readonly DepartmentTheme[] = ['finance', 'data', 'docs', 'engineering', 'design', 'general'];

/** Office areas: 0 top-left, 1 top-right, 2 bottom-left, 3 bottom-right (permanent), 4 = the
 *  temporary project group (shared, desks not persistent). */
export const PERMANENT_AREAS = 4;
export const TEMP_AREA = 4;

export interface DepartmentInfo {
  id: string;
  /** display name: the user's name for it, else the folder name (never invented) */
  name: string;
  /** basename of the project root */
  folderName: string;
  /** normalized project root (git root or cwd), the department key */
  projectKey: string;
  cwd: string;
  theme: DepartmentTheme;
  themeSource: 'auto' | 'user';
  /** 0..3 permanent area, 4 temporary project group, undefined = no area right now */
  area?: number;
  /** the user fixed this department's area (never given away) */
  pinned: boolean;
  /** home / Desktop / Downloads / temp dirs: always the temporary project group */
  temporary: boolean;
  createdAt: number;
  lastActiveAt: number;
}

/**
 * Wardrobe override (docs/OFFICE.md §1.6). Values are names / indices of the engine's
 * appearance tables (`APPEARANCE_CHOICES`); skin tone is not overridable (it is part of the
 * person, not of the clothes).
 */
export interface AppearanceOverride {
  hairStyle?: string;
  hair?: number;
  shirt?: number;
  pants?: number;
  shoes?: number;
  accessory?: string;
  accColor?: number;
  beard?: boolean;
}

/**
 * What the wardrobe can choose from — mirrors the engine's appearance tables (a unit test keeps
 * them in sync). The main process validates `staff:edit` against it; the UI builds the wardrobe
 * from it.
 */
export const APPEARANCE_LIMITS = {
  hairStyle: ['short', 'long', 'bun', 'curly', 'spiky', 'bob', 'bald', 'ponytail'],
  hair: 12,
  shirt: 16,
  pants: 6,
  shoes: 4,
  accessory: ['none', 'glasses', 'headphones', 'cap', 'beanie', 'bow', 'shades'],
  accColor: 8
} as const;

/** Keep only valid wardrobe fields (unknown keys, out-of-range indices and wrong types dropped);
 *  undefined when nothing valid is left. */
export function sanitizeAppearance(input: unknown): AppearanceOverride | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const i = input as Record<string, unknown>;
  const out: AppearanceOverride = {};
  const idx = (v: unknown, n: number): number | undefined =>
    typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < n ? v : undefined;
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

export type WalkStyle = 'brisk' | 'steady' | 'bouncy' | 'leisurely';
export type BreakSpot = 'sofa' | 'window' | 'coffee' | 'books' | 'water';
export type RestHabit = 'nap' | 'read' | 'phone' | 'stretch';
export type SignatureItem = 'mug' | 'plant' | 'photo' | 'figurine' | 'headphones' | 'notebook' | 'snack';

export interface StaffTraits {
  walk: WalkStyle;
  /** where the person likes to spend breaks (~60% of breaks) */
  breakSpot: BreakSpot;
  restHabit: RestHabit;
  /** on the desk from day one */
  signature: SignatureItem;
}

export interface DeliveryRecord {
  at: number;
  kind: DeliveryKind;
  /** first lines of the final reply, <= 200 chars */
  summary?: string;
  /** verified files (openable again from the profile) */
  items?: DeliveryItem[];
}

export interface StaffInfo {
  id: string;
  departmentId: string;
  kind: 'staff' | 'intern';
  /** interns: the subagent type they are hired for ("Explore", "general-purpose", …) */
  internType?: string;
  /** seat order inside the department (staff) / per intern type (interns): 0, 1, 2, … */
  slot: number;
  /** current display name (custom, or the generated one for the current locale) */
  name: string;
  customName: boolean;
  title: string;
  titleSource: 'auto' | 'user';
  /** appearance seed (the first bound session's avatarSeed: looks carry over on upgrade) */
  seed: number;
  appearance?: AppearanceOverride;
  traits: StaffTraits;
  hiredAt: number;
  /** distinct local days with activity */
  workDays: number;
  /** turns that ended normally (same rule as deliveries) */
  tasksDone: number;
  kindCounts: Partial<Record<DeliveryKind, number>>;
  /** newest first, <= 10 */
  recent: DeliveryRecord[];
  lastWorkedAt?: number;
  /** the present agent bound to this person right now (undefined = not in the office) */
  presentAgentId?: AgentId;
  /**
   * (v0.3.0) Where the person is (docs/OFFICE.md §8, "the team is always in"). Absent: the
   * producer predates it, and a person without a session is not drawn (as before 0.3.0).
   */
  presence?: StaffPresence;
}

/**
 * (v0.3.0) A person's presence in the office:
 * - 'unbound' — in the office without a session: monitor dark, grey name tag, never counted as
 *   working; hangs out at a break spot or at their own desk (the existing idle looks only)
 * - 'bound'   — a session is attached (`presentAgentId`): that session's agent is this person
 * - 'offDuty' — gone home. The office engine also sends 'unbound' people home at night
 *   (sim/presence.ts), so producers normally send only 'unbound' / 'bound'.
 */
export type StaffPresence = 'unbound' | 'bound' | 'offDuty';

export interface StaffDirectory {
  departments: DepartmentInfo[];
  staff: StaffInfo[];
  /** epoch ms the app started recording staff history (shown as "记录始于") */
  recordingSince: number;
  /**
   * true while the staff record can't be read: the directory is still shown, but nothing is
   * hired or migrated and every edit is refused with 'staff:unavailable' (no fake "saved").
   */
  readOnly?: boolean;
}

/* ------------------------------------------------------------------ traits */

/** Small deterministic PRNG (mulberry32) so main, engine and UI derive the same traits. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(r: () => number, list: readonly T[]): T {
  return list[Math.min(list.length - 1, Math.floor(r() * list.length))]!;
}

const WALKS: readonly WalkStyle[] = ['brisk', 'steady', 'bouncy', 'leisurely'];
const BREAKS: readonly BreakSpot[] = ['sofa', 'window', 'coffee', 'books', 'water'];
const HABITS: readonly RestHabit[] = ['nap', 'read', 'phone', 'stretch'];
const SIGNATURES: readonly SignatureItem[] = ['mug', 'plant', 'photo', 'figurine', 'headphones', 'notebook', 'snack'];

/** Stable personality from the appearance seed (salted so it is independent of the look). */
export function traitsOf(seed: number): StaffTraits {
  const r = rng((seed ^ 0x5bd1e995) >>> 0);
  return { walk: pick(r, WALKS), breakSpot: pick(r, BREAKS), restHabit: pick(r, HABITS), signature: pick(r, SIGNATURES) };
}

/* -------------------------------------------------------------- desk items */

export type DeskItem =
  | { kind: 'signature'; id: SignatureItem }
  | { kind: 'tenure3' | 'tenure10' | 'tenure30'; id: string }
  | { kind: 'pile'; size: 1 | 2 | 3 };

const TENURE_3 = ['succulent', 'stickyWall', 'deskToy'] as const;
const TENURE_10 = ['photo', 'postcard', 'bigPlant'] as const;
const TENURE_30 = ['trophy', 'figurine', 'bonsai'] as const;

/**
 * What lies on a person's desk (docs/OFFICE.md §1.5) — everything backed by real history:
 * the signature item from day one, one more thing at 3 / 10 / 30 work days, and the pile of
 * finished work (1–9 / 10–49 / 50+ tasks). Interns have no desk: [].
 */
export function deskItemsOf(s: Pick<StaffInfo, 'kind' | 'seed' | 'traits' | 'workDays' | 'tasksDone'>): DeskItem[] {
  if (s.kind !== 'staff') return [];
  const r = rng((s.seed ^ 0x27d4eb2f) >>> 0);
  const t3 = pick(r, TENURE_3);
  const t10 = pick(r, TENURE_10);
  const t30 = pick(r, TENURE_30);
  const items: DeskItem[] = [{ kind: 'signature', id: s.traits.signature }];
  if (s.workDays >= 3) items.push({ kind: 'tenure3', id: t3 });
  if (s.workDays >= 10) items.push({ kind: 'tenure10', id: t10 });
  if (s.workDays >= 30) items.push({ kind: 'tenure30', id: t30 });
  if (s.tasksDone >= 50) items.push({ kind: 'pile', size: 3 });
  else if (s.tasksDone >= 10) items.push({ kind: 'pile', size: 2 });
  else if (s.tasksDone >= 1) items.push({ kind: 'pile', size: 1 });
  return items;
}

/* ------------------------------------------------------------ themes/titles */

// English keywords only count as whole words (no letter on either side), so 'quickstart',
// 'gui-tools', 'heredoc', 'crash-reporter' or 'metadata-service' don't pick a theme by accident.
// Chinese keywords stay substrings: Chinese folder names have no word breaks.
const word = (alts: string): string => `(?<![a-z])(?:${alts})(?![a-z])`;
const THEME_WORDS: readonly [DepartmentTheme, RegExp][] = [
  ['finance', new RegExp(`财务|会计|账|报销|发票|${word('finance|accounting|accountant|ledgers?|invoices?|invoicing|budgets?|billing|bookkeeping|expenses?')}`, 'i')],
  ['data', new RegExp(`数据|分析|报表|统计|${word('data|analytics?|analysis|reports?|reporting|metrics?|dashboards?|bi')}`, 'i')],
  ['docs', new RegExp(`文档|文案|写作|翻译|${word('docs?|documentation|writing|wiki|notes|blog|manuals?|handbook')}`, 'i')],
  ['design', new RegExp(`设计|视觉|${word('design|designs|figma|ui|ux|arts?|artwork')}`, 'i')]
];

/**
 * Auto theme (docs/OFFICE.md §3.4): keywords in the department / folder name first, then the
 * department's most frequent delivery kind. Decoration only — never a claim about work.
 */
export function autoTheme(name: string, kindCounts: Partial<Record<DeliveryKind, number>>): DepartmentTheme {
  for (const [theme, re] of THEME_WORDS) if (re.test(name)) return theme;
  let best: DeliveryKind | undefined;
  let bestN = 0;
  for (const k of ['sheet', 'doc', 'slides', 'image', 'code'] as const) {
    const n = kindCounts[k] ?? 0;
    if (n > bestN) {
      best = k;
      bestN = n;
    }
  }
  switch (best) {
    case 'sheet':
      return 'finance';
    case 'doc':
    case 'slides':
      return 'docs';
    case 'code':
      return 'engineering';
    case 'image':
      return 'design';
    default:
      return 'general';
  }
}

const TITLES: Record<DepartmentTheme, { 'zh-CN': string; en: string }> = {
  finance: { 'zh-CN': '财务助理', en: 'Finance assistant' },
  data: { 'zh-CN': '数据分析师', en: 'Data analyst' },
  docs: { 'zh-CN': '文档助理', en: 'Documentation assistant' },
  engineering: { 'zh-CN': '工程师', en: 'Engineer' },
  design: { 'zh-CN': '设计师', en: 'Designer' },
  general: { 'zh-CN': '助理', en: 'Assistant' }
};

export function autoTitle(theme: DepartmentTheme, kind: 'staff' | 'intern', internType: string | undefined, locale: Locale): string {
  if (kind === 'intern') {
    const type = internType && internType !== 'general-purpose' ? internType : '';
    if (locale === 'zh-CN') return type ? `实习生（${type}）` : '实习生';
    return type ? `Intern (${type})` : 'Intern';
  }
  return TITLES[theme][locale];
}

/** Desk index (0..3) of a staff member inside the department's permanent area; slots >= 4 have
 *  no permanent desk (temporary project group or overflow). */
export function deskIndexOf(slot: number): number | undefined {
  return slot >= 0 && slot < 4 ? slot : undefined;
}

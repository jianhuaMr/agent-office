/**
 * Synthetic states for the visual baseline (scripts/visual-baseline.mjs). Everything here is
 * made up: placeholder names, fictional folders, fixed seeds. `at` is the local wall-clock time
 * the renderer's Date is fixed to ([hour, minute] on a fixed date); the epoch is computed in the
 * page, so the time of day is the same whatever the machine's time zone.
 */

/** @typedef {import('../../src/shared/types').AgentSnapshot} AgentSnapshot */
/** @typedef {import('../../src/shared/staff').StaffDirectory} StaffDirectory */
/** @typedef {import('../../src/shared/staff').StaffTraits} StaffTraits */
/** @typedef {import('../../src/shared/staff').DepartmentTheme} DepartmentTheme */
/** @typedef {{ at: [number, number]; agents: AgentSnapshot[]; staff: StaffDirectory }} VisualState */

/** @type {readonly { id: string; name: string; theme: DepartmentTheme; area: number }[]} */
const DEPARTMENTS = [
  { id: 'dept-a', name: 'Alpha', theme: 'finance', area: 0 },
  { id: 'dept-b', name: 'Beta', theme: 'data', area: 1 },
  { id: 'dept-c', name: 'Gamma', theme: 'docs', area: 2 },
  { id: 'dept-d', name: 'Delta', theme: 'engineering', area: 3 }
];

/** two people per department, fixed seeds and traits */
/** @type {readonly { id: string; dept: string; slot: number; name: string; seed: number; traits: StaffTraits }[]} */
const STAFF = [
  { id: 's-a0', dept: 'dept-a', slot: 0, name: 'Ann', seed: 101, traits: { walk: 'brisk', breakSpot: 'coffee', restHabit: 'read', signature: 'mug' } },
  { id: 's-a1', dept: 'dept-a', slot: 1, name: 'Bo', seed: 102, traits: { walk: 'steady', breakSpot: 'window', restHabit: 'phone', signature: 'plant' } },
  { id: 's-b0', dept: 'dept-b', slot: 0, name: 'Cy', seed: 103, traits: { walk: 'bouncy', breakSpot: 'sofa', restHabit: 'nap', signature: 'photo' } },
  { id: 's-b1', dept: 'dept-b', slot: 1, name: 'Di', seed: 104, traits: { walk: 'leisurely', breakSpot: 'books', restHabit: 'stretch', signature: 'notebook' } },
  { id: 's-c0', dept: 'dept-c', slot: 0, name: 'Ed', seed: 105, traits: { walk: 'steady', breakSpot: 'water', restHabit: 'read', signature: 'headphones' } },
  { id: 's-c1', dept: 'dept-c', slot: 1, name: 'Fay', seed: 106, traits: { walk: 'brisk', breakSpot: 'coffee', restHabit: 'phone', signature: 'snack' } },
  { id: 's-d0', dept: 'dept-d', slot: 0, name: 'Gus', seed: 107, traits: { walk: 'bouncy', breakSpot: 'window', restHabit: 'nap', signature: 'figurine' } },
  { id: 's-d1', dept: 'dept-d', slot: 1, name: 'Hal', seed: 108, traits: { walk: 'steady', breakSpot: 'sofa', restHabit: 'stretch', signature: 'mug' } }
];

const T0 = 1_760_000_000_000;

/** @param {string} name */
const folder = (name) => `/work/${name.toLowerCase()}`;

/** @param {Record<string, string>} present staff id -> agent id @returns {StaffDirectory} */
function directory(present) {
  return {
    recordingSince: T0 - 30 * 86_400_000,
    departments: DEPARTMENTS.map((d) => ({
      id: d.id,
      name: d.name,
      folderName: d.name.toLowerCase(),
      projectKey: folder(d.name),
      cwd: folder(d.name),
      theme: d.theme,
      themeSource: 'user',
      area: d.area,
      pinned: true,
      temporary: false,
      createdAt: T0 - 20 * 86_400_000,
      lastActiveAt: T0
    })),
    staff: STAFF.map((s) => {
      const agentId = present[s.id];
      return {
        id: s.id,
        departmentId: s.dept,
        kind: /** @type {const} */ ('staff'),
        slot: s.slot,
        name: s.name,
        customName: true,
        title: 'Colleague',
        titleSource: /** @type {const} */ ('user'),
        seed: s.seed,
        traits: s.traits,
        hiredAt: T0 - 20 * 86_400_000,
        workDays: 4,
        tasksDone: 3,
        kindCounts: {},
        recent: [],
        ...(agentId ? { presentAgentId: agentId } : {})
      };
    })
  };
}

/** @param {string} staffId @param {'working' | 'waiting'} status @returns {AgentSnapshot} */
function agent(staffId, status) {
  const s = STAFF.find((x) => x.id === staffId);
  const d = DEPARTMENTS.find((x) => x.id === s?.dept);
  if (!s || !d) throw new Error(`no staff ${staffId}`);
  const cwd = folder(d.name);
  const id = `vis-${staffId}`;
  return {
    id,
    sessionId: id,
    kind: 'main',
    origin: 'cli',
    displayName: s.name,
    avatarSeed: s.seed,
    project: { key: cwd, cwd, name: d.name.toLowerCase() },
    status,
    activity: status === 'working' ? 'writing' : 'none',
    statusSince: 0,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    counters: { toolCalls: 0, edits: 0, commands: 0, errors: 0, turns: 1 },
    createdAt: 0,
    lastActivityAt: 0,
    staffId,
    departmentId: d.id,
    ...(status === 'working' ? { currentTool: { id: `${id}-t`, name: 'Edit', activity: 'writing', summary: 'notes.md', startedAt: 0 } } : {}),
    ...(status === 'waiting' ? { waiting: { reason: 'permission', certain: true, message: 'Bash: placeholder' } } : {})
  };
}

/** @param {[number, number]} at @param {[string, 'working' | 'waiting'][]} cast @returns {VisualState} */
function state(at, cast) {
  const agents = cast.map(([sid, st]) => agent(sid, st));
  /** @type {Record<string, string>} */
  const present = {};
  for (const a of agents) if (a.staffId) present[a.staffId] = a.id;
  return { at, agents, staff: directory(present) };
}

/**
 * name -> state. The agents' times (statusSince etc.) are 0 here: the script sets them relative
 * to the fixed clock before handing them to the engine.
 * @type {Record<string, VisualState>}
 */
export const VISUAL_STATES = {
  empty: state([10, 30], []),
  day: state(
    [10, 30],
    [
      ['s-a0', 'working'],
      ['s-b0', 'working'],
      ['s-b1', 'working'],
      ['s-d0', 'working'],
      ['s-c0', 'waiting']
    ]
  ),
  night: state(
    [22, 30],
    [
      ['s-a0', 'working'],
      ['s-d1', 'working']
    ]
  )
};

/**
 * WP2 engine playground — full-window canvas + floating control panel. Works in a plain browser
 * (no `window.office`). URL params (deterministic screenshots):
 *   ?scene=office|widget &preset=showcase|crowd|story|empty|avatars|sprites &time=HH:MM &seed=1
 *   &step=<ms> &scale=<n> &select=<agentIndex> &locale=zh-CN|en &panel=0|1 &reduced=1 &sound=1
 *   (WP8) &preset=w1|w5|w20 — widget crews: 1 / 5 / 20 people with 1 waiting, 1 maybe waiting,
 *         1 error, 2 delivered, the rest working with Chinese live text (w1: one agent, &lone=
 *         working|waiting|delivered) · &focus=1 focus mode · &bg=0 transparent page background ·
 *         &preset=figures — every renderFigure pose for a few looks (&still=1 frozen)
 * (WP11) &preset=space — the demo departments (finance / data / docs / engineering) with a staff
 *         directory: 2 working, 1 waiting, 1 idle with a deliverable, absent veterans' desks
 *         (&temp=1 adds someone at the temporary group, &meeting=1 lights the meeting room)
 *       &preset=deliveries — the six deliverable kinds on desks ("×N" badges)
 *       &preset=tenure — desks after 0 / 3 / 10 / 30 work days (+ piles of finished work)
 * Exposes `window.__engine`, `window.__playground`; sets `window.__playgroundReady` after the
 * first frame. `preset=crowd` logs the average frame time over 5 s (`window.__perf`).
 */
import type { AgentActivity, AgentSnapshot, AgentStatus, Delivery, Locale, OfficeStats, ToolCall } from '@shared/types';
import { deliveryKindOf, primaryKind, type DeliveryItem, type DeliveryKind } from '@shared/delivery';
import { buildDemoDirectory, DEMO_DEPARTMENTS, demoPath } from '@shared/demoStaff';
import type { StaffDirectory } from '@shared/staff';
import { hashSeed, makeFakeAgent } from './mock/fakeAgents';
import { createOfficeEngine, FIGURE_SIZE, renderAvatarDataUrl, renderFigure } from './engine';
import type { FigurePose, OfficeEngine, SceneKind } from './engine/api';

interface PerfResult {
  frames: number;
  avgMs: number;
  maxMs: number;
  fps: number;
  seconds: number;
}

interface Playground {
  engine: OfficeEngine | null;
  agents: AgentSnapshot[];
  preset(name: string): void;
  setScene(scene: SceneKind): void;
  setTime(hours: number | null): void;
  push(): void;
  measurePerf(ms?: number): Promise<PerfResult>;
}

declare global {
  interface Window {
    __engine?: OfficeEngine;
    __playground?: Playground;
    __playgroundReady?: boolean;
    __perf?: PerfResult;
  }
}

const params = new URLSearchParams(location.search);
const num = (k: string): number | null => {
  const v = params.get(k);
  if (v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

let scene: SceneKind = params.get('scene') === 'widget' ? 'widget' : 'office';
const presetParam = params.get('preset') ?? 'showcase';
let locale: Locale = params.get('locale') === 'en' ? 'en' : 'zh-CN';
const seed = num('seed') ?? 1;
const showPanel = params.get('panel') !== '0';
let reduced = params.get('reduced') === '1';
let sound = params.get('sound') === '1';
const scaleParam = num('scale');
let focus = params.get('focus') === '1';
const transparentBg = params.get('bg') === '0';

// ------------------------------------------------------------------ clock (time=HH:MM)

const t0 = performance.now();
let fixedHours: number | null = null;
{
  const m = /^(\d{1,2}):(\d{2})$/.exec(params.get('time') ?? '');
  if (m) fixedHours = Number(m[1]) + Number(m[2]) / 60;
}
function baseEpoch(hours: number): number {
  const d = new Date();
  d.setHours(Math.floor(hours), Math.round((hours % 1) * 60), 0, 0);
  return d.getTime();
}
let clockBase = fixedHours !== null ? baseEpoch(fixedHours) : Date.now();
const clock = (): number => clockBase + (performance.now() - t0);

// ------------------------------------------------------------------ fake agents

const PROJECTS = [
  { cwd: '/home/dev/agent-office', name: 'agent-office' },
  { cwd: '/home/dev/pixel-art', name: 'pixel-art' },
  { cwd: '/home/dev/数据看板', name: '数据看板' },
  { cwd: '/home/dev/api-gateway', name: 'api-gateway' },
  { cwd: '/home/dev/blog', name: 'blog' }
] as const;

const NAMES = ['小橙', '阿蓝', 'Mochi', '豆豆', 'Pixel', '小米', 'Nova', '阿杰', 'Kiki', '糖糖', 'Leo', '小白', 'Ruby', '大熊', 'Iris', '七七', 'Toby', '南瓜', 'Zed', '花卷', 'Juno', '阿福', 'Momo', '可乐'];

const TOOLS: Record<AgentActivity, Omit<ToolCall, 'id' | 'startedAt' | 'activity'> | null> = {
  thinking: null,
  writing: { name: 'Edit', summary: 'src/engine/render/scene.ts' },
  reading: { name: 'Read', summary: 'docs/DESIGN.md' },
  searching: { name: 'Grep', summary: 'activityLabel' },
  running: { name: 'Bash', summary: 'npm test' },
  browsing: { name: 'WebFetch', summary: 'developer.mozilla.org' },
  delegating: { name: 'Agent', summary: '调研现有代码结构' },
  planning: { name: 'TodoWrite', summary: '4 todos' },
  asking: { name: 'AskUserQuestion', summary: 'Which layout do you prefer?' },
  tooling: { name: 'mcp__github__create_issue', summary: 'github: create issue' },
  none: null
};

const WORKING: AgentActivity[] = ['thinking', 'writing', 'reading', 'searching', 'running', 'browsing', 'delegating', 'planning', 'asking', 'tooling'];
const STATUSES: AgentStatus[] = ['working', 'waiting', 'done', 'idle', 'resting', 'error'];

let serial = 0;

interface MkOpts {
  id?: string;
  name?: string;
  project?: number;
  status: AgentStatus;
  activity?: AgentActivity;
  /** seconds since the status started */
  age?: number;
  extra?: Partial<AgentSnapshot>;
}

function mk(o: MkOpts): AgentSnapshot {
  const id = o.id ?? `pg-${++serial}`;
  const p = PROJECTS[(o.project ?? 0) % PROJECTS.length]!;
  const now = clock();
  const activity: AgentActivity = o.status === 'working' ? o.activity ?? 'thinking' : 'none';
  const tool = o.status === 'working' ? TOOLS[activity] : null;
  return makeFakeAgent(
    {
      id,
      displayName: o.name ?? NAMES[hashSeed(id) % NAMES.length]!,
      project: { key: p.cwd, cwd: p.cwd, name: p.name },
      status: o.status,
      activity,
      statusSince: now - (o.age ?? 60) * 1000,
      lastActivityAt: now - 5000,
      currentTool: tool ? { id: `${id}-t`, activity, startedAt: now - 2000, ...tool } : undefined,
      ...o.extra
    },
    now
  );
}

function stamp(a: AgentSnapshot, patch: Partial<AgentSnapshot>): AgentSnapshot {
  const now = clock();
  const next: AgentSnapshot = { ...a, ...patch, lastActivityAt: now };
  if (patch.status && patch.status !== a.status && patch.statusSince === undefined) next.statusSince = now;
  if (next.status !== 'working') {
    next.activity = 'none';
    next.currentTool = undefined;
  } else if (patch.activity && patch.currentTool === undefined) {
    const tool = TOOLS[patch.activity];
    next.currentTool = tool ? { id: `${a.id}-t${++serial}`, activity: patch.activity, startedAt: now, ...tool } : undefined;
  }
  return next;
}

function showcase(): AgentSnapshot[] {
  const list: AgentSnapshot[] = [];
  let n = 0;
  const name = (): string => NAMES[n++ % NAMES.length]!;
  // every working activity, spread over the pods
  WORKING.forEach((activity, i) => {
    list.push(mk({ id: `sc-${activity}`, name: name(), project: i % 4, status: 'working', activity, age: 40 }));
  });
  const planner = list.find((a) => a.activity === 'planning')!;
  planner.todos = [
    { content: '设计像素办公室地图', status: 'completed' },
    { content: 'Director: status → behaviour', status: 'completed' },
    { content: '夜间灯光与显示器辉光', status: 'in_progress', activeForm: '调灯光' },
    { content: 'Widget island + chip', status: 'pending' }
  ];
  list.push(mk({ id: 'sc-waiting', name: name(), project: 0, status: 'waiting', age: 20, extra: { waiting: { reason: 'permission', certain: true, message: 'Bash: rm -rf dist' } } }));
  list.push(mk({ id: 'sc-unsure', name: name(), project: 1, status: 'waiting', age: 25, extra: { waiting: { reason: 'unknown', certain: false } } }));
  list.push(
    mk({ id: 'sc-done', name: name(), project: 2, status: 'done', age: 3, extra: { delivery: { at: clock() - 3000, durationSec: 210, summary: '修好了登录页的跳转问题', edits: 2, commands: 3 } } })
  );
  // (WP8) a delivery nobody has looked at for a while: stays at the desk holding it, no lounge
  list.push(
    mk({ id: 'sc-delivered', name: name(), project: 1, status: 'idle', age: 400, extra: { delivery: { at: clock() - 400_000, durationSec: 95, summary: 'Updated the changelog', edits: 1, commands: 0 } } })
  );
  list.push(mk({ id: 'sc-idle', name: name(), project: 3, status: 'idle', age: 12 }));
  list.push(mk({ id: 'sc-lounge', name: name(), project: 1, status: 'idle', age: 200 }));
  list.push(mk({ id: 'sc-resting', name: name(), project: 2, status: 'resting', age: 900 }));
  list.push(mk({ id: 'sc-error', name: name(), project: 3, status: 'error', age: 8 }));
  // approval-waiting office agent
  list.push(
    mk({
      id: 'sc-approval',
      name: name(),
      project: 0,
      status: 'waiting',
      age: 15,
      extra: {
        origin: 'office',
        capabilities: { canMessage: true, canInterrupt: true, canApprove: true },
        waiting: {
          reason: 'permission',
          certain: true,
          message: 'Edit src/main/index.ts',
          approval: { requestId: 'req-1', toolName: 'Edit', summary: 'src/main/index.ts', input: {}, createdAt: clock() - 15_000 }
        }
      }
    })
  );
  // an intern next to the delegating parent
  const parent = list.find((a) => a.activity === 'delegating')!;
  list.push(
    mk({
      id: 'sc-intern',
      name: '实习生 · Explore',
      project: WORKING.indexOf('delegating') % 4,
      status: 'working',
      activity: 'reading',
      age: 30,
      extra: { kind: 'subagent', parentId: parent.id, sessionId: parent.sessionId, subagentId: 'a1', role: 'Explore' }
    })
  );
  list.forEach((a, i) => {
    a.lastText = i % 3 === 0 ? '好的，我先看一下现有的代码结构。' : 'Let me check the tests first.';
  });
  return list;
}

function crowd(): AgentSnapshot[] {
  const list: AgentSnapshot[] = [];
  let r = (seed * 2654435761) >>> 0;
  const rnd = (): number => {
    r = (r + 0x6d2b79f5) >>> 0;
    let t = r;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const n = Math.max(1, Math.min(60, num('n') ?? 20));
  for (let i = 0; i < n; i++) {
    const roll = rnd();
    const status: AgentStatus = roll < 0.55 ? 'working' : roll < 0.65 ? 'waiting' : roll < 0.72 ? 'done' : roll < 0.85 ? 'idle' : roll < 0.93 ? 'resting' : 'error';
    const activity = WORKING[Math.floor(rnd() * WORKING.length)]!;
    list.push(mk({ id: `cr-${i}`, name: NAMES[i % NAMES.length], project: Math.floor(rnd() * 5), status, activity, age: status === 'idle' ? (rnd() < 0.5 ? 10 : 120) : 30 }));
  }
  // two interns
  list.push(mk({ id: 'cr-i1', name: '实习生', project: list[0]!.project.cwd === PROJECTS[0].cwd ? 0 : 1, status: 'working', activity: 'searching', extra: { kind: 'subagent', parentId: list[0]!.id } }));
  list[list.length - 1]!.project = list[0]!.project;
  return list;
}

// ------------------------------------------------------------------ (WP11) the staffed office

function delivery(cwd: string, files: readonly string[], kind?: DeliveryKind): Delivery {
  const items: DeliveryItem[] = files.map((name) => ({ path: demoPath(cwd, name), name, kind: deliveryKindOf(name) }));
  return { at: clock() - 4 * 60_000, durationSec: 95, edits: files.length, commands: 1, kind: kind ?? primaryKind(items), items, summary: files[0] ?? '' };
}

/** an agent of a demo department (cwd of DEMO_DEPARTMENTS[dept]) */
function staffed(id: string, name: string, dept: number, status: AgentStatus, extra: Partial<AgentSnapshot> = {}, activity?: AgentActivity, age = 60): AgentSnapshot {
  const d = DEMO_DEPARTMENTS[dept]!;
  const a = mk({ id, name, status, activity, age, extra });
  const folder = d.cwd.split('/').pop()!;
  a.project = { key: d.cwd, cwd: d.cwd, name: folder };
  a.createdAt = clock() - 3_600_000 + Number(id.replace(/\D/g, '') || 0) * 1000;
  return a;
}

function spaceCrew(): AgentSnapshot[] {
  const F = DEMO_DEPARTMENTS[0]!.cwd;
  const list = [
    staffed('sp-1', '花花', 0, 'working', {}, 'writing'),
    staffed('sp-2', '小橙', 0, 'idle', { delivery: delivery(F, ['12月对账表.xlsx']) }, undefined, 240),
    staffed('sp-3', '阿蓝', 1, 'waiting', { waiting: { reason: 'permission', message: 'Bash: python report.py', certain: true } }, undefined, 150),
    staffed('sp-4', 'Mochi', 2, 'working', {}, 'reading')
  ];
  if (params.get('temp') === '1') {
    const t = mk({ id: 'sp-5', name: 'Nova', status: 'working', activity: 'running' });
    t.project = { key: '/work/demo-scratch', cwd: '/work/demo-scratch', name: 'demo-scratch' };
    list.push(t);
  }
  return list;
}

function deliveriesCrew(): AgentSnapshot[] {
  const F = DEMO_DEPARTMENTS[0]!.cwd;
  const D = DEMO_DEPARTMENTS[1]!.cwd;
  return [
    staffed('dl-1', '花花', 0, 'idle', { delivery: delivery(F, ['12月对账表.xlsx']) }, undefined, 240),
    staffed('dl-2', '小橙', 0, 'idle', { delivery: delivery(F, ['员工手册.docx', '入职指南.docx', '流程说明.pdf']) }, undefined, 240),
    staffed('dl-3', '阿蓝', 0, 'idle', { delivery: delivery(F, ['季度分析.pptx']) }, undefined, 240),
    staffed('dl-4', 'Mochi', 0, 'idle', { delivery: delivery(F, ['销售趋势.png', '客户分层.png']) }, undefined, 240),
    staffed('dl-5', '豆豆', 1, 'idle', { delivery: delivery(D, ['checkout.ts']) }, undefined, 240),
    staffed('dl-6', 'Pixel', 1, 'idle', { delivery: { ...delivery(D, []), kind: 'note', items: [] } }, undefined, 240)
  ];
}

/**
 * Back from lunch, minus the behaviour: three desks hold a sheet, a document and a note while
 * nobody sits at them. Delivered people stay at their desk today (the people lane owns that), so
 * the playground hides those three (LUNCH_AWAY) and three colleagues idle in the lounge.
 */
const LUNCH_AWAY = ['ln-1', 'ln-2', 'ln-3'];

function lunchCrew(): AgentSnapshot[] {
  const F = DEMO_DEPARTMENTS[0]!.cwd;
  return [
    staffed('ln-1', '花花', 0, 'idle', { delivery: delivery(F, ['12月对账表.xlsx']) }, undefined, 1800),
    staffed('ln-2', '小橙', 0, 'idle', { delivery: delivery(F, ['员工手册.docx', '入职指南.docx']) }, undefined, 1800),
    staffed('ln-3', '阿蓝', 0, 'idle', { delivery: { ...delivery(F, []), kind: 'note', items: [] } }, undefined, 1800),
    staffed('ln-4', 'Mochi', 1, 'idle', {}, undefined, 1800),
    staffed('ln-5', 'Nova', 2, 'idle', {}, undefined, 1800),
    staffed('ln-6', 'Kiki', 3, 'idle', {}, undefined, 1800)
  ];
}

/** (playground only) take the lunch preset's delivered people out of the picture */
function hideLunchAway(): void {
  const sim = (engine as unknown as { sim?: { actors: Map<string, { hidden: boolean }> } } | null)?.sim;
  for (const id of LUNCH_AWAY) {
    const a = sim?.actors.get(id);
    if (a) a.hidden = true;
  }
}

function tenureCrew(): AgentSnapshot[] {
  return ['小米', 'Nova', '阿杰', 'Kiki'].map((name, i) => staffed(`tn-${i + 1}`, name, 0, 'working', {}, 'thinking'));
}

/** bind the agents to the demo directory (staffId / departmentId on the snapshots) */
function withDirectory(list: AgentSnapshot[]): { list: AgentSnapshot[]; dir: StaffDirectory } {
  const { directory, byAgent } = buildDemoDirectory(list, clock(), locale);
  if (currentPreset === 'tenure') {
    // desks after 0 / 3 / 10 / 30 work days, with 0 / 5 / 20 / 60 finished tasks
    const days = [0, 3, 10, 30];
    const tasks = [0, 5, 20, 60];
    for (const st of directory.staff) {
      const i = list.findIndex((a) => a.id === st.presentAgentId);
      if (i >= 0) {
        st.workDays = days[i] ?? 0;
        st.tasksDone = tasks[i] ?? 0;
      }
    }
  }
  return { list: list.map((a) => ({ ...a, ...(byAgent[a.id] ?? {}) })), dir: directory };
}

let directory: StaffDirectory | null = null;

// ------------------------------------------------------------------ (WP8) widget crews

const LIVE_TEXTS = [
  '先把 parser 的错误分支拆出来，再补上对应的单元测试',
  '这个组件的 props 太多了，考虑拆成两个小组件',
  '测试里的时间要用假时钟，不然会偶发失败',
  'The flaky test comes from a race in the watcher; adding a settle delay',
  '看了一下日志，是缓存没有在切换项目时清空',
  '把重复的格式化逻辑提到 utils 里统一处理',
  'Let me check how the router handles trailing slashes first',
  '先确认一下接口返回的分页字段，再改前端',
  '数据库迁移需要先备份，我写一个回滚脚本',
  '这里的正则会误伤中文标点，换成 Unicode 属性类'
];

const CREW_ACTS: AgentActivity[] = ['writing', 'thinking', 'running', 'reading', 'searching', 'writing', 'planning', 'thinking', 'browsing', 'running'];

/**
 * A widget crew of `n` people (WIDGET.md §9): 1 waiting (2.5 min, so the pulse shows), 1 maybe
 * waiting, 1 error, 2 delivered, everybody else working with live text — in that order of
 * creation shuffled a little, so seating has to sort them.
 */
function crew(n: number): AgentSnapshot[] {
  const now = clock();
  const list: AgentSnapshot[] = [];
  const working = (i: number, name: string): AgentSnapshot => {
    const activity = CREW_ACTS[i % CREW_ACTS.length]!;
    const live = i % 4 === 3 ? undefined : { text: LIVE_TEXTS[i % LIVE_TEXTS.length]!, kind: (i % 2 ? 'thinking' : 'text') as 'thinking' | 'text', at: now - (i * 7 + 2) * 1000 };
    return mk({ id: `crew-${i}`, name, project: i % 5, status: 'working', activity, age: 40 + i * 13, extra: { liveText: live, turnStartedAt: now - (40 + i * 13) * 1000 } });
  };
  const waiting = mk({
    id: 'crew-waiting',
    name: '阿蓝',
    project: 0,
    status: 'waiting',
    age: 150,
    extra: { waiting: { reason: 'permission', certain: true, message: 'Bash npm publish' }, currentTool: { id: 'cw-t', name: 'Bash', activity: 'running', summary: 'npm publish', startedAt: now - 150_000 } }
  });
  const maybe = mk({
    id: 'crew-maybe',
    name: '豆豆',
    project: 1,
    status: 'waiting',
    age: 35,
    extra: { waiting: { reason: 'unknown', certain: false }, currentTool: { id: 'cm-t', name: 'Bash', activity: 'running', summary: 'rm -rf build', startedAt: now - 35_000 } }
  });
  const error = mk({ id: 'crew-error', name: '小米', project: 2, status: 'error', age: 50, extra: { lastError: 'API Error: 529 overloaded' } });
  const delivered = (k: number): AgentSnapshot => {
    const at = now - (k === 0 ? 4 : 19) * 60_000;
    const files = k === 0 ? ['parser.ts', 'parser.test.ts', 'errors.ts'] : ['README.md'];
    return mk({
      id: `crew-delivered-${k}`,
      name: k === 0 ? 'Mochi' : '糖糖',
      project: 3 + k,
      status: 'idle',
      age: (now - at) / 1000,
      extra: {
        delivery: {
          ...delivery(PROJECTS[3 + k]!.cwd, files),
          at,
          durationSec: k === 0 ? 252 : 96,
          summary: k === 0 ? '重构了 parser 的错误处理，并补上 6 个测试' : 'Updated the README install section',
          edits: k === 0 ? 3 : 1,
          commands: k === 0 ? 5 : 0,
          files
        }
      }
    });
  };
  if (n <= 1) {
    const lone = params.get('lone');
    if (lone === 'waiting') return [waiting];
    if (lone === 'delivered') return [delivered(0)];
    return [working(0, '小橙')];
  }
  const special = [waiting, maybe, error, delivered(0), delivered(1)];
  const names = ['小橙', 'Pixel', 'Nova', '阿杰', 'Kiki', 'Leo', '小白', 'Ruby', '大熊', 'Iris', '七七', 'Toby', '南瓜', 'Zed', '花卷', 'Juno', '阿福'];
  for (let i = 0; list.length + special.length < n; i++) list.push(working(i, names[i % names.length]!));
  // interleave so the input order is not already the priority order
  const out: AgentSnapshot[] = [];
  let w = 0;
  let sp = 0;
  while (out.length < n) {
    if (w < list.length && (out.length % 3 !== 1 || sp >= special.length)) out.push(list[w++]!);
    else if (sp < special.length) out.push(special[sp++]!);
    else break;
  }
  return out;
}

function statsFor(list: AgentSnapshot[]): OfficeStats {
  const c = (p: (a: AgentSnapshot) => boolean): number => list.filter(p).length;
  return {
    working: c((a) => a.status === 'working'),
    waiting: c((a) => a.status === 'waiting'),
    idle: c((a) => a.status === 'done' || a.status === 'idle' || a.status === 'resting'),
    offline: c((a) => a.status === 'offline'),
    total: list.length,
    today: {
      usage: { input: 182_000, output: 96_500, cacheRead: 1_040_000, cacheWrite: 54_000 },
      toolCalls: 342 + list.length * 7,
      sessions: list.length,
      edits: 58,
      commands: 41,
      deliveries: 7
    }
  };
}

// ------------------------------------------------------------------ story (scripted 60 s)

interface StoryStep {
  at: number;
  run(): void;
}

let story: { start: number; steps: StoryStep[]; next: number } | null = null;

function storySteps(): StoryStep[] {
  const H = 'story-hero';
  const I = 'story-intern';
  const upd = (id: string, patch: Partial<AgentSnapshot>): void => {
    agents = agents.map((a) => (a.id === id ? stamp(a, patch) : a));
    push();
  };
  return [
    { at: 1, run: () => (agents.push(mk({ id: H, name: '小橙', project: 0, status: 'working', activity: 'thinking', age: 0 })), push()) },
    { at: 6, run: () => upd(H, { activity: 'reading', lastText: '先读一下设计文档。' }) },
    { at: 11, run: () => upd(H, { activity: 'writing', lastText: 'Editing the scene renderer…' }) },
    { at: 16, run: () => upd(H, { activity: 'running', lastText: '跑一下测试 npm test' }) },
    {
      at: 20,
      run: () => {
        upd(H, { activity: 'delegating', lastText: '派个实习生去查资料' });
        const hero = agents.find((a) => a.id === H)!;
        agents.push(mk({ id: I, name: '实习生 · Explore', project: 0, status: 'working', activity: 'searching', age: 0, extra: { kind: 'subagent', parentId: H, sessionId: hero.sessionId } }));
        push();
      }
    },
    { at: 27, run: () => upd(I, { activity: 'reading' }) },
    { at: 31, run: () => upd(I, { activity: 'writing' }) },
    { at: 35, run: () => ((agents = agents.filter((a) => a.id !== I)), push()) },
    { at: 38, run: () => upd(H, { status: 'waiting', waiting: { reason: 'permission', certain: true, message: 'Bash: git push' }, lastText: '需要你批准 git push' }) },
    { at: 43, run: () => upd(H, { status: 'done', waiting: undefined, lastText: '全部完成！' }) },
    { at: 46, run: () => upd(H, { status: 'idle', statusSince: clock() - 26_000 }) },
    { at: 54, run: () => upd(H, { status: 'resting' }) },
    { at: 59, run: () => upd(H, { status: 'offline' }) },
    { at: 64, run: () => preset('story') }
  ];
}

function tickStory(): void {
  if (!story) return;
  const t = (performance.now() - story.start) / 1000;
  while (story && story.next < story.steps.length && story.steps[story.next]!.at <= t) {
    const s = story.steps[story.next++]!;
    s.run();
  }
}

// ------------------------------------------------------------------ DOM

const style = document.createElement('style');
style.textContent = `
  html, body { margin: 0; height: 100%; overflow: hidden; background: #1b1820; color: #f2e9dc;
    font: 12px "PingFang SC","Microsoft YaHei","Noto Sans CJK SC",system-ui,sans-serif; }
  body.is-clear, body.is-clear.is-widget, html:has(> body.is-clear) { background: transparent !important; }
  #pg-figures { position: fixed; inset: 0; overflow: auto; padding: 12px; }
  #pg-figures table { border-collapse: collapse; }
  #pg-figures td, #pg-figures th { padding: 2px 6px; font-weight: 400; color: #8b7d93; text-align: left; font-size: 12px; }
  body.is-widget { background-color: #d9d4de;
    background-image: linear-gradient(45deg,#c4bccb 25%,transparent 25%),linear-gradient(-45deg,#c4bccb 25%,transparent 25%),
      linear-gradient(45deg,transparent 75%,#c4bccb 75%),linear-gradient(-45deg,transparent 75%,#c4bccb 75%);
    background-size: 16px 16px; background-position: 0 0,0 8px,8px -8px,-8px 0; }
  #pg-canvas { position: fixed; inset: 0; width: 100%; height: 100%; display: block; touch-action: none; }
  #pg-panel { position: fixed; top: 10px; right: 10px; width: 250px; max-height: calc(100% - 20px); overflow: auto;
    background: rgba(38,33,45,.94); border: 2px solid #120d14; border-radius: 6px; padding: 8px 10px; box-shadow: 0 4px 0 rgba(0,0,0,.35); }
  #pg-panel h3 { margin: 8px 0 4px; font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: #b9a7c9; }
  #pg-panel h3:first-child { margin-top: 0; }
  #pg-panel .row { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; margin-bottom: 4px; }
  #pg-panel button, #pg-panel select { font: inherit; color: #f2e9dc; background: #3b3346; border: 1px solid #120d14;
    border-radius: 3px; padding: 2px 6px; cursor: pointer; }
  #pg-panel button:hover { background: #4d4359; }
  #pg-panel input[type=range] { width: 100%; }
  #pg-panel .muted { color: #9d93a8; }
  #pg-avatars { position: fixed; inset: 0; overflow: auto; padding: 24px; display: grid;
    grid-template-columns: repeat(6, 1fr); gap: 16px; align-content: start; }
  #pg-avatars figure { margin: 0; display: flex; flex-direction: column; align-items: center; gap: 6px;
    background: #26212d; border: 2px solid #120d14; border-radius: 6px; padding: 10px; }
  #pg-avatars img { image-rendering: pixelated; background: #3a3244; border-radius: 4px; }
  #pg-avatars figcaption { font-size: 12px; color: #d9cfe3; }
`;
document.head.appendChild(style);

const root = document.getElementById('playground') ?? document.body;
const canvas = document.createElement('canvas');
canvas.id = 'pg-canvas';

let engine: OfficeEngine | null = null;
let agents: AgentSnapshot[] = [];
let currentPreset = presetParam;

function push(): void {
  if (!engine) return;
  if (directory) engine.setStaff(directory);
  engine.setAgents(agents.slice());
  engine.setStats(statsFor(agents));
  refreshAgentSelect();
}

function createEngine(): void {
  engine?.destroy();
  document.body.classList.toggle('is-widget', scene === 'widget');
  document.body.classList.toggle('is-clear', transparentBg);
  engine = createOfficeEngine({
    canvas,
    scene,
    locale,
    seed,
    reducedMotion: reduced,
    sound,
    scale: scaleParam ?? (scene === 'widget' ? 2 : 'auto'),
    now: clock,
    focusMode: focus
  });
  window.__engine = engine;
  engine.on('select', (id) => {
    selectedId = id;
    if (agentSelect && id) agentSelect.value = id;
  });
  engine.on('activate', (id) => engine?.follow(id));
  engine.on('openDelivery', (id) => console.log(`[pg] openDelivery ${id}`));
  engine.on('openDepartment', (id) => console.log(`[pg] openDepartment ${id}`));
  engine.on('openStaff', (id) => console.log(`[pg] openStaff ${id}`));
}

let selectedId: string | null = null;

function preset(name: string): void {
  currentPreset = name;
  story = null;
  directory = null;
  if (name === 'w1' || name === 'w5' || name === 'w20') agents = crew(Number(name.slice(1)));
  else if (name === 'crowd') agents = crowd();
  else if (name === 'space' || name === 'deliveries' || name === 'tenure' || name === 'lunch') {
    const r = withDirectory(name === 'space' ? spaceCrew() : name === 'deliveries' ? deliveriesCrew() : name === 'lunch' ? lunchCrew() : tenureCrew());
    agents = r.list;
    directory = r.dir;
  }
  else if (name === 'empty') agents = [];
  else if (name === 'story') {
    agents = [mk({ id: 'story-bg1', name: 'Mochi', project: 1, status: 'working', activity: 'writing' }), mk({ id: 'story-bg2', name: '阿蓝', project: 1, status: 'working', activity: 'reading' })];
    story = { start: performance.now(), steps: storySteps(), next: 0 };
  } else agents = showcase();
  createEngine();
  if (params.get('meeting') === '1') (engine as unknown as { setMeetingLights?: (on: boolean) => void } | null)?.setMeetingLights?.(true);
  push();
  if (name === 'lunch') hideLunchAway();
}

// ------------------------------------------------------------------ panel

let agentSelect: HTMLSelectElement | null = null;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, children: (Node | string)[] = []): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  Object.assign(e, props);
  for (const c of children) e.append(c);
  return e;
}

function button(label: string, fn: () => void): HTMLButtonElement {
  return el('button', { textContent: label, onclick: fn });
}

function refreshAgentSelect(): void {
  if (!agentSelect) return;
  const keep = agentSelect.value;
  agentSelect.replaceChildren(...agents.map((a) => el('option', { value: a.id, textContent: `${a.displayName} · ${a.status}${a.status === 'working' ? '/' + a.activity : ''}` })));
  if (agents.some((a) => a.id === keep)) agentSelect.value = keep;
}

function target(): AgentSnapshot | undefined {
  const id = agentSelect?.value ?? selectedId;
  return agents.find((a) => a.id === id);
}

function patchTarget(patch: Partial<AgentSnapshot>): void {
  const t = target();
  if (!t) return;
  agents = agents.map((a) => (a.id === t.id ? stamp(a, patch) : a));
  push();
}

function buildPanel(): HTMLElement {
  const statusSel = el('select', {}, STATUSES.map((s) => el('option', { value: s, textContent: s })));
  const actSel = el('select', {}, WORKING.map((s) => el('option', { value: s, textContent: s })));
  const projSel = el('select', {}, PROJECTS.map((p, i) => el('option', { value: String(i), textContent: p.name })));
  agentSelect = el('select');
  agentSelect.style.maxWidth = '100%';
  agentSelect.onchange = () => {
    const id = agentSelect?.value;
    if (id) {
      engine?.select(id);
      engine?.focus(id);
    }
  };
  const timeLabel = el('span', { className: 'muted' });
  const range = el('input', { type: 'range', min: '0', max: '24', step: '0.25', value: String(fixedHours ?? new Date().getHours()) });
  const setTimeLabel = (): void => {
    const h = Number(range.value);
    timeLabel.textContent = `${String(Math.floor(h) % 24).padStart(2, '0')}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`;
  };
  range.oninput = () => {
    setTime(Number(range.value));
    setTimeLabel();
  };
  setTimeLabel();
  const perfOut = el('div', { className: 'muted', textContent: '—' });
  const panel = el('div', { id: 'pg-panel' }, [
    el('h3', { textContent: 'Scene / preset' }),
    el('div', { className: 'row' }, [
      button('office', () => setScene('office')),
      button('widget', () => setScene('widget')),
      button(locale === 'en' ? 'EN' : '中文', function (this: HTMLButtonElement) {
        locale = locale === 'en' ? 'zh-CN' : 'en';
        this.textContent = locale === 'en' ? 'EN' : '中文';
        engine?.setLocale(locale);
      })
    ]),
    el('div', { className: 'row' }, ['showcase', 'space', 'deliveries', 'tenure', 'lunch', 'crowd', 'story', 'empty', 'w1', 'w5', 'w20'].map((p) => button(p, () => preset(p)))),
    el('h3', { textContent: 'Add agent' }),
    el('div', { className: 'row' }, [statusSel, actSel, projSel]),
    el('div', { className: 'row' }, [
      button('+ agent', () => {
        agents.push(mk({ project: Number(projSel.value), status: statusSel.value as AgentStatus, activity: actSel.value as AgentActivity, age: 0 }));
        push();
      }),
      button('+ 20 crowd', () => preset('crowd'))
    ]),
    el('h3', { textContent: 'Agent' }),
    el('div', { className: 'row' }, [agentSelect]),
    el('div', { className: 'row' }, [
      button('cycle activity', () => {
        const t = target();
        if (!t) return;
        const i = (WORKING.indexOf(t.activity) + 1) % WORKING.length;
        patchTarget({ status: 'working', activity: WORKING[i]!, lastText: `Now ${WORKING[i]}…` });
      }),
      button('subagent', () => {
        const t = target();
        if (!t) return;
        agents.push(mk({ name: '实习生', status: 'working', activity: 'searching', age: 0, project: PROJECTS.findIndex((p) => p.cwd === t.project.cwd), extra: { kind: 'subagent', parentId: t.id, sessionId: t.sessionId } }));
        push();
      })
    ]),
    el('div', { className: 'row' }, [
      button('work', () => patchTarget({ status: 'working', activity: 'thinking' })),
      button('wait', () => patchTarget({ status: 'waiting', waiting: { reason: 'permission', certain: true, message: 'Bash: npm publish' } })),
      button('maybe', () => patchTarget({ status: 'waiting', waiting: { reason: 'unknown', certain: false } })),
      button('finish', () => patchTarget({ status: 'done' })),
      button('deliver', () => patchTarget({ status: 'done', delivery: { at: clock(), durationSec: 95, summary: '完成了一轮修改', edits: 2, commands: 1 } })),
      button('ack', () => patchTarget({ delivery: undefined })),
      button('think', () => patchTarget({ status: 'working', activity: 'thinking', liveText: { text: LIVE_TEXTS[serial++ % LIVE_TEXTS.length]!, kind: 'thinking', at: clock() } })),
      button('error', () => patchTarget({ status: 'error' })),
      button('idle', () => patchTarget({ status: 'idle' })),
      button('rest', () => patchTarget({ status: 'resting' })),
      button('leave', () => patchTarget({ status: 'offline' })),
      button('remove', () => {
        const t = target();
        agents = agents.filter((a) => a !== t);
        push();
      }),
      button('say', () => patchTarget({ lastText: ['这个函数可以再简化一下', 'Tests are green ✅', '我需要再确认一下需求', 'Refactoring the director table'][serial++ % 4] }))
    ]),
    el('h3', { textContent: 'Time of day' }),
    range,
    el('div', { className: 'row' }, [timeLabel, button('live', () => setTime(null))]),
    el('h3', { textContent: 'View' }),
    el('div', { className: 'row' }, [
      button('−', () => engine?.setOptions({ scale: Math.max(1, (engine?.getScale() ?? 2) - 1) })),
      button('+', () => engine?.setOptions({ scale: (engine?.getScale() ?? 2) + 1 })),
      button('fit', () => engine?.resetView()),
      button('follow', () => {
        const t = target();
        engine?.follow(t ? t.id : null);
      }),
      button(reduced ? 'motion: reduced' : 'motion: full', function (this: HTMLButtonElement) {
        reduced = !reduced;
        this.textContent = reduced ? 'motion: reduced' : 'motion: full';
        engine?.setOptions({ reducedMotion: reduced });
      }),
      button(focus ? 'focus: on' : 'focus: off', function (this: HTMLButtonElement) {
        focus = !focus;
        this.textContent = focus ? 'focus: on' : 'focus: off';
        engine?.setOptions({ focusMode: focus });
      }),
      button(sound ? 'sound: on' : 'sound: off', function (this: HTMLButtonElement) {
        sound = !sound;
        this.textContent = sound ? 'sound: on' : 'sound: off';
        engine?.setOptions({ sound });
      })
    ]),
    el('h3', { textContent: 'Perf' }),
    el('div', { className: 'row' }, [
      button('measure 5s', () => {
        perfOut.textContent = 'measuring…';
        void measurePerf(5000).then((r) => (perfOut.textContent = `${r.avgMs.toFixed(2)} ms avg · ${r.maxMs.toFixed(1)} max · ${r.fps.toFixed(1)} fps`));
      })
    ]),
    perfOut
  ]);
  return panel;
}

function setScene(s: SceneKind): void {
  scene = s;
  preset(currentPreset === 'avatars' ? 'showcase' : currentPreset);
}

function setTime(hours: number | null): void {
  fixedHours = hours;
  const elapsed = performance.now() - t0;
  clockBase = (hours === null ? Date.now() : baseEpoch(hours)) - elapsed;
}

function measurePerf(ms = 5000): Promise<PerfResult> {
  return new Promise((resolve) => {
    const e = engine as unknown as { perf?: { frames: number; total: number; max: number } } | null;
    if (!e?.perf) {
      resolve({ frames: 0, avgMs: 0, maxMs: 0, fps: 0, seconds: 0 });
      return;
    }
    const p = e.perf;
    p.frames = 0;
    p.total = 0;
    p.max = 0;
    const start = performance.now();
    setTimeout(() => {
      const secs = (performance.now() - start) / 1000;
      const r: PerfResult = { frames: p.frames, avgMs: p.frames ? p.total / p.frames : 0, maxMs: p.max, fps: p.frames / secs, seconds: secs };
      console.log(`[perf] ${currentPreset}: ${r.frames} frames in ${secs.toFixed(1)}s, avg ${r.avgMs.toFixed(2)} ms/frame, max ${r.maxMs.toFixed(2)} ms, ${r.fps.toFixed(1)} fps`);
      window.__perf = r;
      resolve(r);
    }, ms);
  });
}

// ------------------------------------------------------------------ boot

function bootAvatars(): void {
  const grid = el('div', { id: 'pg-avatars' });
  for (let i = 0; i < 24; i++) {
    const kind = i % 6 === 5 ? 'subagent' : 'main';
    const s = hashSeed(`avatar-${i}`);
    const img = el('img', { src: renderAvatarDataUrl(s, { kind, scale: 5 }), alt: '' });
    grid.append(el('figure', {}, [img, el('figcaption', { textContent: `${NAMES[i]}${kind === 'subagent' ? ' · 实习生' : ''}` })]));
  }
  root.append(grid);
  requestAnimationFrame(() => (window.__playgroundReady = true));
}

/** (WP8) every renderFigure pose for a few looks, animated at 5 fps (as the roster form does) */
function bootFigures(): void {
  const still = params.get('still') === '1';
  const zoom = num('zoom') ?? 4;
  const rows: [FigurePose, boolean, string][] = [
    ['holdFile', false, 'deskItem'],
    ['work', false, 'work'],
    ['think', false, 'think'],
    ['raiseHand', false, 'raiseHand !'],
    ['raiseHand', true, 'raiseHand ?'],
    ['holdFile', false, 'holdFile'],
    ['error', false, 'error'],
    ['idle', false, 'idle'],
    ['sleep', false, 'sleep']
  ];
  const seeds = [0, 1, 2, 3, 4, 5].map((i) => hashSeed(`figure-${i}`));
  const wrap = el('div', { id: 'pg-figures' });
  const table = el('table');
  const cells: { c: HTMLCanvasElement; seed: number; pose: FigurePose; uncertain: boolean; kind: 'main' | 'subagent'; deskItem?: DeliveryKind }[] = [];
  const DESK_ITEMS: DeliveryKind[] = ['sheet', 'doc', 'slides', 'image', 'code', 'note'];
  for (const [pose, uncertain, label] of rows) {
    const tr = el('tr', {}, [el('th', { textContent: label })]);
    seeds.forEach((seed, i) => {
      const c = el('canvas');
      c.width = FIGURE_SIZE.width * zoom;
      c.height = FIGURE_SIZE.height * zoom;
      c.style.width = `${(FIGURE_SIZE.width * zoom) / devicePixelRatio}px`;
      c.style.height = `${(FIGURE_SIZE.height * zoom) / devicePixelRatio}px`;
      cells.push({ c, seed, pose, uncertain, kind: i === 5 ? 'subagent' : 'main', deskItem: label === 'deskItem' ? DESK_ITEMS[i] : undefined });
      tr.append(el('td', {}, [c]));
    });
    table.append(tr);
  }
  wrap.append(table);
  root.append(wrap);
  document.body.classList.toggle('is-clear', true);
  const t0f = performance.now();
  const draw = (): void => {
    const t = (performance.now() - t0f) + (num('t') ?? 0);
    for (const cell of cells) {
      const g = cell.c.getContext('2d');
      if (!g) continue;
      g.clearRect(0, 0, cell.c.width, cell.c.height);
      renderFigure(g, cell.seed, 0, 0, zoom, { pose: cell.pose, t, uncertain: cell.uncertain, kind: cell.kind, still, deskItem: cell.deskItem });
    }
  };
  draw();
  if (num('t') === null) setInterval(draw, 200);
  requestAnimationFrame(() => (window.__playgroundReady = true));
}

function bootSprites(): void {
  void import('./engine/render/spriteSheet').then(({ renderSpriteSheet }) => {
    const c = renderSpriteSheet(num('zoom') ?? 3);
    document.body.style.overflow = 'auto';
    root.append(c);
    window.__playgroundReady = true;
  });
}

function boot(): void {
  if (presetParam === 'avatars') return bootAvatars();
  if (presetParam === 'sprites') return bootSprites();
  if (presetParam === 'figures') return bootFigures();
  root.append(canvas);
  if (showPanel) root.append(buildPanel());
  preset(presetParam);
  const sel = num('select');
  const stepMs = num('step');
  if (sel !== null && engine && agents[sel]) {
    selectedId = agents[sel]!.id;
    engine.select(selectedId);
    engine.focus(selectedId);
    if (agentSelect) agentSelect.value = selectedId;
  }
  if (stepMs !== null && engine) {
    engine.step(stepMs);
    if (presetParam === 'showcase') {
      // a couple of fresh lines so speech bubbles show up in screenshots
      agents = agents.map((a, i) =>
        i === 1 || i === 6 ? stamp(a, { liveText: { text: i === 1 ? '先把 parser 的错误分支拆出来，再补测试' : 'Found 3 call sites, updating them.', kind: 'thinking', at: clock() } }) : a
      );
      push();
      engine.step(1200);
    }
  }
  const loop = (): void => {
    tickStory();
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  requestAnimationFrame(() => requestAnimationFrame(() => (window.__playgroundReady = true)));
  if (presetParam === 'crowd') setTimeout(() => void measurePerf(5000), 1500);
}

window.__playground = {
  get engine() {
    return engine;
  },
  get agents() {
    return agents;
  },
  preset,
  setScene,
  setTime,
  push,
  measurePerf
};

boot();

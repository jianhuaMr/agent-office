/**
 * Synthetic casts for the widget (browser mock, screenshots, docs/WIDGET.md §9):
 *   w1     one employee working, with live thoughts
 *   w1wait one employee raising a hand
 *   w5     1 waiting · 1 maybe-waiting · 1 error · 2 delivered
 *   w20    the same five + 15 working (one with two interns)
 *   w20hot 10 people need the user (more than the roster shows: the "+N" card turns amber)
 *   trust  (WP9) 1 waiting · 1 maybe-waiting · 1 "unconfirmed" (silent for 5 min) · 2 working
 *   w1unc  (WP9) one employee whose state cannot be confirmed right now
 * plus the live-thought phrases and delivery generator used by the living simulation.
 * All names, projects and texts are made up.
 */
import { deliveryKindOf, primaryKind, type DeliveryItem } from '@shared/delivery';
import { demoPath } from '@shared/demoStaff';
import type { AgentSnapshot, Delivery, LiveText } from '@shared/types';
import { hashSeed, makeFakeAgent } from './fakeAgents';
import { PROJECTS, tool } from './scenario';

export type WidgetPreset = 'w1' | 'w1wait' | 'w5' | 'w20' | 'w20hot' | 'trust' | 'w1unc' | 'wdlv' | 'werr' | 'wmaybe' | 'wdlv12';
export const WIDGET_PRESETS: readonly WidgetPreset[] = ['w1', 'w1wait', 'w5', 'w20', 'w20hot', 'trust', 'w1unc', 'wdlv', 'werr', 'wmaybe', 'wdlv12'];

export function isWidgetPreset(v: string | null | undefined): v is WidgetPreset {
  return !!v && (WIDGET_PRESETS as readonly string[]).includes(v);
}

const M = 60_000;

export const LIVE_THOUGHTS_ZH = [
  '先把 parser 的错误分支拆出来，再补测试',
  '这个 race 是因为 seq 在重连时没有重置',
  '看看 useOffice 在哪些组件里重复订阅了',
  '把重试逻辑挪到 fetchJson 里统一处理',
  '测试挂在时区上，换成固定时钟再跑一次',
  '这里的类型可以收窄成 Record<string, number>',
  '迁移脚本要兼容旧的 settings.json 格式',
  '先读一下 README 里关于 hooks 的说明',
  '缓存命中率很低，可能是 key 里带了时间戳',
  '把按钮的焦点样式和 hover 样式分开',
  '这段 SQL 少了索引，换成 join 试试',
  '确认一下 CI 上的 Node 版本是不是 22',
  '错误信息要告诉用户下一步怎么做',
  '图片压缩放到构建阶段，不在运行时做',
  '先跑一遍 lint，看看还有哪些警告'
];

export const LIVE_THOUGHTS_EN = [
  'Split the parser error branch out first, then add tests',
  'The race comes from seq not resetting on reconnect',
  'Check which components subscribe to useOffice twice',
  'Move the retry logic into fetchJson',
  'The test depends on the time zone: use a fixed clock',
  'This type can be narrowed to Record<string, number>',
  'The migration must accept the old settings.json',
  'Read the hooks section of the README first',
  'Cache hit rate is low: the key contains a timestamp',
  'Separate the focus style from the hover style',
  'This query lacks an index; try a join instead',
  'Check that CI runs Node 22',
  'The error should tell the user what to do next',
  'Compress images at build time, not at runtime',
  'Run lint once and see what warnings are left'
];

const DELIVERY_ZH: { title: string; summary: string; files: string[] }[] = [
  { title: '重构 parser 的错误处理', summary: 'parser 的错误处理重构好了：拆成三个分支，补了 6 个测试，全部通过。', files: ['parser.ts', 'parser.test.ts', 'errors.ts'] },
  { title: '汇总 12 月物流费', summary: '12 月的物流费按供应商汇总好了，共 38 笔，比 11 月少 12%。', files: ['物流费用汇总.xlsx'] },
  { title: '文档站侧边栏', summary: '文档站的侧边栏改好了，新增“快速开始”一节，链接都检查过。', files: ['quick-start.md', 'sidebar.ts'] },
  { title: '确认发布日期', summary: '查过了：发布日期写的是 12 月 20 日，和日历一致，不需要改。', files: [] },
  { title: '修复购物车价格', summary: '购物车的价格四舍五入问题修好了，原因是浮点数累加。', files: ['cart.ts'] },
  { title: '季度汇报幻灯片', summary: '季度汇报做好了，一共 8 页，结论放在第 1 页。', files: ['季度汇报.pptx'] }
];
const DELIVERY_EN: { title: string; summary: string; files: string[] }[] = [
  { title: 'Refactor parser errors', summary: 'Parser error handling refactored into three branches; 6 new tests, all passing.', files: ['parser.ts', 'parser.test.ts', 'errors.ts'] },
  { title: 'Total December shipping', summary: 'December shipping costs totalled per supplier: 38 lines, 12% less than November.', files: ['物流费用汇总.xlsx'] },
  { title: 'Docs sidebar', summary: 'Docs sidebar updated with a new "Quick start" section; links checked.', files: ['quick-start.md', 'sidebar.ts'] },
  { title: 'Confirm the release date', summary: 'Checked: the release date says 20 December and matches the calendar. Nothing to change.', files: [] },
  { title: 'Fix cart prices', summary: 'Fixed cart price rounding (floating point accumulation).', files: ['cart.ts'] },
  { title: 'Quarterly review deck', summary: 'The quarterly review deck is ready: 8 slides, the conclusion on slide 1.', files: ['季度汇报.pptx'] }
];

/** Title of the turn that produced `deliveryFor(i, …)`. */
export function deliveryTitle(i: number, english = false): string {
  const pool = english ? DELIVERY_EN : DELIVERY_ZH;
  return pool[((i % pool.length) + pool.length) % pool.length]?.title ?? '';
}

export function liveTextFor(i: number, at: number, english = false, kind: LiveText['kind'] = 'thinking'): LiveText {
  const pool = english ? LIVE_THOUGHTS_EN : LIVE_THOUGHTS_ZH;
  return { text: pool[((i % pool.length) + pool.length) % pool.length] ?? pool[0] ?? '', kind, at };
}

/**
 * A synthetic delivery. With `cwd`, its files are verified items under that folder (WP10:
 * `items`, `kind`, `text`), as the main process reports them; `demo` makes them `demo://` paths.
 */
export function deliveryFor(i: number, at: number, durationSec: number, english = false, cwd?: string, demo = false): Delivery {
  const pool = english ? DELIVERY_EN : DELIVERY_ZH;
  const d = pool[((i % pool.length) + pool.length) % pool.length] ?? pool[0] ?? { summary: '', files: [] };
  const base: Delivery = { at, durationSec, summary: d.summary, edits: d.files.length * 2 + 1, commands: 3 + (i % 4), files: [...d.files] };
  if (cwd === undefined) return base;
  const items: DeliveryItem[] = d.files.map((name) => {
    const path = demo ? demoPath(cwd, name) : `${cwd}/${name}`;
    return { path, name, kind: deliveryKindOf(path) };
  });
  return { ...base, kind: primaryKind(items), items: items.length ? items : undefined, text: d.summary, edits: d.files.length ? base.edits : 0 };
}

const NAMES = ['小橙', '阿蓝', 'Kiko', '布丁', 'Pixel', 'Mochi', '豆豆', '小米', '栗子', '阿青', '团子', 'Nova', '小柚', 'Kiwi', '芝麻', 'Biscuit', '阿桃', 'Juno', '可乐', '年糕'];
const PROJ = [PROJECTS.shop, PROJECTS.finance, PROJECTS.docs, PROJECTS.analytics];

interface Spec {
  name: string;
  level: 'waiting' | 'maybeWaiting' | 'error' | 'delivered' | 'working' | 'unconfirmed';
  /** minutes the state has lasted */
  min: number;
}

function agentFrom(spec: Spec, i: number, now: number, english: boolean): AgentSnapshot {
  const id = `w-${hashSeed(spec.name).toString(36)}`;
  const project = { ...(PROJ[i % PROJ.length] ?? PROJECTS.shop) };
  const since = now - spec.min * M;
  const base = {
    id,
    displayName: spec.name,
    origin: 'cli' as const,
    project,
    statusSince: since,
    turnStartedAt: since,
    lastActivityAt: now - 4_000,
    createdAt: now - 3 * 60 * M,
    counters: { toolCalls: 20 + i * 3, edits: 4 + i, commands: 3 + (i % 5), errors: spec.level === 'error' ? 1 : 0, turns: 2 + (i % 3) }
  };
  switch (spec.level) {
    case 'waiting':
      return makeFakeAgent(
        {
          ...base,
          origin: 'office',
          status: 'waiting',
          activity: 'running',
          title: english ? 'Publish 0.4.0 to npm' : '发布 0.4.0 到 npm',
          currentTool: tool('Bash', { command: 'npm publish --access public' }, since),
          capabilities: { canMessage: true, canInterrupt: true, canApprove: true },
          waiting: {
            reason: 'permission',
            certain: true,
            message: english ? 'Claude wants to run: npm publish --access public' : 'Claude 想要运行：npm publish --access public',
            approval: { requestId: `req-${id}`, toolName: 'Bash', summary: 'npm publish --access public', input: { command: 'npm publish --access public' }, createdAt: since }
          }
        },
        now
      );
    case 'maybeWaiting':
      return makeFakeAgent(
        {
          ...base,
          status: 'waiting',
          activity: 'writing',
          title: english ? 'Rename the settings keys' : '重命名设置项',
          currentTool: tool('Edit', { file_path: `${project.cwd}/src/settings.ts` }, since),
          waiting: { reason: 'permission', certain: false }
        },
        now
      );
    case 'error':
      return makeFakeAgent(
        {
          ...base,
          status: 'error',
          activity: 'none',
          title: english ? 'Upgrade the build tool' : '升级构建工具',
          lastError: english ? 'API Error: 529 overloaded — the turn stopped' : 'API Error: 529 overloaded，这一轮停下来了'
        },
        now
      );
    case 'unconfirmed':
      // (WP9) still "working" by its last evidence, but nothing new for `min` minutes
      // (unconfirmed 3 min after the last evidence, as the registry does for a non-long activity)
      return makeFakeAgent(
        {
          ...base,
          status: 'working',
          activity: 'thinking',
          title: english ? 'Migrate the image pipeline' : '迁移图片处理流程',
          lastActivityAt: since,
          unconfirmedSince: now - Math.max(0, spec.min - 3) * M,
          entrypoint: 'cli'
        },
        now
      );
    case 'delivered':
      return makeFakeAgent(
        {
          ...base,
          status: 'idle',
          activity: 'none',
          title: deliveryTitle(i, english),
          statusSince: since,
          delivery: deliveryFor(i, since, 180 + i * 37, english, project.cwd)
        },
        now
      );
    default: {
      const kinds = ['writing', 'running', 'thinking', 'reading', 'searching'] as const;
      const k = kinds[i % kinds.length] ?? 'thinking';
      const t =
        k === 'writing'
          ? tool('Edit', { file_path: `${project.cwd}/src/parser.ts` }, now - 12_000)
          : k === 'running'
            ? tool('Bash', { command: 'npm test' }, now - 42_000)
            : k === 'reading'
              ? tool('Read', { file_path: `${project.cwd}/README.md` }, now - 5_000)
              : k === 'searching'
                ? tool('Grep', { pattern: 'useOffice' }, now - 3_000)
                : undefined;
      // every third working agent has no readable thoughts (redacted): activity + elapsed instead
      const live = i % 3 === 2 ? undefined : liveTextFor(i, now - 6_000, english, i % 4 === 1 ? 'text' : 'thinking');
      return makeFakeAgent({ ...base, status: 'working', activity: k, currentTool: t, liveText: live, title: undefined }, now);
    }
  }
}

export function buildWidgetPreset(preset: WidgetPreset, now: number, english = false): AgentSnapshot[] {
  const five: Spec[] = [
    { name: '阿蓝', level: 'waiting', min: 3 },
    { name: 'Kiko', level: 'maybeWaiting', min: 2 },
    { name: '布丁', level: 'error', min: 6 },
    { name: 'Pixel', level: 'delivered', min: 12 },
    { name: 'Mochi', level: 'delivered', min: 25 }
  ];
  let specs: Spec[];
  switch (preset) {
    case 'w1':
      specs = [{ name: '小橙', level: 'working', min: 4 }];
      break;
    case 'w1wait':
      specs = [{ name: '阿蓝', level: 'waiting', min: 3 }];
      break;
    case 'w5':
      specs = five;
      break;
    case 'trust':
      specs = [
        { name: '阿蓝', level: 'waiting', min: 3 },
        { name: 'Kiko', level: 'maybeWaiting', min: 2 },
        { name: '栗子', level: 'unconfirmed', min: 5 },
        { name: '小橙', level: 'working', min: 4 },
        { name: '团子', level: 'working', min: 9 }
      ];
      break;
    case 'w1unc':
      specs = [{ name: '栗子', level: 'unconfirmed', min: 5 }];
      break;
    case 'wdlv':
      // (WP10) nobody needs the user; three unseen deliveries: a sheet, a note and a deck
      specs = [
        { name: '小橙', level: 'working', min: 4 },
        { name: '阿青', level: 'delivered', min: 6 },
        { name: 'Kiko', level: 'working', min: 9 },
        { name: '栗子', level: 'delivered', min: 14 },
        { name: 'Mochi', level: 'working', min: 2 },
        { name: 'Pixel', level: 'delivered', min: 22 }
      ];
      break;
    case 'werr':
      // (TRUST.md §2.6) an error and nobody certainly waiting: the pill is red
      specs = [
        { name: '布丁', level: 'error', min: 6 },
        { name: '小橙', level: 'working', min: 4 },
        { name: 'Pixel', level: 'delivered', min: 12 }
      ];
      break;
    case 'wmaybe':
      // only a guessed wait: the pill is pale amber
      specs = [
        { name: 'Kiko', level: 'maybeWaiting', min: 2 },
        { name: '小橙', level: 'working', min: 4 },
        { name: '团子', level: 'working', min: 9 }
      ];
      break;
    case 'wdlv12':
      // (WIDGET.md §1) nobody needs the user, more people than cards: "+N" names the hidden deliveries
      specs = NAMES.slice(0, 16).map((name, i) => ({ name, level: i < 11 ? 'delivered' : i < 13 ? 'unconfirmed' : 'working', min: 2 + i }));
      break;
    case 'w20hot':
      specs = NAMES.map((name, i) => ({
        name,
        level: i < 6 ? 'waiting' : i < 8 ? 'error' : i < 10 ? 'maybeWaiting' : i < 12 ? 'delivered' : 'working',
        min: 2 + (i % 7)
      }));
      break;
    default:
      specs = [...five, ...NAMES.filter((n) => !five.some((f) => f.name === n)).slice(0, 15).map((name, i) => ({ name, level: 'working' as const, min: 1 + ((i * 3) % 17) }))];
  }
  const agents = specs.map((s, i) => agentFrom(s, i, now, english));
  if (preset === 'w20') {
    // two interns under the first working agent (rolled up: "+2" on its card)
    const parent = agents.find((a) => a.status === 'working');
    if (parent) {
      for (const [j, name] of ['豆芽', '小葱'].entries()) {
        agents.push(
          makeFakeAgent(
            {
              id: `${parent.id}/sub-${j}`,
              sessionId: parent.sessionId,
              parentId: parent.id,
              kind: 'subagent',
              displayName: name,
              project: parent.project,
              status: 'working',
              activity: 'searching',
              statusSince: now - 40_000,
              currentTool: tool('Grep', { pattern: 'TODO' }, now - 2_000)
            },
            now
          )
        );
      }
    }
  }
  return agents;
}

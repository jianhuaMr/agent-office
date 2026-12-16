/**
 * Mock scenario data for the browser simulation: a cast of ~10 agents across 3 projects in
 * every status/activity (incl. a subagent and an office agent awaiting approval), their
 * timelines, a feed backlog, env info, roles and a realistic hooks preview.
 * Deterministic given `now`.
 */
import type {
  AgentActivity,
  AgentOrigin,
  AgentSnapshot,
  ClaudeEnvInfo,
  Delivery,
  FeedItem,
  HooksPreview,
  RolePreset,
  TimelineEntry,
  TodoItem,
  ToolCall
} from '@shared/types';
import { classifyTool, summarizeToolInput } from '@shared/tools';
import { DEMO_DEPARTMENTS, demoPath } from '@shared/demoStaff';
import { deliveryKindOf, primaryKind, type DeliveryItem } from '@shared/delivery';
import { hashSeed, makeFakeAgent } from './fakeAgents';

export const HOME = '/Users/mia';

/**
 * The scenario's projects are the four showcase departments of the demo staff directory
 * (`DEMO_DEPARTMENTS`, src/shared/demoStaff.ts), so the mock office shows four departments:
 * finance (top left), analytics (top right), docs (bottom left), engineering (bottom right).
 */
function project(i: number, gitBranch: string): { key: string; cwd: string; name: string; gitBranch: string } {
  const cwd = DEMO_DEPARTMENTS[i]?.cwd ?? '/work/project';
  return { key: cwd, cwd, name: cwd.split('/').pop() ?? cwd, gitBranch };
}

export const PROJECTS = {
  finance: project(0, 'main'),
  analytics: project(1, 'q4-review'),
  docs: project(2, 'docs/v2'),
  shop: project(3, 'feat/checkout')
} as const;

export const NAME_POOL = ['团子', 'Nova', '小柚', 'Kiwi', '芝麻', 'Biscuit', '阿桃', 'Juno'];

export function tool(name: string, input: Record<string, unknown>, startedAt: number, endedAt?: number, isError?: boolean): ToolCall {
  return {
    id: `tu_${hashSeed(`${name}${startedAt}${JSON.stringify(input)}`).toString(36)}`,
    name,
    activity: classifyTool(name),
    summary: summarizeToolInput(name, input),
    startedAt,
    endedAt,
    isError
  };
}

const TODOS_ORANGE: TodoItem[] = [
  { content: '梳理顶栏信息层级', status: 'completed' },
  { content: '状态计数加上颜色圆点和脉冲', status: 'completed' },
  { content: 'Refactor TopBar into smaller components', status: 'in_progress', activeForm: '正在拆分 TopBar 组件' },
  { content: '补充键盘快捷键与无障碍标签', status: 'pending' },
  { content: '更新截图', status: 'pending' }
];

const LAST_TEXT_ORANGE = `顶栏的计数器已经改好了，接下来把 **TopBar** 拆成三个小组件：

1. \`Brand\`：像素 logo + 标题
2. \`Counters\`：忙碌 / 等你 / 空闲，等你 > 0 时脉冲
3. \`Actions\`：派活、挂件、设置

\`\`\`tsx
<Counters working={3} waiting={1} idle={2} />
\`\`\`

改完后我会跑一遍 \`npm run typecheck\`。`;

/* ------------------------------------------------------------------ deliveries (WP10) */

export const TEXT_NOON = `12 月的对账做完了，结果在 **12月对账表.xlsx**：

- 银行流水 214 笔，和账面全部对上
- 有 3 笔手续费差额（合计 ¥18.60），单独列在“差异”页
- 物流费按供应商汇总在“物流”页

差异那 3 笔需要你确认一下是否计入当月。`;

export const TEXT_MI = `员工手册第 3 章“请假与加班”重写好了，导出成了 **员工手册.docx**。

改动：
1. 合并了重复的两节
2. 加班调休改成按小时计算
3. 补了一张审批流程表

其他章节没有动。`;

export const TEXT_CHESTNUT = `看过了，流程说明里的报销上限和财务部 11 月的通知一致，都是单笔 5000 元，不需要改。

只有一处措辞不同：通知里写“发票抬头”，文档里写“开票单位”。建议统一成“发票抬头”。`;

export const TEXT_PIXEL = `Q4 的销售分析做好了：

- **季度分析.pptx**：6 页，结论在第 1 页
- **销售趋势.png**：按周的趋势图，12 月第 2 周有一个明显的高峰
- **地区对比.png**：华东占比 41%，比 Q3 高 6 个百分点

数据来自 \`sales_2026Q4.csv\`，原始数据没有改动。`;

/** The delivery summary: the reply's first lines, markup dropped, whitespace collapsed, <= 200 chars. */
export function deliverySummaryOf(text: string): string {
  return text.replace(/[`*#>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 200);
}

/**
 * A finished turn's delivery as the main process reports it (docs/OFFICE.md §2.4): verified
 * files (`items`, absolute paths; `demo://` for demo agents), the desk object (`kind`), the
 * reply in full (`text`) and its first lines (`summary`). No files = a sticky note.
 */
export function scenarioDelivery(
  cwd: string,
  files: readonly string[],
  text: string,
  o: { at: number; durationSec: number; edits: number; commands: number; demo?: boolean }
): Delivery {
  const items: DeliveryItem[] = files.map((name) => {
    const path = o.demo ? demoPath(cwd, name) : `${cwd}/${name}`;
    return { path, name, kind: deliveryKindOf(path) };
  });
  const summary = deliverySummaryOf(text);
  return {
    at: o.at,
    durationSec: o.durationSec,
    summary,
    edits: o.edits,
    commands: o.commands,
    files: files.slice(0, 5),
    kind: primaryKind(items),
    items: items.length ? items : undefined,
    text: text.slice(0, 4000)
  };
}

interface CastOptions {
  now: number;
  /** origin for the CLI-style agents ('demo' when spawned by demo mode) */
  origin?: AgentOrigin;
}

/** The scenario's cast, in display order. */
export function buildCast({ now, origin = 'cli' }: CastOptions): AgentSnapshot[] {
  const m = 60_000;
  const cli = origin;
  // demo agents' files are `demo://…` (never opened); the mock's "real" agents use plain paths
  const demo = origin === 'demo';
  const ago = (ms: number): number => now - ms;
  const agents: AgentSnapshot[] = [];

  // 0 — 小橙: working / writing, todos, markdown reply
  agents.push(
    makeFakeAgent(
      {
        id: 'sess-orange',
        displayName: '小橙',
        origin: cli,
        project: { ...PROJECTS.shop },
        title: '重构顶栏与状态计数',
        firstPrompt: '把顶栏重构一下：状态计数要有彩色圆点，等你 > 0 时要闪烁提醒；顺便把组件拆小一点。',
        lastPrompt: '把顶栏重构一下：状态计数要有彩色圆点，等你 > 0 时要闪烁提醒；顺便把组件拆小一点。',
        lastText: LAST_TEXT_ORANGE,
        model: 'claude-opus-4-5',
        permissionMode: 'acceptEdits',
        status: 'working',
        activity: 'writing',
        statusSince: ago(4 * m + 12_000),
        turnStartedAt: ago(4 * m + 12_000),
        currentTool: tool('Edit', { file_path: `${PROJECTS.shop.cwd}/src/renderer/src/ui/App.tsx` }, ago(8_000)),
        todos: TODOS_ORANGE,
        usage: { input: 48_210, output: 21_904, cacheRead: 1_284_000, cacheWrite: 96_400 },
        counters: { toolCalls: 64, edits: 18, commands: 9, errors: 1, turns: 3 },
        createdAt: ago(52 * m),
        lastActivityAt: ago(3_000),
        claudeVersion: '2.1.347',
        entrypoint: 'cli'
      },
      now
    )
  );

  // 1 — 豆芽: subagent of 小橙, searching
  agents.push(
    makeFakeAgent(
      {
        id: 'sess-orange/agent-a1b2c3',
        sessionId: 'sess-orange',
        subagentId: 'agent-a1b2c3',
        parentId: 'sess-orange',
        kind: 'subagent',
        displayName: '豆芽',
        origin: cli,
        role: 'Explore',
        project: { ...PROJECTS.shop },
        title: '找出所有使用 useOffice 的组件',
        model: 'claude-haiku-4-5',
        status: 'working',
        activity: 'searching',
        statusSince: ago(48_000),
        currentTool: tool('Grep', { pattern: 'useOffice', path: 'src/renderer' }, ago(2_000)),
        usage: { input: 6_120, output: 1_830, cacheRead: 88_000, cacheWrite: 7_400 },
        counters: { toolCalls: 11, edits: 0, commands: 0, errors: 0, turns: 1 },
        createdAt: ago(48_000),
        lastActivityAt: ago(2_000)
      },
      now
    )
  );

  // 2 — 阿蓝: office agent waiting for approval
  agents.push(
    makeFakeAgent(
      {
        id: 'sess-blue',
        displayName: '阿蓝',
        origin: 'office',
        role: 'tester',
        project: { ...PROJECTS.shop },
        title: '补齐 store 的单元测试',
        firstPrompt: '给 src/renderer/src/store 补齐单元测试，覆盖 seq 处理和选中状态，跑一遍覆盖率。',
        lastPrompt: '给 src/renderer/src/store 补齐单元测试，覆盖 seq 处理和选中状态，跑一遍覆盖率。',
        lastText: '测试写好了（**12 个用例**）。现在需要运行 `npm run test -- --coverage` 来确认覆盖率，请批准。',
        model: 'claude-sonnet-4-5',
        permissionMode: 'default',
        status: 'waiting',
        activity: 'running',
        statusSince: ago(42_000),
        turnStartedAt: ago(6 * m),
        currentTool: tool('Bash', { command: 'npm run test -- --coverage', description: 'Run unit tests with coverage' }, ago(42_000)),
        waiting: {
          reason: 'permission',
          certain: true,
          message: 'Claude 想要运行一条命令：npm run test -- --coverage',
          approval: {
            requestId: 'req-1',
            toolName: 'Bash',
            summary: 'npm run test -- --coverage',
            input: { command: 'npm run test -- --coverage', description: 'Run unit tests with coverage', timeout: 120000 },
            createdAt: ago(42_000)
          }
        },
        todos: [
          { content: 'reducers: full / upsert / removed', status: 'completed' },
          { content: 'stale seq 被忽略', status: 'completed' },
          { content: 'Run coverage', status: 'in_progress', activeForm: '正在跑覆盖率' }
        ],
        usage: { input: 18_400, output: 9_210, cacheRead: 402_000, cacheWrite: 31_000 },
        counters: { toolCalls: 23, edits: 6, commands: 2, errors: 0, turns: 1 },
        createdAt: ago(7 * m),
        lastActivityAt: ago(42_000),
        capabilities: { canMessage: true, canInterrupt: true, canApprove: true },
        entrypoint: 'sdk-ts'
      },
      now
    )
  );

  // 3 — Mochi: running a command
  agents.push(
    makeFakeAgent(
      {
        id: 'sess-mochi',
        displayName: 'Mochi',
        origin: cli,
        project: { ...PROJECTS.shop },
        title: 'Fix checkout rounding bug',
        firstPrompt: 'The cart total is off by one cent for some discounts. Find the bug and add a regression test.',
        lastPrompt: 'The cart total is off by one cent for some discounts. Find the bug and add a regression test.',
        lastText: 'Found it: `applyDiscount()` rounds **per line** instead of on the total. Patched and now running the build.',
        model: 'claude-sonnet-4-5',
        permissionMode: 'default',
        status: 'working',
        activity: 'running',
        statusSince: ago(11 * m),
        turnStartedAt: ago(11 * m),
        currentTool: tool('Bash', { command: 'npm run build', description: 'Build the storefront' }, ago(14_000)),
        usage: { input: 31_000, output: 12_400, cacheRead: 690_000, cacheWrite: 41_000 },
        counters: { toolCalls: 37, edits: 5, commands: 7, errors: 0, turns: 2 },
        createdAt: ago(34 * m),
        lastActivityAt: ago(5_000)
      },
      now
    )
  );

  // 4 — Kiko: waiting (heuristic, uncertain)
  agents.push(
    makeFakeAgent(
      {
        id: 'sess-kiko',
        displayName: 'Kiko',
        origin: cli,
        project: { ...PROJECTS.docs },
        title: '同步上游 API 变更',
        lastPrompt: '对照官网最新的 API 文档，把 reference/ 下面过期的参数说明更新掉。',
        model: 'claude-sonnet-4-5',
        permissionMode: 'default',
        status: 'waiting',
        activity: 'browsing',
        statusSince: ago(95_000),
        currentTool: tool('WebFetch', { url: 'https://example.com/api/changelog' }, ago(95_000)),
        waiting: { reason: 'permission', certain: false },
        usage: { input: 9_800, output: 2_100, cacheRead: 120_000, cacheWrite: 12_000 },
        counters: { toolCalls: 14, edits: 2, commands: 0, errors: 0, turns: 1 },
        createdAt: ago(16 * m),
        lastActivityAt: ago(95_000)
      },
      now
    )
  );

  // 5 — 布丁: error
  agents.push(
    makeFakeAgent(
      {
        id: 'sess-pudding',
        displayName: '布丁',
        origin: cli,
        project: { ...PROJECTS.analytics },
        title: '升级报表脚本到 pandas 3',
        lastPrompt: '把报表脚本升级到 pandas 3，修掉所有报错。',
        lastText: '运行失败：pandas 3 去掉了 `DataFrame.append()`，需要先决定怎么改写 `build_report.py`。',
        model: 'claude-opus-4-5',
        status: 'error',
        activity: 'none',
        statusSince: ago(3 * m),
        usage: { input: 22_000, output: 6_700, cacheRead: 310_000, cacheWrite: 20_000 },
        counters: { toolCalls: 29, edits: 7, commands: 6, errors: 3, turns: 2 },
        createdAt: ago(41 * m),
        lastActivityAt: ago(3 * m)
      },
      now
    )
  );

  // 6 — Pixel: just finished, three files (slides + two charts)
  agents.push(
    makeFakeAgent(
      {
        id: 'sess-pixel',
        displayName: 'Pixel',
        origin: cli,
        project: { ...PROJECTS.analytics },
        title: '季度销售分析',
        lastPrompt: '把 Q4 的销售数据做成趋势图，再出一份 6 页的汇报幻灯片。',
        lastText: TEXT_PIXEL,
        model: 'claude-sonnet-4-5',
        status: 'done',
        activity: 'none',
        statusSince: ago(9_000),
        turnStartedAt: ago(7 * m + 31_000),
        delivery: scenarioDelivery(PROJECTS.analytics.cwd, ['季度分析.pptx', '销售趋势.png', '地区对比.png'], TEXT_PIXEL, {
          at: ago(9_000),
          durationSec: 7 * 60 + 22,
          edits: 2,
          commands: 6,
          demo
        }),
        usage: { input: 14_000, output: 5_200, cacheRead: 260_000, cacheWrite: 18_000 },
        counters: { toolCalls: 21, edits: 4, commands: 6, errors: 0, turns: 1 },
        createdAt: ago(25 * m),
        lastActivityAt: ago(9_000)
      },
      now
    )
  );

  // 7 — 小米: idle, delivered a Word document
  agents.push(
    makeFakeAgent(
      {
        id: 'sess-mi',
        displayName: '小米',
        origin: cli,
        project: { ...PROJECTS.docs },
        title: '重写员工手册第 3 章',
        lastPrompt: '把员工手册第 3 章“请假与加班”重写一遍，导出成 Word。',
        lastText: TEXT_MI,
        model: 'claude-haiku-4-5',
        status: 'idle',
        activity: 'none',
        statusSince: ago(2 * m),
        turnStartedAt: ago(6 * m + 12_000),
        delivery: scenarioDelivery(PROJECTS.docs.cwd, ['员工手册.docx'], TEXT_MI, { at: ago(2 * m), durationSec: 4 * 60 + 12, edits: 3, commands: 2, demo }),
        createdAt: ago(29 * m),
        lastActivityAt: ago(2 * m + 20_000)
      },
      now
    )
  );

  // 8 — 栗子: resting; left a note (a text-only answer, no file)
  agents.push(
    makeFakeAgent(
      {
        id: 'sess-chestnut',
        displayName: '栗子',
        origin: cli,
        project: { ...PROJECTS.docs },
        title: '核对报销流程的口径',
        lastPrompt: '看一下流程说明里的报销上限和财务部的通知是不是一致。',
        lastText: TEXT_CHESTNUT,
        model: 'claude-sonnet-4-5',
        status: 'resting',
        activity: 'none',
        statusSince: ago(14 * m),
        turnStartedAt: ago(19 * m),
        delivery: scenarioDelivery(PROJECTS.docs.cwd, [], TEXT_CHESTNUT, { at: ago(16 * m), durationSec: 2 * 60 + 40, edits: 0, commands: 0, demo }),
        createdAt: ago(80 * m),
        lastActivityAt: ago(16 * m)
      },
      now
    )
  );

  // 9 — 阿青: clocked out
  agents.push(
    makeFakeAgent(
      {
        id: 'sess-cyan',
        displayName: '阿青',
        origin: cli,
        project: { ...PROJECTS.finance },
        title: '修复托盘图标在 Linux 上模糊',
        model: 'claude-sonnet-4-5',
        status: 'offline',
        activity: 'none',
        statusSince: ago(70 * m),
        createdAt: ago(3 * 60 * m),
        lastActivityAt: ago(100 * m)
      },
      now
    )
  );

  // 10 — 小午: idle in finance, delivered a spreadsheet
  agents.push(
    makeFakeAgent(
      {
        id: 'sess-noon',
        displayName: '小午',
        origin: cli,
        project: { ...PROJECTS.finance },
        title: '核对 12 月银行流水',
        lastPrompt: '把 12 月的银行流水和账面对一遍，差异单独列出来，物流费按供应商汇总。',
        lastText: TEXT_NOON,
        model: 'claude-sonnet-4-5',
        status: 'idle',
        activity: 'none',
        statusSince: ago(26 * m),
        turnStartedAt: ago(30 * m + 12_000),
        delivery: scenarioDelivery(PROJECTS.finance.cwd, ['12月对账表.xlsx'], TEXT_NOON, { at: ago(26 * m), durationSec: 4 * 60 + 12, edits: 1, commands: 5, demo }),
        usage: { input: 21_000, output: 7_800, cacheRead: 340_000, cacheWrite: 22_000 },
        counters: { toolCalls: 19, edits: 1, commands: 5, errors: 0, turns: 2 },
        createdAt: ago(2 * 60 * m),
        lastActivityAt: ago(26 * m),
        entrypoint: 'cli'
      },
      now
    )
  );

  return agents;
}

/* ------------------------------------------------------------------ timelines */

export function buildTimeline(a: AgentSnapshot, now: number): TimelineEntry[] {
  const out: TimelineEntry[] = [];
  let at = a.turnStartedAt ?? a.statusSince - 5 * 60_000;
  let n = 0;
  const push = (e: Omit<TimelineEntry, 'id'>): void => {
    out.push({ id: `${a.id}#${n++}`, ...e });
  };
  const step = (ms: number): number => (at = Math.min(now - 1000, at + ms));
  if (a.lastPrompt ?? a.firstPrompt) push({ at, kind: 'prompt', text: a.lastPrompt ?? a.firstPrompt ?? '' });
  push({ at: step(1500), kind: 'status', text: 'working', status: 'working' });
  const cwd = a.project.cwd;
  const script: [string, Record<string, unknown>, number, boolean?][] = [
    ['Read', { file_path: `${cwd}/package.json` }, 900],
    ['Grep', { pattern: a.kind === 'subagent' ? 'useOffice' : 'TopBar|Counters' }, 1400],
    ['Read', { file_path: `${cwd}/src/renderer/src/ui/App.tsx` }, 1100],
    ['TodoWrite', { todos: [1, 2, 3, 4] }, 300],
    ['Edit', { file_path: `${cwd}/src/renderer/src/ui/components/TopBar.tsx` }, 2100],
    ['Bash', { command: 'npm run typecheck', description: 'Type-check the project' }, 8200, a.counters.errors > 0],
    ['Edit', { file_path: `${cwd}/src/renderer/src/ui/theme.css` }, 1600]
  ];
  const count = a.kind === 'subagent' ? 3 : a.status === 'offline' ? 4 : script.length;
  for (let i = 0; i < count; i++) {
    const [name, input, dur, err] = script[i] ?? ['Read', {}, 1000];
    if (i === 3 && a.kind === 'main') push({ at: step(4000), kind: 'text', text: '先看一下现有的结构，再决定怎么拆分。' });
    const start = step(3000 + (i % 3) * 2500);
    push({ at: start, kind: 'tool', text: name, tool: tool(name, input, start, start + dur, err) });
    if (err) push({ at: step(dur + 200), kind: 'error', text: 'Command failed with exit code 2' });
  }
  if (a.id === 'sess-orange') {
    push({ at: step(2000), kind: 'subagent', text: '叫来了实习生 豆芽：找出所有使用 useOffice 的组件' });
  }
  if (a.status === 'waiting' && a.waiting?.approval) {
    push({ at: a.waiting.approval.createdAt, kind: 'approval', text: `Bash 请求执行：${a.waiting.approval.summary}` });
  }
  if (a.status === 'done' || a.status === 'idle' || a.status === 'resting') {
    if (a.lastText) push({ at: step(3000), kind: 'text', text: a.lastText.replace(/[`*]/g, '') });
    push({ at: a.statusSince, kind: 'status', text: 'done', status: 'done' });
  }
  if (a.status === 'error') {
    const start = step(2500);
    push({ at: start, kind: 'tool', text: 'Bash', tool: tool('Bash', { command: 'python build_report.py' }, start, start + 6400, true) });
    push({
      at: Math.max(start + 6400, a.statusSince - 500),
      kind: 'error',
      text: "AttributeError: 'DataFrame' object has no attribute 'append'\npython build_report.py exited with code 1"
    });
    push({ at: a.statusSince, kind: 'status', text: 'error', status: 'error' });
  }
  if (a.status === 'offline') push({ at: a.statusSince, kind: 'status', text: 'offline', status: 'offline' });
  if (a.currentTool && !a.currentTool.endedAt) {
    push({ at: a.currentTool.startedAt, kind: 'tool', text: a.currentTool.name, tool: { ...a.currentTool } });
  }
  return out.sort((x, y) => x.at - y.at);
}

/* ------------------------------------------------------------------ feed */

let feedSeq = 0;
export function feedItem(
  a: Pick<AgentSnapshot, 'id' | 'displayName'>,
  kind: FeedItem['kind'],
  at: number,
  params: Record<string, string | number> = {},
  text = kind
): FeedItem {
  const level: FeedItem['level'] =
    kind === 'error' ? 'error' : kind === 'waiting' ? 'warning' : kind === 'finished' ? 'success' : 'info';
  return { id: `feed-${++feedSeq}-${at}`, at, agentId: a.id, agentName: a.displayName, level, kind, text, params };
}

export function buildFeedBacklog(cast: AgentSnapshot[], now: number): FeedItem[] {
  const by = (id: string): AgentSnapshot | undefined => cast.find((a) => a.id === id);
  const items: FeedItem[] = [];
  const add = (id: string, kind: FeedItem['kind'], agoMs: number, params: Record<string, string | number> = {}): void => {
    const a = by(id);
    if (!a) return;
    // a finished turn reports the delivery the agent is still holding (same title and duration)
    const done = kind === 'finished' && a.delivery ? { durationSec: a.delivery.durationSec, ...(a.title ? { title: a.title } : {}) } : {};
    items.push(feedItem(a, kind, now - agoMs, { ...params, ...done }));
  };
  add('sess-cyan', 'left', 70 * 60_000, { project: PROJECTS.finance.name });
  add('sess-chestnut', 'finished', 15 * 60_000, { durationSec: 412, title: '写 v2 发布说明' });
  add('sess-mochi', 'prompt', 11 * 60_000, { text: 'The cart total is off by one cent for some discounts…' });
  add('sess-blue', 'arrived', 7 * 60_000, { project: PROJECTS.shop.name });
  add('sess-pudding', 'error', 3 * 60_000, { message: 'python build_report.py exited with code 1' });
  add('sess-mi', 'finished', 2 * 60_000 + 20_000, { durationSec: 186, title: '整理 API 文档目录' });
  add('sess-kiko', 'waiting', 95_000, { reason: 'permission', tool: 'WebFetch' });
  add('sess-orange', 'subagent', 48_000, { child: '豆芽', description: '找出所有使用 useOffice 的组件' });
  add('sess-blue', 'waiting', 42_000, { reason: 'permission', tool: 'Bash', message: 'npm run test -- --coverage' });
  add('sess-orange', 'tool', 20_000, { tool: 'Edit', summary: 'ui/components/TopBar.tsx', activity: 'writing' });
  add('sess-pixel', 'finished', 9_000, { durationSec: 731, title: 'Lazy-load product images' });
  return items;
}

/* ------------------------------------------------------------------ env / roles / hooks */

export function buildEnv(opts: { cliFound: boolean; hooksInstalled: boolean; platform: string; appVersion: string; extraDirs: string[] }): ClaudeEnvInfo {
  const winish = opts.platform === 'win32';
  return {
    cliFound: opts.cliFound,
    cliPath: opts.cliFound ? (winish ? 'C:\\Users\\mia\\.local\\bin\\claude.exe' : `${HOME}/.local/bin/claude`) : undefined,
    cliVersion: opts.cliFound ? '2.1.347 (Claude Code)' : undefined,
    sdkAvailable: true,
    configDirs: [
      { path: `${HOME}/.claude`, exists: true, sessionCount: 23 },
      ...opts.extraDirs.map((p, i) => ({ path: p, exists: true, sessionCount: 4 + i * 3 }))
    ],
    hooks: {
      installed: opts.hooksInstalled,
      partial: false,
      settingsPath: `${HOME}/.claude/settings.json`,
      serverRunning: opts.hooksInstalled,
      port: opts.hooksInstalled ? 47821 : undefined,
      lastEventAt: opts.hooksInstalled ? Date.now() - 40_000 : undefined
    },
    platform: opts.platform,
    appVersion: opts.appVersion
  };
}

export const MOCK_ROLES: RolePreset[] = [
  {
    id: 'fullstack',
    name: { 'zh-CN': '全栈工程师', en: 'Full-stack engineer' },
    description: { 'zh-CN': '前后端都能写，按项目惯例实现功能', en: 'Builds features end to end, following project conventions' },
    systemPromptAppend: 'You are a pragmatic full-stack engineer.',
    colorHint: 0
  },
  {
    id: 'reviewer',
    name: { 'zh-CN': '代码审查员', en: 'Code reviewer' },
    description: { 'zh-CN': '找 bug、提建议，不直接大改', en: 'Finds bugs and suggests fixes without big rewrites' },
    systemPromptAppend: 'You are a meticulous code reviewer.',
    colorHint: 4
  },
  {
    id: 'tester',
    name: { 'zh-CN': '测试工程师', en: 'Test engineer' },
    description: { 'zh-CN': '补测试、复现问题、守住覆盖率', en: 'Writes tests, reproduces bugs, guards coverage' },
    systemPromptAppend: 'You are a test engineer.',
    colorHint: 1
  },
  {
    id: 'writer',
    name: { 'zh-CN': '文档写手', en: 'Tech writer' },
    description: { 'zh-CN': '写 README、注释和使用说明', en: 'Writes READMEs, comments and guides' },
    systemPromptAppend: 'You are a technical writer.',
    colorHint: 3
  },
  {
    id: 'researcher',
    name: { 'zh-CN': '研究员', en: 'Researcher' },
    description: { 'zh-CN': '调研方案、读代码、出报告，不改文件', en: 'Investigates options and reports back, read-only' },
    systemPromptAppend: 'You are a careful researcher.',
    colorHint: 6
  }
];

const USER_SETTINGS = {
  $schema: 'https://json.schemastore.org/claude-code-settings.json',
  model: 'opus',
  permissions: {
    allow: ['Bash(npm run test:*)', 'Bash(git status)', 'Read(~/code/**)'],
    deny: ['Read(./.env)']
  },
  env: { CLAUDE_CODE_ENABLE_TELEMETRY: '0' },
  hooks: {
    PostToolUse: [
      {
        matcher: 'Edit|Write',
        hooks: [{ type: 'command', command: 'npx prettier --write "$CLAUDE_FILE_PATHS"' }]
      }
    ]
  },
  statusLine: { type: 'command', command: '~/.claude/statusline.sh' }
};

const HOOK_EVENTS = [
  'SessionStart',
  'SessionEnd',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'Notification',
  'Stop',
  'SubagentStart',
  'SubagentStop',
  'PreCompact'
] as const;
const TOOL_EVENTS = new Set<string>(['PreToolUse', 'PostToolUse', 'PostToolUseFailure']);

export function buildHooksPreview(token: string, port = 47821): HooksPreview {
  const url = `http://127.0.0.1:${port}/hooks/${token}`;
  const before: unknown = structuredClone(USER_SETTINGS);
  const after = structuredClone(USER_SETTINGS) as Omit<typeof USER_SETTINGS, 'hooks'> & { hooks: Record<string, unknown[]> };
  for (const ev of HOOK_EVENTS) {
    const entry = { type: 'http', url, timeout: 2 };
    const group: unknown = TOOL_EVENTS.has(ev) ? { matcher: '*', hooks: [entry] } : { hooks: [entry] };
    const existing = after.hooks[ev] ?? [];
    after.hooks[ev] = [...existing, group];
  }
  return {
    settingsPath: `${HOME}/.claude/settings.json`,
    before: `${JSON.stringify(before, null, 2)}\n`,
    after: `${JSON.stringify(after, null, 2)}\n`,
    creates: false
  };
}

/** Tool steps the simulation cycles through for busy agents. */
export const WORK_STEPS: { name: string; input: (cwd: string) => Record<string, unknown> }[] = [
  { name: 'Read', input: (cwd) => ({ file_path: `${cwd}/src/renderer/src/store/store.ts` }) },
  { name: 'Grep', input: () => ({ pattern: 'selectedId' }) },
  { name: 'Edit', input: (cwd) => ({ file_path: `${cwd}/src/renderer/src/ui/components/TopBar.tsx` }) },
  { name: 'Bash', input: () => ({ command: 'npm run typecheck', description: 'Type-check the project' }) },
  { name: 'Edit', input: (cwd) => ({ file_path: `${cwd}/src/renderer/src/ui/app.css` }) },
  { name: 'WebSearch', input: () => ({ query: 'CSS clip-path stepped corners pixel art' }) },
  { name: 'TodoWrite', input: () => ({ todos: [1, 2, 3] }) },
  { name: 'Read', input: (cwd) => ({ file_path: `${cwd}/README.md` }) }
];

export function activityOf(name: string): AgentActivity {
  return classifyTool(name);
}

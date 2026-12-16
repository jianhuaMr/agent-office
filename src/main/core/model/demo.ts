/**
 * DemoScenario — deterministic (seeded) generator of NormalizedEvents that make the office
 * look alive without any real Claude Code session: 7 agents (+ a subagent) across 3 fake
 * projects with realistic sequences (prompts, thinking, Read/Grep/Edit/Bash/WebSearch/
 * TodoWrite, an Agent call spawning a subagent, a certain permission wait, an API error,
 * finished turns, idle -> resting, a visitor arriving and leaving). Loops forever.
 *
 * (WP8) Thinking blocks carry short, realistic thoughts (live text), and the office opens with
 * every widget state on stage: one agent waiting for permission (hand raised), one stopped by an
 * error, two holding a finished delivery (with summary and files), the rest at work.
 *
 * Driven by `advance(now)` which returns every event due at or before `now` (event `at`
 * is the scheduled time). Given the same seed and start time the produced event stream is
 * identical regardless of how often `advance` is called.
 *
 * PURE TS: no Node/Electron imports.
 */
import type { AgentRef, NormalizedEvent, NormalizedEventBody } from '@shared/events';
import type { Locale, TodoItem } from '@shared/types';

export interface DemoScenarioOptions {
  seed?: number;
  /** scenario time origin (epoch ms) */
  startAt: number;
  /** language of prompts / assistant texts (default 'en') */
  locale?: Locale;
}

/** mulberry32 PRNG */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Project {
  cwd: string;
  branch: string;
}

const PROJECTS = {
  cafe: { cwd: '/home/demo/pixel-cafe', branch: 'main' },
  orbit: { cwd: '/home/demo/orbit-api', branch: 'feat/auth' },
  notes: { cwd: '/home/demo/notes-cli', branch: 'main' }
} satisfies Record<string, Project>;

type L10n = { en: string; 'zh-CN': string };
type Pool = L10n[];

const T = {
  coderPrompts: [
    { en: 'Add a dark mode toggle to the menu page', 'zh-CN': '给菜单页加一个深色模式开关' },
    { en: 'The cart total is off by one cent, please fix it', 'zh-CN': '购物车总价差了一分钱，帮我修一下' },
    { en: 'Make the order list sortable by time', 'zh-CN': '让订单列表可以按时间排序' },
    { en: 'Refactor the price formatter and add tests', 'zh-CN': '重构价格格式化函数并补上测试' }
  ],
  coderTexts: [
    { en: 'Done — the toggle lives in the header and remembers the choice. Tests pass.', 'zh-CN': '搞定：开关放在顶栏，会记住选择，测试全部通过。' },
    { en: 'Fixed the rounding in `cartTotal()` and added a regression test.', 'zh-CN': '修好了 `cartTotal()` 的四舍五入，并加了回归测试。' },
    { en: 'Sorting works for both directions; I also kept the old default.', 'zh-CN': '排序正反向都可以用了，默认顺序保持不变。' }
  ],
  leadPrompts: [
    { en: 'Plan and implement table reservations', 'zh-CN': '规划并实现餐桌预订功能' },
    { en: 'Find where we load the menu and add caching', 'zh-CN': '找出加载菜单的地方并加上缓存' }
  ],
  leadTexts: [
    { en: 'Reservations are in: model, API route and a small form. Next step would be e-mail confirmations.', 'zh-CN': '预订功能完成：数据模型、接口和一个小表单。下一步可以做邮件确认。' },
    { en: 'Menu loading is now cached for 5 minutes with a manual refresh button.', 'zh-CN': '菜单加载现在有 5 分钟缓存，还加了手动刷新按钮。' }
  ],
  subTask: { en: 'Explore the codebase and report where the menu data is loaded', 'zh-CN': '浏览代码库，报告菜单数据是在哪里加载的' },
  subDesc: [
    { en: 'Explore menu loading', 'zh-CN': '调查菜单加载' },
    { en: 'Survey reservation code', 'zh-CN': '梳理预订相关代码' }
  ],
  subTexts: [
    { en: 'Menu data is fetched in `src/api/menu.ts` and used by `MenuPage` and `Cart`.', 'zh-CN': '菜单数据在 `src/api/menu.ts` 里获取，被 `MenuPage` 和 `Cart` 使用。' }
  ],
  todos: [
    { en: 'Design the data model', 'zh-CN': '设计数据模型' },
    { en: 'Implement the API route', 'zh-CN': '实现接口' },
    { en: 'Build the form and wire it up', 'zh-CN': '做表单并接上接口' }
  ],
  opsPrompts: [
    { en: 'Deploy the auth service to staging', 'zh-CN': '把认证服务部署到预发环境' },
    { en: 'Rotate the staging database password', 'zh-CN': '轮换预发数据库的密码' }
  ],
  opsTexts: [
    { en: 'Staging is updated and healthy (3/3 pods ready).', 'zh-CN': '预发环境已更新，运行正常（3/3 个 Pod 就绪）。' },
    { en: 'Password rotated and the secret re-applied.', 'zh-CN': '密码已轮换，密钥也重新应用了。' }
  ],
  flakyPrompts: [
    { en: 'Check the OAuth provider docs for the new scopes', 'zh-CN': '查一下 OAuth 提供方文档里的新权限范围' },
    { en: 'Summarize the token refresh RFC section', 'zh-CN': '总结一下令牌刷新那一节 RFC' }
  ],
  flakyTexts: [
    { en: 'Two new scopes are needed: `profile.read` and `orgs.list`.', 'zh-CN': '需要两个新的权限范围：`profile.read` 和 `orgs.list`。' }
  ],
  writerPrompts: [
    { en: 'Write a getting-started guide for the CLI', 'zh-CN': '给命令行工具写一份快速上手指南' },
    { en: 'Update the README with the new sync command', 'zh-CN': '在 README 里补充新的 sync 命令' },
    { en: 'Document the config file format', 'zh-CN': '写一下配置文件格式的文档' }
  ],
  writerTexts: [
    { en: 'The guide is in `docs/guide.md` with three short examples.', 'zh-CN': '指南写在 `docs/guide.md`，附了三个小例子。' },
    { en: 'README updated; I also fixed two broken links.', 'zh-CN': 'README 更新好了，顺手修了两个失效链接。' }
  ],
  sleepyPrompts: [
    { en: 'Add a --json flag to the list command', 'zh-CN': '给 list 命令加一个 --json 参数' },
    { en: 'Speed up note search', 'zh-CN': '加快笔记搜索速度' }
  ],
  sleepyTexts: [
    { en: 'Added `--json`; output is stable and covered by a snapshot test.', 'zh-CN': '加好了 `--json`，输出稳定，并有快照测试覆盖。' }
  ],
  visitorPrompts: [
    { en: 'Compare rate-limit strategies for our public API', 'zh-CN': '比较一下我们公开接口的限流策略' },
    { en: 'Research how other apps handle offline sync', 'zh-CN': '调研一下别的应用怎么做离线同步' }
  ],
  visitorTexts: [
    { en: 'Token bucket fits best: bursty clients, simple to reason about. Summary is in the notes.', 'zh-CN': '令牌桶最合适：允许突发、易于理解。总结已写进笔记。' }
  ],
  // (WP8) live thoughts, per role
  coderThoughts: [
    { en: 'Let me look at how the component reads the theme first…', 'zh-CN': '先看看组件是怎么读取主题的…' },
    { en: 'The rounding happens before the discount, that explains the cent', 'zh-CN': '四舍五入发生在打折之前，难怪差一分钱' },
    { en: 'I should keep the old default order so nothing else breaks', 'zh-CN': '保留原来的默认排序，免得别处出问题' },
    { en: 'Tests are green; one more pass over the edge cases', 'zh-CN': '测试通过了，再过一遍边界情况' },
    { en: 'Grep shows two call sites — both need the new argument', 'zh-CN': '搜到两处调用，都要补上新参数' }
  ],
  leadThoughts: [
    { en: 'Split this into model, API and form; delegate the code survey', 'zh-CN': '拆成数据模型、接口、表单三块，代码调研交给实习生' },
    { en: 'The report says menu data comes from src/api/menu.ts — cache there', 'zh-CN': '报告说菜单数据来自 src/api/menu.ts，就在那里加缓存' },
    { en: 'Reservations need a time slot check before saving', 'zh-CN': '预订保存前要先检查时间段冲突' },
    { en: 'Update the todo list, then write the form', 'zh-CN': '先更新待办，再写表单' }
  ],
  subThoughts: [
    { en: 'Start with a glob over src to find the API layer', 'zh-CN': '先用 glob 扫一遍 src，找到接口层' },
    { en: 'fetchMenu is used in two pages; note both for the report', 'zh-CN': 'fetchMenu 在两个页面里用到，报告里都写上' }
  ],
  opsThoughts: [
    { en: 'Check the staging manifest before applying anything', 'zh-CN': '先检查预发的部署清单，再动手' },
    { en: 'Applying needs kubectl — I have to ask for permission', 'zh-CN': '要执行 kubectl，得先请你授权' },
    { en: 'Pods are rolling; wait for 3/3 ready', 'zh-CN': 'Pod 正在滚动更新，等 3/3 就绪' }
  ],
  flakyThoughts: [
    { en: 'The provider docs list scopes on the reference page', 'zh-CN': '提供方文档的参考页列出了权限范围' },
    { en: 'Compare the new scopes with what scopes.ts requests now', 'zh-CN': '对比一下新范围和 scopes.ts 现在申请的' }
  ],
  writerThoughts: [
    { en: 'A getting-started guide needs install, first run and one example', 'zh-CN': '快速上手要有安装、首次运行和一个例子' },
    { en: 'Two README links point to the old wiki; fix them while here', 'zh-CN': 'README 里有两个链接指向旧 wiki，顺手修掉' },
    { en: 'Keep the examples short enough to copy and paste', 'zh-CN': '例子要短，方便直接复制' }
  ],
  sleepyThoughts: [
    { en: 'Search scans every note; an index would make it instant', 'zh-CN': '搜索每次都扫全部笔记，加个索引就快了' },
    { en: 'The --json output must stay stable for scripts', 'zh-CN': '--json 的输出要稳定，脚本会依赖它' }
  ],
  visitorThoughts: [
    { en: 'Token bucket vs sliding window: which handles bursts better?', 'zh-CN': '令牌桶和滑动窗口，哪个更能扛突发流量？' },
    { en: 'Two articles agree; one more source to be sure', 'zh-CN': '两篇文章结论一致，再找一个来源确认' }
  ],
  apiError: { en: 'API Error: 529 {"type":"overloaded_error","message":"Overloaded"}', 'zh-CN': 'API Error: 529 {"type":"overloaded_error","message":"Overloaded"}' }
} satisfies Record<string, Pool | L10n>;

interface Scheduled {
  at: number;
  seq: number;
  run: () => void;
}

const MIN = 60_000;
const SEC = 1000;

/** Builder for one agent's sequence of events on the scenario timeline. */
class Seq {
  constructor(
    private readonly sc: DemoScenario,
    readonly ref: AgentRef,
    public t: number,
    private readonly historical = false
  ) {}

  wait(ms: number): this {
    this.t += Math.max(0, Math.round(ms));
    return this;
  }

  emit(body: NormalizedEventBody): this {
    this.sc.at(this.t, body, this.ref, this.historical);
    return this;
  }

  then(fn: (t: number) => void): this {
    const t = this.t;
    this.sc.schedule(t, () => fn(t));
    return this;
  }

  meta(p: Project, model: string, permissionMode: string, extra: Partial<Extract<NormalizedEventBody, { type: 'session.meta' }>> = {}): this {
    return this.emit({
      type: 'session.meta',
      cwd: p.cwd,
      gitBranch: p.branch,
      model,
      version: '2.1.347',
      entrypoint: 'cli',
      permissionMode,
      origin: 'demo',
      ...extra
    });
  }

  prompt(text: string): this {
    return this.emit({ type: 'user.prompt', text });
  }

  /** a thinking block; with `thought` it carries readable text (live text in the widget) */
  think(ms: number, thought?: string): this {
    this.emit(thought ? { type: 'assistant.thinking', text: thought } : { type: 'assistant.thinking' });
    this.usage();
    return this.wait(ms);
  }

  text(text: string): this {
    return this.emit({ type: 'assistant.text', text });
  }

  usage(): this {
    const r = this.sc.rand;
    return this.emit({
      type: 'usage',
      messageId: this.sc.nextId('msg'),
      usage: {
        input: Math.round(200 + r() * 3000),
        output: Math.round(80 + r() * 700),
        cacheRead: Math.round(8_000 + r() * 50_000),
        cacheWrite: Math.round(r() * 4_000)
      }
    });
  }

  tool(name: string, input: Record<string, unknown>, ms: number, opts: { isError?: boolean; preview?: string } = {}): this {
    const id = this.sc.nextId('toolu');
    this.emit({ type: 'tool.start', toolUseId: id, name, input });
    if (name === 'TodoWrite' && Array.isArray(input.todos)) this.emit({ type: 'todos', todos: input.todos as TodoItem[] });
    this.wait(ms);
    const end: NormalizedEventBody = { type: 'tool.end', toolUseId: id, isError: !!opts.isError };
    if (opts.preview) end.preview = opts.preview;
    return this.emit(end);
  }

  end(reason: 'end_turn' | 'error' | 'interrupted' = 'end_turn', error?: string): this {
    return this.emit(error ? { type: 'turn.end', reason, error } : { type: 'turn.end', reason });
  }
}

export class DemoScenario {
  readonly startAt: number;
  readonly rand: () => number;
  locale: Locale;

  private readonly queue: Scheduled[] = [];
  private seqNo = 0;
  private idNo = 0;
  private out: NormalizedEvent[] = [];
  private readonly present = new Set<string>();
  private visitorCycle = 0;
  private subCycle = 0;

  constructor(opts: DemoScenarioOptions) {
    this.startAt = opts.startAt;
    this.rand = prng(opts.seed ?? 0x0ff1ce);
    this.locale = opts.locale ?? 'en';
    this.plan();
  }

  /** All events due at or before `now`, in time order. */
  advance(now: number): NormalizedEvent[] {
    this.out = [];
    while (this.queue.length) {
      const next = this.queue[0];
      if (!next || next.at > now) break;
      this.queue.shift();
      next.run();
    }
    const out = this.out;
    this.out = [];
    return out;
  }

  /** Session ids of demo agents that are currently in the office (not ended). */
  activeSessionIds(): string[] {
    return [...this.present];
  }

  /** `session.end` for every demo agent still present (demo switched off). */
  endAll(at: number): NormalizedEvent[] {
    const out: NormalizedEvent[] = [...this.present].map((sessionId) => ({
      type: 'session.end' as const,
      reason: 'demo-off',
      ref: { sessionId },
      at,
      source: 'demo' as const
    }));
    this.present.clear();
    this.queue.length = 0;
    return out;
  }

  /* --------------------------------- internals --------------------------------- */

  /** @internal */
  nextId(prefix: string): string {
    return `demo-${prefix}-${++this.idNo}`;
  }

  /** @internal schedule a callback on the timeline */
  schedule(at: number, run: () => void): void {
    const item: Scheduled = { at, seq: ++this.seqNo, run };
    // insert keeping (at, seq) order; the queue is small
    let i = this.queue.length;
    while (i > 0) {
      const prev = this.queue[i - 1];
      if (!prev || prev.at <= at) break;
      i--;
    }
    this.queue.splice(i, 0, item);
  }

  /** @internal schedule one event */
  at(t: number, body: NormalizedEventBody, ref: AgentRef, historical: boolean): void {
    this.schedule(t, () => {
      const e = { ...body, ref: { ...ref }, at: t, source: 'demo' } as NormalizedEvent;
      if (historical) e.historical = true;
      if (body.type === 'session.end') this.present.delete(ref.sessionId);
      else if (!ref.subagentId) this.present.add(ref.sessionId);
      this.out.push(e);
    });
  }

  private pick<V>(arr: readonly V[]): V {
    const v = arr[Math.floor(this.rand() * arr.length) % arr.length];
    if (v === undefined) throw new Error('empty pool');
    return v;
  }

  private l(s: L10n): string {
    return s[this.locale];
  }

  private between(a: number, b: number): number {
    return a + this.rand() * (b - a);
  }

  /** a random thought of a pool, in the scenario's language */
  private th(pool: Pool): string {
    return this.l(this.pick(pool));
  }

  private plan(): void {
    const t0 = this.startAt;
    this.coder(new Seq(this, { sessionId: 'demo-coder' }, t0 + 1 * SEC).meta(PROJECTS.cafe, 'claude-sonnet-4-5', 'acceptEdits', { title: 'Pixel Cafe UI' }).wait(1 * SEC).t);
    this.lead(new Seq(this, { sessionId: 'demo-lead' }, t0 + 3 * SEC).meta(PROJECTS.cafe, 'claude-opus-4-5', 'default', { title: 'Reservations' }).wait(1 * SEC).t);
    // ops: already waiting for permission when the office opens (hand raised)
    this.opsWaitingAtOpen(t0);
    // flaky: its last turn failed just before the office opened (stopped by an error)
    const failed = new Seq(this, { sessionId: 'demo-flaky' }, t0 - 70 * SEC, true)
      .meta(PROJECTS.orbit, 'claude-haiku-4-5', 'default', { title: 'OAuth scopes' })
      .prompt(this.l(this.pick(T.flakyPrompts)))
      .think(3 * SEC, this.th(T.flakyThoughts))
      .tool('WebFetch', { url: 'https://auth.example.com/docs/scopes', prompt: 'list scopes' }, 3 * SEC)
      .think(2 * SEC)
      .end('error', this.l(T.apiError));
    this.flaky(Math.max(t0 + 40 * SEC, failed.t + this.between(70, 90) * SEC), false);
    // writer: finished a turn ~3 minutes ago that the user has not looked at (holds a document)
    const doc = new Seq(this, { sessionId: 'demo-writer' }, t0 - 4 * MIN, true)
      .meta(PROJECTS.notes, 'claude-sonnet-4-5', 'acceptEdits', { title: 'CLI docs' })
      .prompt(this.l(T.writerPrompts[0] as L10n))
      .think(3 * SEC, this.th(T.writerThoughts))
      .tool('Read', { file_path: `${PROJECTS.notes.cwd}/README.md` }, 2 * SEC)
      .tool('Write', { file_path: `${PROJECTS.notes.cwd}/docs/guide.md`, content: '…' }, 6 * SEC)
      .tool('Edit', { file_path: `${PROJECTS.notes.cwd}/README.md`, old_string: 'a', new_string: 'b' }, 3 * SEC)
      .tool('Bash', { command: 'npm run docs:check', description: 'Check docs links' }, 4 * SEC)
      .think(2 * SEC)
      .text(this.l(T.writerTexts[0] as L10n))
      .end();
    this.writer(Math.max(t0 + 90 * SEC, doc.t + 60 * SEC));
    // sleepy: finished a turn ~7.5 minutes ago (historical) -> resting with a delivery right away
    const old = new Seq(this, { sessionId: 'demo-sleepy' }, t0 - 9 * MIN, true)
      .meta(PROJECTS.notes, 'claude-opus-4-5', 'default', { title: 'Notes search' })
      .prompt(this.l(this.pick(T.sleepyPrompts)))
      .think(4 * SEC, this.th(T.sleepyThoughts))
      .tool('Read', { file_path: `${PROJECTS.notes.cwd}/src/search.ts` }, 3 * SEC)
      .tool('Edit', { file_path: `${PROJECTS.notes.cwd}/src/search.ts`, old_string: 'a', new_string: 'b' }, 4 * SEC)
      .tool('Bash', { command: 'npm test', description: 'Run tests' }, 6 * SEC)
      .think(5 * SEC, this.th(T.sleepyThoughts));
    old.wait(60 * SEC).text(this.l(this.pick(T.sleepyTexts))).end();
    this.sleepy(t0 + 4 * MIN);
    this.visitor(t0 + 70 * SEC);
  }

  /** coding loop: Read -> Grep -> Edit -> Bash test */
  private coder(t: number): void {
    const p = PROJECTS.cafe.cwd;
    const file = this.pick(['src/components/Menu.tsx', 'src/cart/total.ts', 'src/orders/List.tsx', 'src/format/price.ts']);
    const s = new Seq(this, { sessionId: 'demo-coder' }, t)
      .prompt(this.l(this.pick(T.coderPrompts)))
      .think(this.between(2, 4) * SEC, this.th(T.coderThoughts))
      .tool('Read', { file_path: `${p}/${file}` }, this.between(1.5, 3) * SEC)
      .think(this.between(1, 2) * SEC)
      .tool('Grep', { pattern: this.pick(['useTheme', 'cartTotal', 'sortBy', 'formatPrice']), path: `${p}/src` }, this.between(1, 2) * SEC)
      .think(this.between(1, 3) * SEC, this.th(T.coderThoughts))
      .tool('Edit', { file_path: `${p}/${file}`, old_string: 'a', new_string: 'b' }, this.between(2, 4) * SEC);
    if (this.rand() < 0.6) s.tool('Edit', { file_path: `${p}/src/App.tsx`, old_string: 'a', new_string: 'b' }, this.between(2, 3) * SEC);
    s.tool('Bash', { command: 'npm test -- --run', description: 'Run unit tests' }, this.between(4, 8) * SEC, { preview: '✓ 42 tests passed' })
      .think(this.between(1, 2) * SEC, this.th(T.coderThoughts))
      .text(this.l(this.pick(T.coderTexts)))
      .end()
      .wait(this.between(25, 60) * SEC)
      .then((next) => this.coder(next));
  }

  /** planning + delegation to a subagent */
  private lead(t: number): void {
    const p = PROJECTS.cafe.cwd;
    const todos = T.todos.map((x) => this.l(x));
    const mk = (doneCount: number): TodoItem[] =>
      todos.map((content, i) => ({
        content,
        status: i < doneCount ? 'completed' : i === doneCount ? 'in_progress' : 'pending',
        activeForm: content
      }));
    const desc = this.l(this.pick(T.subDesc));
    const s = new Seq(this, { sessionId: 'demo-lead' }, t)
      .prompt(this.l(this.pick(T.leadPrompts)))
      .think(this.between(3, 5) * SEC, this.th(T.leadThoughts))
      .tool('TodoWrite', { todos: mk(0) }, 1 * SEC)
      .think(this.between(1, 2) * SEC, this.th(T.leadThoughts));
    const agentToolId = this.nextId('toolu');
    s.emit({ type: 'tool.start', toolUseId: agentToolId, name: 'Agent', input: { description: desc, subagent_type: 'Explore', prompt: this.l(T.subTask) } });
    const subId = `explorer-${this.subCycle++ % 3}`;
    const sub = new Seq(this, { sessionId: 'demo-lead', subagentId: subId }, s.t + 1 * SEC)
      .emit({ type: 'subagent.meta', description: desc, subagentType: 'Explore', parentToolUseId: agentToolId })
      .emit({ type: 'session.meta', cwd: p, gitBranch: PROJECTS.cafe.branch, model: 'claude-haiku-4-5', version: '2.1.347', entrypoint: 'cli' })
      .prompt(this.l(T.subTask))
      .think(this.between(1, 2) * SEC, this.th(T.subThoughts))
      .tool('Glob', { pattern: 'src/**/*.ts' }, this.between(1, 2) * SEC)
      .tool('Read', { file_path: `${p}/src/api/menu.ts` }, this.between(2, 3) * SEC)
      .think(this.between(1, 2) * SEC)
      .tool('Grep', { pattern: 'fetchMenu', path: `${p}/src` }, this.between(1, 2) * SEC)
      .tool('Read', { file_path: `${p}/src/pages/MenuPage.tsx` }, this.between(2, 3) * SEC)
      .think(this.between(2, 3) * SEC, this.th(T.subThoughts))
      .text(this.l(this.pick(T.subTexts)))
      .end();
    s.t = sub.t + 1 * SEC;
    s.emit({ type: 'tool.end', toolUseId: agentToolId, isError: false, preview: 'Report received' })
      .think(this.between(1, 2) * SEC, this.th(T.leadThoughts))
      .tool('TodoWrite', { todos: mk(1) }, 1 * SEC)
      .tool('Edit', { file_path: `${p}/src/api/menu.ts`, old_string: 'a', new_string: 'b' }, this.between(3, 5) * SEC)
      .tool('Write', { file_path: `${p}/src/reservations/form.tsx`, content: '…' }, this.between(3, 5) * SEC)
      .tool('TodoWrite', { todos: mk(3) }, 1 * SEC)
      .think(this.between(1, 2) * SEC)
      .text(this.l(this.pick(T.leadTexts)))
      .end()
      .wait(this.between(40, 70) * SEC)
      .then((next) => this.lead(next));
  }

  /** a Bash call that waits for (certain) permission */
  private ops(t: number): void {
    this.opsTurn(new Seq(this, { sessionId: 'demo-ops' }, t), this.between(12, 18) * SEC);
  }

  /** the first ops turn started before the office opened: it is waiting when the office opens */
  private opsWaitingAtOpen(t0: number): void {
    const s = new Seq(this, { sessionId: 'demo-ops' }, t0 - 45 * SEC, true).meta(PROJECTS.orbit, 'claude-sonnet-4-5', 'default', {
      title: 'Staging deploys'
    });
    this.opsTurn(s, this.between(30, 40) * SEC, t0);
  }

  /** `liveFrom`: events before this time are historical (already happened when the office opened) */
  private opsTurn(s: Seq, waitMs: number, liveFrom?: number): void {
    s.wait(1 * SEC)
      .prompt(this.l(this.pick(T.opsPrompts)))
      .think(this.between(2, 4) * SEC, this.th(T.opsThoughts))
      .tool('Read', { file_path: `${PROJECTS.orbit.cwd}/deploy/staging.yaml` }, this.between(1, 2) * SEC)
      .think(this.between(1, 2) * SEC, this.l(T.opsThoughts[1] as L10n));
    const id = this.nextId('toolu');
    const input = { command: 'kubectl apply -f deploy/staging.yaml', description: 'Deploy to staging' };
    s.emit({ type: 'tool.start', toolUseId: id, name: 'Bash', input })
      .wait(1 * SEC)
      .emit({ type: 'waiting', reason: 'permission', certain: true, message: 'Bash: kubectl apply -f deploy/staging.yaml' });
    // the rest happens after the office opened (live)
    const rest = liveFrom !== undefined ? new Seq(this, s.ref, Math.max(liveFrom, s.t) + waitMs) : s.wait(waitMs);
    rest
      .emit({ type: 'waiting.cleared' })
      .wait(this.between(3, 5) * SEC)
      .emit({ type: 'tool.end', toolUseId: id, isError: false, preview: 'deployment.apps/auth configured' })
      .think(this.between(1, 2) * SEC, this.l(T.opsThoughts[2] as L10n))
      .text(this.l(this.pick(T.opsTexts)))
      .end()
      .wait(this.between(35, 60) * SEC)
      .then((next) => this.ops(next));
  }

  /** alternates between an API error and a successful turn */
  private flaky(t: number, fail: boolean): void {
    const s = new Seq(this, { sessionId: 'demo-flaky' }, t)
      .prompt(this.l(this.pick(T.flakyPrompts)))
      .think(this.between(2, 3) * SEC, this.th(T.flakyThoughts))
      .tool('WebFetch', { url: 'https://auth.example.com/docs/scopes', prompt: 'list scopes' }, this.between(2, 3) * SEC)
      .think(this.between(1, 2) * SEC, this.th(T.flakyThoughts));
    if (fail) {
      s.end('error', this.l(T.apiError)).wait(this.between(30, 45) * SEC);
    } else {
      s.tool('Read', { file_path: `${PROJECTS.orbit.cwd}/src/auth/scopes.ts` }, this.between(1, 2) * SEC)
        .text(this.l(this.pick(T.flakyTexts)))
        .end()
        .wait(this.between(40, 60) * SEC);
    }
    s.then((next) => this.flaky(next, !fail));
  }

  /** documentation writer */
  private writer(t: number): void {
    const p = PROJECTS.notes.cwd;
    new Seq(this, { sessionId: 'demo-writer' }, t)
      .prompt(this.l(this.pick(T.writerPrompts)))
      .think(this.between(2, 4) * SEC, this.th(T.writerThoughts))
      .tool('Read', { file_path: `${p}/README.md` }, this.between(1, 2) * SEC)
      .tool('Glob', { pattern: 'docs/**/*.md' }, 1 * SEC)
      .think(this.between(2, 3) * SEC, this.th(T.writerThoughts))
      .tool('Write', { file_path: `${p}/docs/guide.md`, content: '…' }, this.between(4, 6) * SEC)
      .tool('Edit', { file_path: `${p}/README.md`, old_string: 'a', new_string: 'b' }, this.between(2, 3) * SEC)
      .text(this.l(this.pick(T.writerTexts)))
      .end()
      .wait(this.between(30, 50) * SEC)
      .then((next) => this.writer(next));
  }

  /** rests for a long time between short bursts of work */
  private sleepy(t: number): void {
    const p = PROJECTS.notes.cwd;
    new Seq(this, { sessionId: 'demo-sleepy' }, t)
      .prompt(this.l(this.pick(T.sleepyPrompts)))
      .think(this.between(3, 5) * SEC, this.th(T.sleepyThoughts))
      .tool('Read', { file_path: `${p}/src/commands/list.ts` }, this.between(2, 3) * SEC)
      .tool('Edit', { file_path: `${p}/src/commands/list.ts`, old_string: 'a', new_string: 'b' }, this.between(3, 4) * SEC)
      .tool('Bash', { command: 'npm test', description: 'Run tests' }, this.between(5, 8) * SEC)
      .text(this.l(this.pick(T.sleepyTexts)))
      .end()
      .wait(this.between(6, 8) * MIN)
      .then((next) => this.sleepy(next));
  }

  /** a researcher who arrives, works briefly and leaves (alternating identities) */
  private visitor(t: number): void {
    const id = `demo-visitor-${this.visitorCycle++ % 2}`;
    const proj = this.visitorCycle % 2 === 1 ? PROJECTS.orbit : PROJECTS.notes;
    new Seq(this, { sessionId: id }, t)
      .meta(proj, 'claude-opus-4-5', 'plan', { title: 'Research' })
      .wait(1 * SEC)
      .prompt(this.l(this.pick(T.visitorPrompts)))
      .think(this.between(2, 4) * SEC, this.th(T.visitorThoughts))
      .tool('WebSearch', { query: this.pick(['rate limiting token bucket', 'offline sync CRDT']) }, this.between(2, 3) * SEC)
      .tool('WebFetch', { url: 'https://example.org/articles/1', prompt: 'summarize' }, this.between(2, 4) * SEC)
      .think(this.between(1, 2) * SEC, this.th(T.visitorThoughts))
      .tool('WebFetch', { url: 'https://example.org/articles/2', prompt: 'summarize' }, this.between(2, 3) * SEC)
      .text(this.l(this.pick(T.visitorTexts)))
      .end()
      .wait(this.between(15, 25) * SEC)
      .emit({ type: 'session.end', reason: 'exit' })
      .then(() => this.visitor(t + 4 * MIN));
  }
}

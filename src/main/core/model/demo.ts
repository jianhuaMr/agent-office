/**
 * DemoScenario — deterministic (seeded) generator of NormalizedEvents that make the office
 * look alive without any real Claude Code session: 7 agents (+ a subagent) across the four
 * showcase departments (Finance, Analytics, Docs, Engineering) with realistic sequences (prompts, thinking, Read/Grep/Edit/Bash/WebSearch/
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

/**
 * (WP12) The four showcase departments of the demo staff directory (`DEMO_DEPARTMENTS` in
 * @shared/demoStaff): Finance, Analytics, Docs and Engineering. Their deliverables are realistic
 * kinds (a reconciliation sheet, a chart and a deck, documents, code, plain notes); demo paths
 * become `demo://…` and are never checked on disk or opened.
 */
const PROJECTS = {
  finance: { cwd: '/work/finance-reports', branch: 'main' },
  analytics: { cwd: '/work/sales-analytics', branch: 'main' },
  docs: { cwd: '/work/handbook', branch: 'main' },
  shop: { cwd: '/work/pixel-shop', branch: 'feat/pickup' }
} satisfies Record<string, Project>;

type L10n = { en: string; 'zh-CN': string };
type Pool = L10n[];

/** deliverable file names, in the scenario's language (English text never carries CJK) */
const F = {
  reconciliation: { en: 'reconciliation-2026-12.xlsx', 'zh-CN': '12月对账表.xlsx' },
  trendChart: { en: 'sales-trend.png', 'zh-CN': '销售趋势.png' },
  reviewDeck: { en: 'quarterly-review.pptx', 'zh-CN': '季度分析.pptx' },
  segments: { en: 'customer-segments.xlsx', 'zh-CN': '客户分层.xlsx' },
  onboarding: { en: 'onboarding-guide.md', 'zh-CN': '入职指南.md' },
  handbookSrc: { en: 'handbook.md', 'zh-CN': '员工手册.md' },
  handbook: { en: 'employee-handbook.docx', 'zh-CN': '员工手册.docx' }
} satisfies Record<string, L10n>;

const T = {
  coderPrompts: [
    { en: 'Add a dark mode toggle to the product page', 'zh-CN': '给商品页加一个深色模式开关' },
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
    { en: 'Plan and implement store pickup time slots', 'zh-CN': '规划并实现到店自提的时间段功能' },
    { en: 'Find where we load the product catalog and add caching', 'zh-CN': '找出加载商品目录的地方并加上缓存' }
  ],
  leadTexts: [
    { en: 'Pickup slots are in: model, API route and a small form. Next step would be e-mail confirmations.', 'zh-CN': '自提时间段完成：数据模型、接口和一个小表单。下一步可以做邮件确认。' },
    { en: 'Catalog loading is now cached for 5 minutes with a manual refresh button.', 'zh-CN': '商品目录现在有 5 分钟缓存，还加了手动刷新按钮。' }
  ],
  subTask: { en: 'Explore the codebase and report where the catalog data is loaded', 'zh-CN': '浏览代码库，报告商品目录数据是在哪里加载的' },
  subDesc: [
    { en: 'Explore catalog loading', 'zh-CN': '调查商品目录加载' },
    { en: 'Survey checkout code', 'zh-CN': '梳理结账相关代码' }
  ],
  subTexts: [
    { en: 'Catalog data is fetched in `src/api/catalog.ts` and used by `ProductPage` and `Cart`.', 'zh-CN': '商品目录数据在 `src/api/catalog.ts` 里获取，被 `ProductPage` 和 `Cart` 使用。' }
  ],
  todos: [
    { en: 'Design the data model', 'zh-CN': '设计数据模型' },
    { en: 'Implement the API route', 'zh-CN': '实现接口' },
    { en: 'Build the form and wire it up', 'zh-CN': '做表单并接上接口' }
  ],
  // finance: a reconciliation that needs permission to run its script
  opsPrompts: [
    { en: "Reconcile December's bank statement against the ledger", 'zh-CN': '把 12 月的银行流水和账本对一下账' },
    { en: 'Redo the December reconciliation with the late invoices', 'zh-CN': '加上补来的发票，重新做一遍 12 月对账' }
  ],
  opsTexts: [
    {
      en: 'Reconciliation done: all 1,284 December transactions matched except 3, listed on the "Differences" sheet of `reconciliation-2026-12.xlsx`.',
      'zh-CN': '对账完成：12 月 1,284 笔流水只有 3 笔对不上，已列在 `12月对账表.xlsx` 的「差异」页。'
    },
    {
      en: 'Updated `reconciliation-2026-12.xlsx`: the late invoices close two of the three differences.',
      'zh-CN': '`12月对账表.xlsx` 已更新：补来的发票消掉了三笔差异里的两笔。'
    }
  ],
  // analytics: charts and a deck (its model is overloaded every other turn)
  flakyPrompts: [
    { en: 'Chart the Q4 sales trend by week', 'zh-CN': '按周画一下第四季度的销售趋势' },
    { en: 'Turn the quarter numbers into a short review deck', 'zh-CN': '把这个季度的数据做成一份简短的汇报 PPT' }
  ],
  flakyTexts: [
    { en: 'Q4 sales grew 12% over Q3; the weekly trend is in `sales-trend.png`.', 'zh-CN': '第四季度销售额环比增长 12%，按周的趋势图在 `销售趋势.png`。' },
    { en: 'The review deck has 6 slides: summary, trend, top regions, risks. See `quarterly-review.pptx`.', 'zh-CN': '汇报 PPT 一共 6 页：总结、趋势、重点区域、风险。见 `季度分析.pptx`。' }
  ],
  writerPrompts: [
    { en: 'Write an onboarding guide for new hires', 'zh-CN': '给新同事写一份入职指南' },
    { en: 'Update the employee handbook with the new leave policy and export it to Word', 'zh-CN': '把新的请假制度写进员工手册，并导出成 Word' },
    { en: 'Add a section on expense claims to the onboarding guide', 'zh-CN': '在入职指南里补一节报销流程' }
  ],
  writerTexts: [
    { en: 'The guide is in `onboarding-guide.md`: first day, accounts, who to ask, with a checklist.', 'zh-CN': '指南写好了，在 `入职指南.md`：第一天安排、账号开通、找谁帮忙，附一张清单。' },
    { en: 'Handbook updated and exported as `employee-handbook.docx`; I also fixed two outdated links.', 'zh-CN': '员工手册已更新并导出为 `员工手册.docx`，顺手修了两个过期链接。' }
  ],
  sleepyPrompts: [
    { en: 'Segment our customers by order frequency and value', 'zh-CN': '按下单频率和金额给客户分个层' },
    { en: 'Refresh the customer segments with this month’s orders', 'zh-CN': '用本月订单刷新一下客户分层' }
  ],
  sleepyTexts: [
    { en: 'Four segments: 8% loyal, 23% regular, 41% occasional, 28% dormant. Details in `customer-segments.xlsx`.', 'zh-CN': '分成四层：忠实 8%、常客 23%、偶尔 41%、沉睡 28%，明细见 `客户分层.xlsx`。' }
  ],
  // visitors only answer in words (a plain note, no files)
  visitorPrompts: [
    { en: 'How do other companies automate invoice matching?', 'zh-CN': '别的公司是怎么做发票自动匹配的？' },
    { en: 'What should a good onboarding checklist include?', 'zh-CN': '一份好的入职清单应该包括哪些内容？' }
  ],
  visitorTexts: [
    {
      en: 'Most match on amount + date ± 3 days, then fall back to the reference number; about 95% match automatically, the rest go to a review queue.',
      'zh-CN': '大多先按金额加 ±3 天的日期匹配，再用单号兜底；约 95% 能自动对上，其余进人工复核队列。'
    },
    {
      en: 'Accounts and equipment before day one, a named buddy, a 30-day plan, and a check-in after the first week.',
      'zh-CN': '入职前开好账号和设备、指定一位伙伴、一份 30 天计划，第一周结束时聊一次。'
    }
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
    { en: 'The report says catalog data comes from src/api/catalog.ts — cache there', 'zh-CN': '报告说商品目录来自 src/api/catalog.ts，就在那里加缓存' },
    { en: 'Pickup slots need a capacity check before saving', 'zh-CN': '自提时间段保存前要先检查名额' },
    { en: 'Update the todo list, then write the form', 'zh-CN': '先更新待办，再写表单' }
  ],
  subThoughts: [
    { en: 'Start with a glob over src to find the API layer', 'zh-CN': '先用 glob 扫一遍 src，找到接口层' },
    { en: 'fetchCatalog is used in two pages; note both for the report', 'zh-CN': 'fetchCatalog 在两个页面里用到，报告里都写上' }
  ],
  opsThoughts: [
    { en: 'Check the column names of the bank export first', 'zh-CN': '先看看银行导出文件的列名' },
    { en: 'The script writes the workbook — I have to ask before running it', 'zh-CN': '对账脚本会写出表格，运行前得先请你授权' },
    { en: 'Three transactions have no matching invoice; list them separately', 'zh-CN': '有三笔流水找不到对应发票，单独列出来' }
  ],
  flakyThoughts: [
    { en: 'Weekly totals first, then the chart', 'zh-CN': '先算每周合计，再画图' },
    { en: 'December has a holiday dip — call it out in the notes', 'zh-CN': '12 月有个节假日低谷，要在备注里说明' }
  ],
  writerThoughts: [
    { en: 'A guide for day one needs accounts, people and a checklist', 'zh-CN': '第一天的指南要讲账号、找谁、再加一张清单' },
    { en: 'Two handbook links point to the old intranet; fix them while here', 'zh-CN': '手册里有两个链接指向旧内网，顺手修掉' },
    { en: 'Keep each section short enough to read on a phone', 'zh-CN': '每一节都要短，手机上也能看完' }
  ],
  sleepyThoughts: [
    { en: 'Frequency and value split cleanly into four groups', 'zh-CN': '按频率和金额正好能分成四组' },
    { en: 'Dormant means no order in 90 days — keep that definition stable', 'zh-CN': '沉睡定义为 90 天没下单，这个口径要保持不变' }
  ],
  visitorThoughts: [
    { en: 'Amount and date catch most matches; what about the rest?', 'zh-CN': '金额加日期能对上大部分，剩下的怎么办？' },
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
    this.coder(new Seq(this, { sessionId: 'demo-coder' }, t0 + 1 * SEC).meta(PROJECTS.shop, 'claude-sonnet-4-5', 'acceptEdits', { title: 'Pixel Shop UI' }).wait(1 * SEC).t);
    this.lead(new Seq(this, { sessionId: 'demo-lead' }, t0 + 3 * SEC).meta(PROJECTS.shop, 'claude-opus-4-5', 'default', { title: 'Store pickup' }).wait(1 * SEC).t);
    // finance: already waiting for permission when the office opens (hand raised)
    this.opsWaitingAtOpen(t0);
    // analytics: its last turn failed just before the office opened (stopped by an error)
    const a = PROJECTS.analytics.cwd;
    const failed = new Seq(this, { sessionId: 'demo-flaky' }, t0 - 70 * SEC, true)
      .meta(PROJECTS.analytics, 'claude-haiku-4-5', 'default', { title: 'Q4 sales' })
      .prompt(this.l(T.flakyPrompts[0] as L10n))
      .think(3 * SEC, this.th(T.flakyThoughts))
      .tool('Read', { file_path: `${a}/data/sales-q4.csv` }, 3 * SEC)
      .think(2 * SEC)
      .end('error', this.l(T.apiError));
    this.flaky(Math.max(t0 + 40 * SEC, failed.t + this.between(70, 90) * SEC), false);
    // docs: finished a turn ~3 minutes ago that the user has not looked at (holds a document)
    const d = PROJECTS.docs.cwd;
    const doc = new Seq(this, { sessionId: 'demo-writer' }, t0 - 4 * MIN, true)
      .meta(PROJECTS.docs, 'claude-sonnet-4-5', 'acceptEdits', { title: 'Onboarding' })
      .prompt(this.l(T.writerPrompts[0] as L10n))
      .think(3 * SEC, this.th(T.writerThoughts))
      .tool('Read', { file_path: `${d}/${this.l(F.handbookSrc)}` }, 2 * SEC)
      .tool('Write', { file_path: `${d}/${this.l(F.onboarding)}`, content: '…' }, 6 * SEC)
      .think(2 * SEC)
      .text(this.l(T.writerTexts[0] as L10n))
      .end();
    this.writer(Math.max(t0 + 90 * SEC, doc.t + 60 * SEC));
    // analytics: finished a turn ~7.5 minutes ago (historical) -> resting with a sheet right away
    const old = new Seq(this, { sessionId: 'demo-sleepy' }, t0 - 9 * MIN, true)
      .meta(PROJECTS.analytics, 'claude-opus-4-5', 'default', { title: 'Customer segments' })
      .prompt(this.l(T.sleepyPrompts[0] as L10n))
      .think(4 * SEC, this.th(T.sleepyThoughts))
      .tool('Read', { file_path: `${a}/data/orders-2026.csv` }, 3 * SEC)
      .tool('Edit', { file_path: `${a}/scripts/segment.py`, old_string: 'a', new_string: 'b' }, 4 * SEC)
      .tool('Bash', { command: `python scripts/segment.py --out ${this.l(F.segments)}`, description: 'Build the segments' }, 6 * SEC)
      .think(5 * SEC, this.th(T.sleepyThoughts));
    old.wait(60 * SEC).text(this.l(this.pick(T.sleepyTexts))).end();
    this.sleepy(t0 + 4 * MIN);
    this.visitor(t0 + 70 * SEC);
  }

  /** coding loop: Read -> Grep -> Edit -> Bash test */
  private coder(t: number): void {
    const p = PROJECTS.shop.cwd;
    const file = this.pick(['src/components/ProductPage.tsx', 'src/cart/total.ts', 'src/orders/List.tsx', 'src/format/price.ts']);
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
    const p = PROJECTS.shop.cwd;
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
      .emit({ type: 'session.meta', cwd: p, gitBranch: PROJECTS.shop.branch, model: 'claude-haiku-4-5', version: '2.1.347', entrypoint: 'cli' })
      .prompt(this.l(T.subTask))
      .think(this.between(1, 2) * SEC, this.th(T.subThoughts))
      .tool('Glob', { pattern: 'src/**/*.ts' }, this.between(1, 2) * SEC)
      .tool('Read', { file_path: `${p}/src/api/catalog.ts` }, this.between(2, 3) * SEC)
      .think(this.between(1, 2) * SEC)
      .tool('Grep', { pattern: 'fetchCatalog', path: `${p}/src` }, this.between(1, 2) * SEC)
      .tool('Read', { file_path: `${p}/src/pages/ProductPage.tsx` }, this.between(2, 3) * SEC)
      .think(this.between(2, 3) * SEC, this.th(T.subThoughts))
      .text(this.l(this.pick(T.subTexts)))
      .end();
    s.t = sub.t + 1 * SEC;
    s.emit({ type: 'tool.end', toolUseId: agentToolId, isError: false, preview: 'Report received' })
      .think(this.between(1, 2) * SEC, this.th(T.leadThoughts))
      .tool('TodoWrite', { todos: mk(1) }, 1 * SEC)
      .tool('Edit', { file_path: `${p}/src/api/catalog.ts`, old_string: 'a', new_string: 'b' }, this.between(3, 5) * SEC)
      .tool('Write', { file_path: `${p}/src/pickup/form.tsx`, content: '…' }, this.between(3, 5) * SEC)
      .tool('TodoWrite', { todos: mk(3) }, 1 * SEC)
      .think(this.between(1, 2) * SEC)
      .text(this.l(this.pick(T.leadTexts)))
      .end()
      .wait(this.between(40, 70) * SEC)
      .then((next) => this.lead(next));
  }

  /** finance: a reconciliation script that waits for (certain) permission */
  private ops(t: number): void {
    this.opsTurn(new Seq(this, { sessionId: 'demo-ops' }, t), this.between(12, 18) * SEC);
  }

  /** the first finance turn started before the office opened: it is waiting when the office opens */
  private opsWaitingAtOpen(t0: number): void {
    const s = new Seq(this, { sessionId: 'demo-ops' }, t0 - 45 * SEC, true).meta(PROJECTS.finance, 'claude-sonnet-4-5', 'default', {
      title: 'December close'
    });
    this.opsTurn(s, this.between(30, 40) * SEC, t0);
  }

  /** `liveFrom`: events before this time are historical (already happened when the office opened) */
  private opsTurn(s: Seq, waitMs: number, liveFrom?: number): void {
    const f = PROJECTS.finance.cwd;
    const first = liveFrom !== undefined;
    s.wait(1 * SEC)
      .prompt(this.l((first ? T.opsPrompts[0] : this.pick(T.opsPrompts)) as L10n))
      .think(this.between(2, 4) * SEC, this.th(T.opsThoughts))
      .tool('Read', { file_path: `${f}/data/bank-2026-12.csv` }, this.between(1, 2) * SEC)
      .think(this.between(1, 2) * SEC, this.l(T.opsThoughts[1] as L10n));
    const id = this.nextId('toolu');
    const command = `python scripts/reconcile.py --month 2026-12 --out ${this.l(F.reconciliation)}`;
    s.emit({ type: 'tool.start', toolUseId: id, name: 'Bash', input: { command, description: 'Reconcile December' } })
      .wait(1 * SEC)
      .emit({ type: 'waiting', reason: 'permission', certain: true, message: `Bash: ${command}` });
    // the rest happens after the office opened (live)
    const rest = liveFrom !== undefined ? new Seq(this, s.ref, Math.max(liveFrom, s.t) + waitMs) : s.wait(waitMs);
    rest
      .emit({ type: 'waiting.cleared' })
      .wait(this.between(3, 5) * SEC)
      .emit({ type: 'tool.end', toolUseId: id, isError: false, preview: '1284 rows, 3 differences' })
      .think(this.between(1, 2) * SEC, this.l(T.opsThoughts[2] as L10n))
      .text(this.l((first ? T.opsTexts[0] : this.pick(T.opsTexts)) as L10n))
      .end()
      .wait(this.between(35, 60) * SEC)
      .then((next) => this.ops(next));
  }

  /** analytics: alternates between an API error and a chart or a deck */
  private flaky(t: number, fail: boolean): void {
    const a = PROJECTS.analytics.cwd;
    const deck = this.rand() < 0.5;
    const s = new Seq(this, { sessionId: 'demo-flaky' }, t)
      .prompt(this.l((deck ? T.flakyPrompts[1] : T.flakyPrompts[0]) as L10n))
      .think(this.between(2, 3) * SEC, this.th(T.flakyThoughts))
      .tool('Read', { file_path: `${a}/data/sales-q4.csv` }, this.between(2, 3) * SEC)
      .think(this.between(1, 2) * SEC, this.th(T.flakyThoughts));
    if (fail) {
      s.end('error', this.l(T.apiError)).wait(this.between(30, 45) * SEC);
    } else {
      const out = this.l(deck ? F.reviewDeck : F.trendChart);
      const script = deck ? 'scripts/deck.py' : 'scripts/trend.py';
      s.tool('Bash', { command: `python ${script} --quarter Q4 --out ${out}`, description: deck ? 'Build the deck' : 'Draw the chart' }, this.between(3, 5) * SEC)
        .text(this.l((deck ? T.flakyTexts[1] : T.flakyTexts[0]) as L10n))
        .end()
        .wait(this.between(40, 60) * SEC);
    }
    s.then((next) => this.flaky(next, !fail));
  }

  /** docs: guides in Markdown, the handbook exported to Word */
  private writer(t: number): void {
    const d = PROJECTS.docs.cwd;
    const word = this.rand() < 0.5;
    const s = new Seq(this, { sessionId: 'demo-writer' }, t)
      .prompt(this.l((word ? T.writerPrompts[1] : this.pick([T.writerPrompts[0], T.writerPrompts[2]])) as L10n))
      .think(this.between(2, 4) * SEC, this.th(T.writerThoughts))
      .tool('Read', { file_path: `${d}/${this.l(F.handbookSrc)}` }, this.between(1, 2) * SEC)
      .tool('Glob', { pattern: '**/*.md' }, 1 * SEC)
      .think(this.between(2, 3) * SEC, this.th(T.writerThoughts));
    if (word) {
      s.tool('Edit', { file_path: `${d}/${this.l(F.handbookSrc)}`, old_string: 'a', new_string: 'b' }, this.between(3, 5) * SEC)
        .tool('Bash', { command: `pandoc ${this.l(F.handbookSrc)} -o ${this.l(F.handbook)}`, description: 'Export to Word' }, this.between(2, 3) * SEC)
        .text(this.l(T.writerTexts[1] as L10n));
    } else {
      s.tool('Write', { file_path: `${d}/${this.l(F.onboarding)}`, content: '…' }, this.between(4, 6) * SEC).text(this.l(T.writerTexts[0] as L10n));
    }
    s.end()
      .wait(this.between(30, 50) * SEC)
      .then((next) => this.writer(next));
  }

  /** analytics: rests for a long time between short bursts of work */
  private sleepy(t: number): void {
    const a = PROJECTS.analytics.cwd;
    new Seq(this, { sessionId: 'demo-sleepy' }, t)
      .prompt(this.l(T.sleepyPrompts[1] as L10n))
      .think(this.between(3, 5) * SEC, this.th(T.sleepyThoughts))
      .tool('Read', { file_path: `${a}/data/orders-2026.csv` }, this.between(2, 3) * SEC)
      .tool('Edit', { file_path: `${a}/scripts/segment.py`, old_string: 'a', new_string: 'b' }, this.between(3, 4) * SEC)
      .tool('Bash', { command: `python scripts/segment.py --out ${this.l(F.segments)}`, description: 'Build the segments' }, this.between(5, 8) * SEC)
      .text(this.l(this.pick(T.sleepyTexts)))
      .end()
      .wait(this.between(6, 8) * MIN)
      .then((next) => this.sleepy(next));
  }

  /** a researcher who arrives, answers in words (a plain note) and leaves (alternating identities) */
  private visitor(t: number): void {
    const id = `demo-visitor-${this.visitorCycle++ % 2}`;
    const finance = this.visitorCycle % 2 === 1;
    const proj = finance ? PROJECTS.finance : PROJECTS.docs;
    new Seq(this, { sessionId: id }, t)
      .meta(proj, 'claude-opus-4-5', 'plan', { title: 'Research' })
      .wait(1 * SEC)
      .prompt(this.l((finance ? T.visitorPrompts[0] : T.visitorPrompts[1]) as L10n))
      .think(this.between(2, 4) * SEC, this.th(T.visitorThoughts))
      .tool('WebSearch', { query: finance ? 'automated invoice matching' : 'onboarding checklist' }, this.between(2, 3) * SEC)
      .tool('WebFetch', { url: 'https://example.org/articles/1', prompt: 'summarize' }, this.between(2, 4) * SEC)
      .think(this.between(1, 2) * SEC, this.th(T.visitorThoughts))
      .tool('WebFetch', { url: 'https://example.org/articles/2', prompt: 'summarize' }, this.between(2, 3) * SEC)
      .text(this.l((finance ? T.visitorTexts[0] : T.visitorTexts[1]) as L10n))
      .end()
      .wait(this.between(15, 25) * SEC)
      .emit({ type: 'session.end', reason: 'exit' })
      .then(() => this.visitor(t + 4 * MIN));
  }
}

/**
 * English content for the browser mock (`?locale=en`). The scenario is authored in Chinese;
 * this table swaps whole strings so screenshots in English show English agent content too.
 * Strings missing from the table stay as they are (agent content is user data anyway).
 */
import { TEXT_CHESTNUT, TEXT_MI, TEXT_NOON, TEXT_PIXEL } from './scenario';

const EN: Record<string, string> = {
  // names
  小橙: 'Mango',
  豆芽: 'Sprout',
  阿蓝: 'Blue',
  布丁: 'Pudding',
  小米: 'Millet',
  栗子: 'Chestnut',
  阿青: 'Teal',
  团子: 'Dumpling',
  小柚: 'Pomelo',
  芝麻: 'Sesame',
  阿桃: 'Peach',
  小午: 'Noon',
  // (WP10) the four deliveries of the demo office and the analytics / finance work
  '升级报表脚本到 pandas 3': 'Upgrade the report script to pandas 3',
  '把报表脚本升级到 pandas 3，修掉所有报错。': 'Upgrade the report script to pandas 3 and fix every error.',
  '运行失败：pandas 3 去掉了 `DataFrame.append()`，需要先决定怎么改写 `build_report.py`。':
    'The run failed: pandas 3 removed `DataFrame.append()` — we need to decide how to rewrite `build_report.py`.',
  季度销售分析: 'Quarterly sales analysis',
  '把 Q4 的销售数据做成趋势图，再出一份 6 页的汇报幻灯片。': 'Turn the Q4 sales data into trend charts and a 6-slide review deck.',
  '重写员工手册第 3 章': 'Rewrite chapter 3 of the handbook',
  '把员工手册第 3 章“请假与加班”重写一遍，导出成 Word。': 'Rewrite chapter 3 of the handbook ("Leave and overtime") and export it to Word.',
  核对报销流程的口径: 'Check the expense policy wording',
  '看一下流程说明里的报销上限和财务部的通知是不是一致。': 'Check that the expense limit in the process guide matches the finance notice.',
  '核对 12 月银行流水': 'Reconcile the December bank statement',
  '把 12 月的银行流水和账面对一遍，差异单独列出来，物流费按供应商汇总。':
    'Reconcile the December bank statement with the books, list the differences apart and total shipping costs per supplier.',
  // titles / prompts
  重构顶栏与状态计数: 'Refactor the top bar and status counters',
  '把顶栏重构一下：状态计数要有彩色圆点，等你 > 0 时要闪烁提醒；顺便把组件拆小一点。':
    'Refactor the top bar: status counters need coloured dots and should pulse when something needs me; split it into smaller components.',
  '找出所有使用 useOffice 的组件': 'Find every component that uses useOffice',
  '补齐 store 的单元测试': 'Add unit tests for the store',
  '给 src/renderer/src/store 补齐单元测试，覆盖 seq 处理和选中状态，跑一遍覆盖率。':
    'Add unit tests for src/renderer/src/store covering seq handling and selection, then run coverage.',
  '测试写好了（**12 个用例**）。现在需要运行 `npm run test -- --coverage` 来确认覆盖率，请批准。':
    'Tests are written (**12 cases**). I need to run `npm run test -- --coverage` to check coverage — please approve.',
  'Claude 想要运行一条命令：npm run test -- --coverage': 'Claude wants to run a command: npm run test -- --coverage',
  'stale seq 被忽略': 'stale seq is ignored',
  正在跑覆盖率: 'Running coverage',
  同步上游: 'Sync upstream',
  '同步上游 API 变更': 'Sync upstream API changes',
  '对照官网最新的 API 文档，把 reference/ 下面过期的参数说明更新掉。':
    'Compare against the latest official API docs and update the outdated parameters under reference/.',
  '升级到 Vite 8': 'Upgrade to Vite 8',
  '把项目升级到 Vite 8，修掉所有构建报错。': 'Upgrade the project to Vite 8 and fix every build error.',
  '构建失败：`@vitejs/plugin-legacy` 还不兼容 Vite 8，需要先决定是否移除它。':
    'Build failed: `@vitejs/plugin-legacy` is not compatible with Vite 8 yet — we need to decide whether to drop it.',
  '整理 API 文档目录': 'Reorganise the API docs index',
  '把 docs/api 的目录结构整理成按模块分组。': 'Group the docs/api tree by module.',
  '目录已经按模块重新分组，并更新了侧边栏配置。': 'The index is now grouped by module and the sidebar config is updated.',
  '写 v2 发布说明': 'Write the v2 release notes',
  '发布说明初稿放在 `CHANGELOG.md` 顶部了，等你看看。': 'The first draft is at the top of `CHANGELOG.md` — have a look.',
  '修复托盘图标在 Linux 上模糊': 'Fix the blurry tray icon on Linux',
  // todos
  梳理顶栏信息层级: 'Sort out the top bar hierarchy',
  状态计数加上颜色圆点和脉冲: 'Add coloured dots and a pulse to the counters',
  '正在拆分 TopBar 组件': 'Splitting the TopBar component',
  补充键盘快捷键与无障碍标签: 'Add keyboard shortcuts and a11y labels',
  更新截图: 'Update screenshots',
  // timeline
  '先看一下现有的结构，再决定怎么拆分。': 'Let me look at the current structure before deciding how to split it.',
  '叫来了实习生 豆芽：找出所有使用 useOffice 的组件': 'Brought in intern Sprout: find every component that uses useOffice',
  // simulation prompts
  '顺手把 README 里的截图也更新一下': 'Also refresh the screenshots in the README',
  再检查一遍边界情况: 'Double-check the edge cases',
  [`顶栏的计数器已经改好了，接下来把 **TopBar** 拆成三个小组件：

1. \`Brand\`：像素 logo + 标题
2. \`Counters\`：忙碌 / 等你 / 空闲，等你 > 0 时脉冲
3. \`Actions\`：派活、挂件、设置

\`\`\`tsx
<Counters working={3} waiting={1} idle={2} />
\`\`\`

改完后我会跑一遍 \`npm run typecheck\`。`]: `The counters are done. Next I'll split **TopBar** into three small components:

1. \`Brand\`: pixel logo + title
2. \`Counters\`: working / needs you / idle, pulsing when needs-you > 0
3. \`Actions\`: dispatch, widget, settings

\`\`\`tsx
<Counters working={3} waiting={1} idle={2} />
\`\`\`

I'll run \`npm run typecheck\` afterwards.`
};

const PREFIXES: [string, string][] = [
  ['Bash 请求执行：', 'Bash wants to run: '],
  ['Claude 想要运行一条命令：', 'Claude wants to run a command: '],
  ['已拒绝：', 'Denied: ']
];
const EXACT_EXTRA: Record<string, string> = {
  // (WP10) delivery texts
  [TEXT_NOON]: `December is reconciled; the result is in **12月对账表.xlsx**:

- 214 bank lines, all matching the books
- 3 bank-fee differences (¥18.60 in total), listed on the "Differences" sheet
- shipping costs totalled per supplier on the "Shipping" sheet

Please confirm whether those 3 differences belong to this month.`,
  [TEXT_MI]: `Chapter 3 of the handbook ("Leave and overtime") is rewritten and exported to **员工手册.docx**.

Changes:
1. merged two duplicate sections
2. overtime is now compensated by the hour
3. added an approval flow table

The other chapters are unchanged.`,
  [TEXT_CHESTNUT]: `Checked: the expense limit in the process guide matches the finance notice from November — 5,000 per claim. Nothing to change.

One wording differs: the notice says "invoice title", the guide says "billing entity". I suggest using "invoice title" in both.`,
  [TEXT_PIXEL]: `The Q4 sales analysis is ready:

- **季度分析.pptx**: 6 slides, the conclusion is on slide 1
- **销售趋势.png**: weekly trend; a clear peak in the 2nd week of December
- **地区对比.png**: the East region is 41%, 6 points up on Q3

Data from \`sales_2026Q4.csv\`; the raw data is unchanged.`,
  '已批准（本会话总是允许）': 'Approved (always allow for this session)',
  已批准: 'Approved',
  已拒绝: 'Denied'
};

export function enText(s: string): string {
  const hit = EN[s] ?? EXACT_EXTRA[s];
  if (hit !== undefined) return hit;
  for (const [zh, en] of PREFIXES) if (s.startsWith(zh)) return en + s.slice(zh.length);
  return s;
}

/** Deep-copy `value`, translating every string through the table. */
export function toEnglish<T>(value: T): T {
  if (typeof value === 'string') return enText(value) as T;
  if (Array.isArray(value)) return value.map((v: unknown) => toEnglish(v)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = toEnglish(v);
    return out as T;
  }
  return value;
}

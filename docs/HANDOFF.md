# 交接文档：v0.3.0 开发现状与剩余工作

本文给接手 v0.3.0 开发的实现者（人或 AI）。先读完本文，再动手。接手期间请持续更新最后一节“交接日志”，下一位接手的人从那里继续。

## 一、先读

1. 仓库根目录的 `CLAUDE.md`（隐私、提交、版本规则，长期有效，对所有贡献者都适用）。
2. `docs/AGENTS.md`（实现者守则；其中“在 `main` 分支上工作、不要 push”是早期并行开发时的规定，本次交接以本文第三节为准）。
3. `docs/RELEASING.md`（发版、CHANGELOG、提交信息、试用包）。
4. 这一版的设计：`docs/OFFICE.md`（办公室、我、勿扰、协作动作）、`docs/COLLAB.md`（协作记录：唯一的协作时刻来源）、`docs/STATE-TABLE.md`（每个信号 → 每个界面上的状态，带表驱动测试）、`docs/TRUST.md`、`docs/BOARD.md`、`docs/WIDGET.md`、`README.md` 的“新的办公室（V0.3.0）”。

## 二、现在在哪

- 开发分支：`main-ah02bw`（草稿 PR #2）。v0.3.0 还没有正式发布，`package.json` 仍是 0.2.1。
- 最近一个试用包：`0.3.0-preview.17`，构建自 `27b67e2`；之后只改了测试和 CHANGELOG。
- 这一版已经完成的内容见 `CHANGELOG.md` 最上面“开发中（下一个版本）”的开发记录，大类是：
  - 派活整组移除，办公室只读（`tests/unit/readOnly.test.ts` 守着）；
  - 状态核心拆层，协作记录 `src/main/core/model/collab.ts` + `src/shared/collab.ts`（`collabView` / `isPlayable`）；
  - 新办公室平面（布局表 `src/renderer/src/engine/world/layout/`，`mySeat`、`standingRow`、`visitSpots`）；
  - 同事常驻（`engine/sim/presence.ts`、`sim/scripts.ts`），协作动作每个只演一次，回放只画结果；
  - 办公室里的我：在不在电脑前（`src/main/shell/mePresence.ts`）、名字和外观、勿扰（`src/main/shell/dnd.ts`、`me.ts`，设置 schema 3）；
  - 整天挂着用：只在确定需要你时通知、勿扰汇总、【今天】、空办公室一行提示、按会话入口写“在哪里处理”；
  - 墙上屏幕第二行、会议室门牌、“帮手”改名、超过 60 秒的长命令变成“？”（longRun）；
  - 稳定性：按需出帧、内存稳定、出错不白屏、精准模式修复与彻底移除。

## 三、怎么干活（必须遵守）

- 只在 `main-ah02bw` 上开发并推送：`git push origin main-ah02bw`。如果你的工作方式是开 PR，PR 的目标分支是 `main-ah02bw`，不是 `main`。
- 不要正式发版：不改 `package.json` 版本号，不推 `release` 分支，不打标签。
- 不要改写已推送的历史（不 amend、不 rebase、不 force push）。
- 不要为了变绿而跳过、删除或放宽测试。
- 每个改动一个提交。提交标题用英文、以 `[v0.3.0] ` 开头、写“做了什么”；正文用中文写“为什么”，只写技术或产品理由。
- 每个提交都要进 `CHANGELOG.md` 的“开发中（下一个版本）→ 开发记录”：在列表末尾追加
  ```
  - `<短 hash>` <提交标题>
    - 为什么：<一句话>
  ```
  因为要用到 hash，做法是先提交改动，再用一个单独的提交 `[v0.3.0] CHANGELOG: record …`（正文“开发记录要覆盖每个提交。”）补记；这个补记提交本身在下一批里补记。改完跑 `npx vitest run tests/unit/scripts/releaseNotes.test.ts`。
- 公开仓库：不写任何维护者个人信息；测试数据用合成数据。
- 推送前全部通过：
  - `npm run typecheck`
  - `npm test`
  - `npm run build`
  - `node scripts/visual-baseline.mjs`（9 张都要 same；画面有意改变时用 `--update` 更新，并在提交正文里写清楚改了什么）
  - `node scripts/run-e2e.mjs --no-build --trace off`（Linux 上需要显示环境，例如 `xvfb-run -a`）
- 推送后看 PR #2 上的 CI（Linux、macOS、Windows 三套）。macOS 测试机屏幕是 1024×768，窄屏下侧栏是收起的抽屉（e2e 用 `openPanelIfDrawer`）。

## 四、产品上的铁规则

- 先改状态，动画可以跳过；猜测永远不能演成确定的样子。
- 办公室窗口、挂件、托盘、副屏、通知对同一件事说法一致；同一份数据只用一个函数算。
- 回放历史一个动画都不演，只画结果。
- 办公室只读，整天不需要点它。
- 琥珀 / 黄 / 橙色只用于“有人在等你”。
- 扁平公司，没有层级；“我”的位子是普通工位，只有一个小小的“我”名牌。
- 不要累计数字、成绩墙、业绩板、分数、打卡、奖励（`tests/unit/trust/noCounters.test.ts` 守着）。
- 每件家具都要有用处。
- 只看电脑有没有在用，不推断人在做什么，也不读系统的专注模式。

## 五、剩下的工作（按顺序）

### 0. 试用反馈优先

试用包正在被深度试用。收到的体验问题排在下面所有事情之前，先修。

### 1. 收尾

- “员工”统一改成“同事”：侧栏标题“员工 1/1”、搜索框“搜索员工…”、文档。代码标识符和已存储的数据不改。
- README 加一句升级说明：从 0.2.x 升级时，之前保存过的“完成一轮”通知设置保持原样，新装默认关闭。
- 小组件上显示勿扰：一行字，和托盘的说法一致（`dndLine` / `dndText`），不画人物。
- 已知不稳定：`tests/e2e/engine.spec.ts` 的 “narrow window … a double-click follows them” 在 macOS CI 上偶尔第一次失败、重试通过。查原因再修，不要放宽断言。

### 2. 出错时的样子

- 只在一轮对话以出错结束时出现（StopFailure 或 API 错误结束了这一轮）。一个工具失败、被拒绝、被中断都不算出错。
- 同事在自己桌前挠头，不闪烁、没有声音。
- 原因用大白话：额度用完了（知道恢复时间时写“约 HH:MM 恢复”）/ 服务繁忙 / 登录失效 / 网络断了 / 其他问题（附错误类型）。
- 只有“登录失效”发通知，因为需要你本人处理。通知那边已经准备好：错误动态条目带上 `params.errorKind === 'auth'` 就会触发（`src/main/shell/notifications.ts`）。
- 下一轮开始时清除。
- 要进 `docs/STATE-TABLE.md` 并有表驱动测试。

### 3. 显示器上的工作类型

- 按当前活动显示图标：改文件 / 跑命令 / 搜索读代码 / 上网 / 思考（没有工具、模型在写）。不认识的工具显示通用工具图标，绝不归错类。
- 每个图标至少停留 1.5 秒。
- 只在办公室、副屏、详情面板显示，挂件不显示。没绑定的同事屏幕是黑的。
- 只显示类型，永远不显示内容。

### 4. 交接便签

- 会话真正结束时（SessionEnd / ended / expired，不是在等你的暂停），如果主会话的 TodoWrite 还有没完成的项，在那个项目的同事桌上放一张便签。
- 画布和副屏上只写“还剩 N 项”；详情面板按需从对话记录读出具体条目，不另存副本。
- 同一项目下一次会话开始时，同事先捡起便签再坐下（实时才演），便签移除。文案“上次还剩 N 项”，不声称新会话会接着做。
- 每张桌子一张（最新的），7 天后淡出。重启后还在：在 userData 里只存 sessionId + 数量 + 结束时间。
- 帮手的 todo 不算。

### 5. 会议室白板

- 某位同事的会话有帮手在会议室时，白板显示该会话当前的 TodoWrite 列表：
  - 最多 5 行方框；
  - 完成的打勾加删除线，进行中的那行稍亮（不用琥珀色）；
  - 角上写“3/5”；
  - 文字画成模糊的短线，标题在详情面板里看。
- 没有 todo 就空白，绝不编造。两个会议同时进行时显示最近开始的那个。会议结束擦掉（擦除动画只在实时时演）。

### 6. 验收（留给下一位独立的验收者，可以先准备）

- 12 个标准协作场景 × 4 种信号组合，回放时不演任何动画。
- 各界面说法一致的逐条对比测试。
- 长时间稳定性测试（`docs/SOAK.md`）。
- 0.2.1 发布时没有人工复测的 8 项（CHANGELOG v0.2.1“注意事项”）逐项补测，写“通过”或“待复核”；其中派活相关的项已随派活移除，标“不再适用”。

## 六、试用包

只打试用包，不发版。

```
gh api -X POST repos/jianhuamr/agent-office/actions/workflows/release.yml/dispatches \
  -f ref=main-ah02bw -f 'inputs[preview]=true' -f 'inputs[preview_base]=0.3.0'
```

macOS 任务的日志里要能看到下面几行，再把运行页面的链接给试用者（安装包在页面底部 Artifacts 的 `Agent-Office-mac-0.3.0-preview.<n>`）：

- `Format=app bundle with Mach-O universal`
- `[verify-mac-app] signature OK`
- `[smoke] UI mounted`
- `[smoke] PASSED`
- `is VALID`

## 七、交接日志

每次推送后在这里追加一条：日期、做了什么（提交 hash）、自己定下的决定（一句话一个，写理由）、没做完的和已知问题。没核实过的事写“未核实”，不要写成已通过。

- 2026-12-20：交接开始。试用包 `0.3.0-preview.17`（`27b67e2`）；之后只改了测试、CHANGELOG 和本文。第五节 0–5 都还没开始。

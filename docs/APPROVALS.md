# PR 审批策略

本文是长期规则，适用于每一位贡献者（人或 AI）。它回答三个问题：哪些改动必须由维护者批准才能合并；哪些改动在自动检查全部通过后就可以合并；哪些文件大家都在改、需要排队。

写给不读代码的人：判断一个 PR 能不能合并，只需要看 PR 页面上的检查结果、标签和 PR 描述里的“风险卡”。

## 一、为什么要有这套规则

- 安装包没有开发者签名，应用内的自动更新会在退出时自动下载并安装新版本。所以任何进了 `release` 分支的东西，都会直接装到用户的电脑上。
- 以前几乎所有提交都直接进 `main`，没有评审；发版流程也不等 CI，曾经在同一个提交的 CI 失败时照样发了版。
- 出过问题的地方集中在少数几类文件：发布与自动更新、用户数据、启动流程、和 Claude Code 配置打交道的代码。这些地方出错的代价最大，就由人把关；其余的交给自动检查。

## 二、基本做法

- 改动只通过 PR 进入 `main`。任何人（包括 AI）都不直接往 `main` 或 `release` 提交、推送。
- **一个 PR 只做一件事**，并写明它解决的是哪个问题（链接到 issue 或问题描述）。超出这件事的改动拆成另一个 PR。
- 草稿 PR 不能合并。
- 每个 PR 都要通过两类检查：
  - CI（类型检查、单元测试、构建、E2E）；
  - “审批策略”检查（`PR policy / 审批策略`），由 `scripts/pr-policy.mjs` 按 `.github/approval-policy.json` 判定。
- 审批策略检查用的脚本（`scripts/pr-policy.mjs`）和路径清单（`.github/approval-policy.json`）取自目标分支（`main`），不取自 PR 本身；检查只通过 GitHub 接口读取 PR 的信息，从不运行 PR 里的代码。
- 但触发检查的工作流文件（`.github/workflows/pr-policy.yml`）本身取自 PR，所以一个 PR 如果改了它，就可能改变自己这次检查的运行方式。因此，**改动审批检查本身的 PR**（改了这个工作流文件、`scripts/pr-policy.mjs` 或 `.github/approval-policy.json`）**一律要维护者批准**：它们本来就是 A 类，检查会在结果里明确写出“本 PR 修改了审批检查本身”，维护者读过风险卡后才加 `人工已批`。
- GitHub 另有一种触发方式（`pull_request_target`）能让工作流文件也取自 `main`，但 GitHub 在公开仓库上默认禁止它，要仓库所有者在仓库的 Actions 设置里放开；为了不依赖任何仓库设置，这里不用它。
- PR 不改 `CHANGELOG.md`，由合并的人在合并时按顺序把“开发记录”追加进去，避免多个 PR 互相冲突。

## 三、三类改动

### A 类：必须人工审批

改到下面任何一个路径，PR 就是 A 类。完整清单以 `.github/approval-policy.json` 为准。

| 类别 | 路径 | 为什么 |
| --- | --- | --- |
| 发布与自动更新 | `.github/workflows/**`、`.github/approval-policy.json`、`electron-builder.yml`、`scripts/release-notes.mjs`、`scripts/pr-policy.mjs`、`src/main/shell/updater.ts`、`package.json`（任何改动，包括版本号和依赖）、`package-lock.json` | 决定什么会被打包、发布，并自动装到用户电脑上 |
| 凭据与 Claude 配置目录 | `src/main/linkage/hooks/**`、`src/main/core/configDirs.ts`、`src/main/linkage/claudeEnv.ts`、`src/main/linkage/index.ts`、`src/main/diagnostics/logRedact.ts` | 会写用户的 Claude Code 配置，或决定哪些内容会出现在日志里 |
| 工具权限 | `src/main/linkage/sdkRunner.ts`、`src/main/sdk.ts` | 决定办公室派出的会话能用哪些工具 |
| 安全边界 | `src/main/ipc.ts`、`src/preload/**`、`src/shared/ipc.ts`、`src/main/shell/windows.ts`、`src/main/index.ts`、`src/renderer/*.html`（内容安全策略） | 决定界面能调用主进程的哪些能力 |
| 起进程 / 打开路径 | `src/main/shell/terminal.ts`、`src/main/shell/index.ts`、`src/main/core/delivery/open.ts` | 会启动程序、打开文件或网址 |
| 用户数据与迁移 | `src/main/core/settingsStore.ts`、`src/main/core/settingsMigrations.ts`、`src/main/core/acks.ts`、`src/main/core/staff/**`、`src/main/linkage/officeSessions.ts`、`src/main/shell/windowState.ts` | 读写用户本机的数据文件，出错可能丢数据 |
| 启动流程 | `src/main/index.ts`、`src/main/core/index.ts` | 出错时应用打不开 |
| 规则本身 | `CLAUDE.md`、`docs/AGENTS.md`、`docs/RELEASING.md`、`docs/TRUST.md`、`docs/APPROVALS.md` | 改规则要人同意 |

A 类 PR 的要求：

1. 一个 PR 只有一个目的。
2. PR 描述里有一张“风险卡”（模板见下文），用大白话写，不需要读代码就能看懂。
3. 改用户数据或启动流程的，必须带上失败路径的测试。例如：数据文件存在但读不出来时，绝不覆盖它；某个启动步骤失败时，应用仍然能打开。
4. 维护者读完风险卡，觉得可以，就给 PR 加上标签 **`人工已批`**。这就是“人工审批”。

### B 类：检查全绿即可合并

不在 A 类清单里的改动都是 B 类，例如：界面（`src/renderer/src/ui/**`）、渲染引擎、桌面挂件、演示数据（mock）、界面文案（i18n）、只新增或加强的测试、`README.md` 以及 `docs/DESIGN.md`、`docs/OFFICE.md`、`docs/WIDGET.md`。

B 类 PR 在 CI 和审批策略检查都通过后就可以合并，不需要标签。另外几条（靠流程执行，CI 不检查）：

- **A 类清单之外的主进程逻辑**（例如 `src/main/core/model/registry.ts`，它在 v0.2.0 里带出过回归）：合并前还要有一次独立的代码评审，并且评审没有“重要”级别的问题。
- **用户能看到的行为变化**：给 PR 加标签 **`产品改动`**，并把它写进下一个试用包的“请重点体验”清单。
- 只用来给人看效果的样稿（mock-up）不进 `main`。

### C 类：共享路径，需要排队

C 类和 A / B 是两回事：一个文件可以既是 B 类又是 C 类。这些文件很多 PR 都会碰，同时改就容易冲突。规则如下：

| 共享路径 | 规则 |
| --- | --- |
| `CHANGELOG.md` | PR 不改它；合并的人按顺序追加“开发记录” |
| `src/renderer/src/i18n/*.ts`（界面文案） | 只在末尾追加新的键，不重新排序；修改或删除已有的键要排队，一次一个 |
| 契约：`src/shared/*`、`src/main/contracts.ts`、`src/renderer/src/engine/api.ts`、`src/shared/ipc.ts`、`src/preload/**` | 改契约单独开一个小 PR，先合并；只允许新增可选字段；不兼容的改动按 A 类处理 |
| `package.json`、`package-lock.json` | 同一时间只有一个改依赖的 PR |
| 热点文件：`src/main/core/model/registry.ts`、`src/renderer/src/engine/engine.ts`、`src/renderer/src/ui/components/AgentDetail.tsx`、`src/renderer/src/ui/app.css`、`src/main/shell/index.ts`、`src/main/core/index.ts`、`tests/unit/core/helpers.ts`、`tests/e2e/helpers.ts`、`src/renderer/src/mock/officeApiMock.ts` | 每个文件同一时间只有一个进行中的 PR 在改 |

审批策略检查发现某个 C 类文件也在别的进行中的 PR 里被改动时，只给出**提醒**（黄色警告），不会让检查失败。看到提醒就先合并其中一个，另一个更新后再合并。

## 四、`人工已批` 标签怎么用

- 只有维护者本人可以加这个标签。**Claude 和其他 AI 永远不加这个标签。**
- 加标签之前先读风险卡；看不懂、或者觉得风险说得不清楚，就在 PR 里留言要求补充，不加标签。
- 加标签以后，审批策略检查会自动重新运行，变绿就可以合并（CI 也必须是绿的）。
- **之后又有新提交时**：如果新提交只改了批准前就已经改过的 A 类文件，标签继续有效；如果新提交碰到了批准时没有改过的 A 类文件，检查会失败并列出这些文件，需要维护者读过补充的风险卡后**去掉标签再重新加上**。
- 检查按提交时间与最后一次加标签的时间比较。改写过历史（rebase、force push）的 PR，所有提交都会算作“批准之后”，需要重新批准。

## 五、风险卡模板

A 类 PR 的描述里必须有这一段（由写代码的人或 AI 填写，用大白话）：

```markdown
### 风险卡

- **改了什么行为**：用户能看到 / 感觉到的变化是什么；看不到的话，系统里哪件事的做法变了。
- **最坏情况**：如果这个改动有错，最坏会发生什么（例如：设置丢失、应用打不开、自动更新装上坏版本）。会影响多少用户、能不能自己恢复。
- **怎么回滚**：出问题时怎么撤回（例如：撤销这个 PR 后发一个新的补丁版本）。有没有回滚也救不回来的东西（例如已经被改写的数据文件）。
- **哪些测试覆盖**：哪些自动测试会在它出错时失败，特别是失败路径（文件读不出、磁盘写不进、网络断开）。
- **需要在试用包上核实什么**：维护者在试用包上要亲手试的一两件事，每件写清楚怎么操作、看到什么算正常。
```

## 六、任何时候都不允许

- 为了让检查变绿而跳过、关闭或删除测试。审批策略检查会拒绝在 `tests/` 里新增 `it.skip(`、`test.only(`、`describe.skip`、`test.fixme`、`xit(` 这类写法（按平台条件跳过的 `describe.skipIf(...)`、`ctx.skip()` 不算）。
- 合并草稿 PR。
- 直接往 `main` 或 `release` 提交、推送。

## 七、紧急修复（破窗）

已经发布的版本出现**数据丢失**或**启动崩溃**时：

- 可以不等试用包、不排 C 类的队；
- 但仍然必须 CI 全绿，并且有 `人工已批`；
- 补充的测试和 CHANGELOG 随后补上。

## 八、发版

- 只从 CI 全绿的提交发版。发版流程（`.github/workflows/release.yml`）会先在同一个提交上把 CI 完整跑一遍，CI 不通过就不打包、不发布，试用包也一样。
- 推送到 `release` 分支永远按 A 类对待：发版提交（改 `package.json` 的版本号）本身就是 A 类 PR，合并后才推到 `release`。详见 `docs/RELEASING.md`。

## 九、每次发版后复盘

每发一个版本，统计一次：

- 回滚（revert）的次数；
- 回归修复（修的是之前版本引入的问题）的次数；
- 维护者在试用包上发现的问题数；
- CI 失败率。

某个 B 类路径带出了已发布的回归，就把它移到 A 类（改 `.github/approval-policy.json`，这本身是 A 类改动），直到补上一个能抓住这类问题的测试，再移回 B 类。

## 十、在 GitHub 上需要的设置

以下设置要在 GitHub 仓库设置里手动打开（规则文件不能替代）：

- `main` 的分支保护：
  - 必须通过 PR 合并；
  - 必须通过的检查：CI 的两个任务 `Typecheck, unit + E2E tests`、`Windows — typecheck, unit tests, build`，以及 `审批策略`；
  - 不允许任何人绕过（包括管理员）；不允许强制推送和删除；
  - **不要**打开“Require approvals”（要求评审批准）：PR 作者不能批准自己的 PR，这里的批准就是 `人工已批` 标签。
- `release` 的分支保护：
  - **不要求**通过 PR（按 `docs/RELEASING.md`，发版时直接把 `main` 推到 `release`）；
  - 必须通过的检查：CI 的两个任务 `Typecheck, unit + E2E tests`、`Windows — typecheck, unit tests, build`；
  - 不允许任何人绕过；不允许强制推送和删除。
- 仓库里建好两个标签：`人工已批`、`产品改动`。

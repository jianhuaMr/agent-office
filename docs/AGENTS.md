# 实现者守则（给每个子代理）

1. **先读** `docs/DESIGN.md`，再读契约：`src/shared/*.ts`、`src/main/contracts.ts`、`src/renderer/src/engine/api.ts`。契约由架构师维护：不要改动已有字段/签名；确需新增可选字段时，可以加，但必须在交付报告里列出。
2. **只改自己工作包拥有的目录**（见各自任务说明）。需要别的模块配合时，在报告里写清楚，不要越界修改别人的文件。
3. **依赖**：WP0 已一次性装好依赖。不要随意 `npm install` 新包（并行工作会造成 lockfile 冲突）。确有必要时只能用 `npm install --no-audit --no-fund <pkg>` 且在报告中说明。
4. **质量门槛**（每次交付前必须全部通过）：
   - `npm run typecheck`
   - `npm test`（vitest）
   - 涉及界面/引擎的必须提供截图（Playwright，放到 `artifacts/screenshots/<wp>/`），并自己先看一遍截图确认效果。
5. TypeScript `strict`，不要用 `any` 糊弄核心逻辑（边界解析处用 `unknown` + 收窄）。纯逻辑与 Electron 解耦，方便单测。
6. 所有面向用户的文案走 i18n（`zh-CN` 默认，`en` 备选）。
7. 不得在日志中打印 API key/令牌；对文件系统的写操作必须限定在：应用 userData 目录、用户明确确认过的 `~/.claude/settings.json`（仅 hooks 安装器）、测试临时目录。
8. **Git**：在交给你的分支上工作，完成一个有意义的阶段就 `git add -A && git commit`（commit message 用英文，前缀 `[WPx]`）。永远不直接向 `main` 或 `release` 提交或推送：改动只通过 PR 进入 `main`，按 `docs/APPROVALS.md` 审批（不得自己加 `人工已批` 标签）。不要改写历史，不要 `git reset --hard`/`git checkout .` 别人的改动。提交前 `git status` 确认只包含你负责的文件（共享文件如 package.json 的改动需在报告说明）。
9. 交付报告（最终回复）格式：
   - 完成了什么（按功能点列）
   - 文件清单（新增/修改）
   - 如何验证（命令 + 结果摘要）
   - 截图路径（如有）
   - 已知问题 / 未完成项 / 需要其他工作包配合的事项
   - 对契约的任何新增

## 隐私（公开仓库，长期有效）

本仓库是公开的，所有提交都会永久留在历史里。

1. 不得把维护者的个人信息写进文件、提交信息、CHANGELOG、Release 说明或测试数据：姓名、账号、邮箱、设备、机器名、操作系统/使用习惯，以及他们在做的其他事情、私下对话的内容。
2. 写“为什么”时只写技术/产品上的理由。
3. 测试 fixture 必须是合成数据，或完全中和（会话 id、时间戳、消息/请求 id、客户端平台、入口、归属类字段替换或删除；正文为占位文本）。
4. 交付前用 `git diff --cached` 自查一遍。

## 发版、CHANGELOG 与提交信息

完整规则见 `docs/RELEASING.md`，要点：

1. 版本号以 `package.json` 的 `version` 为准；发版 = 改版本号 + 在 `CHANGELOG.md` 写对应小节 + 推送到 `release` 分支。
2. 一个版本号永远只对应一个构建：tag 已存在时发版流程直接失败，绝不覆盖或重新上传。
3. 每个改动（再小也算）都是一个提交，并列在 CHANGELOG 对应版本的“开发记录”里；提交标题写“做了什么”，正文写“为什么”。

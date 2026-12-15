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
8. **Git**：在 `main` 分支上工作，完成一个有意义的阶段就 `git add -A && git commit`（commit message 用英文，前缀 `[WPx]`）。不要 push，不要改写历史，不要 `git reset --hard`/`git checkout .` 别人的改动。提交前 `git status` 确认只包含你负责的文件（共享文件如 package.json 的改动需在报告说明）。
9. 交付报告（最终回复）格式：
   - 完成了什么（按功能点列）
   - 文件清单（新增/修改）
   - 如何验证（命令 + 结果摘要）
   - 截图路径（如有）
   - 已知问题 / 未完成项 / 需要其他工作包配合的事项
   - 对契约的任何新增

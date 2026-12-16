# WP8 共同规则（三个并行工作包都要遵守）

- **先读**：`docs/WIDGET.md`（本轮的唯一设计依据）、`docs/AGENTS.md`、`docs/DESIGN.md`（背景）、`CLAUDE.md`（隐私）、`docs/RELEASING.md`（提交信息）。
- **契约**（架构师已经写好）：`src/shared/attention.ts`、`src/shared/types.ts`（`LiveText`、`Delivery`、`DELIVERY_KEEP_HOURS`、`WidgetSettings`/`WidgetForm`/`WidgetPlacement`）、`src/shared/settings.ts`、`src/shared/ipc.ts`（标注了 `(WP8)` 的项）、`src/renderer/src/engine/api.ts`（`RenderFigure`、`FigurePose`、`focusMode`）。不要改动已有字段或签名。确实需要时，可以新增**可选**字段，但必须在报告里列出来。
- **分支**：直接在当前分支 `claude/nifty-davinci-vcgz2t` 上提交（`docs/AGENTS.md` 写的是 main，以这里为准）。**不要 push**，不要改写历史，不要 `git stash` / `git reset` / `git checkout -- <别人的文件>`，也不要 rebase。
- **并行**：另外两个工作包正在同一个工作区里改代码。只用明确路径的 `git add <paths>` 提交你自己拥有的路径，不要用 `git add -A` 或 `git add .`。`git commit` 遇到 `index.lock` 时，等几秒再重试。如果 typecheck 或测试只是因为别人改到一半的文件而失败，不要去碰那些文件；确保你自己的部分是干净的，并在报告里写明。
- **提交信息**：英文，前缀 `[WP8a]` / `[WP8b]` / `[WP8c]`。标题写做了什么，正文写为什么（技术或产品理由）。最后两行：
  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01DaUuZHbwRCXpa3yMKGggZt
  ```
- **隐私**：公开仓库。测试数据必须是合成的；不得写入任何个人信息。
- **安全**：绝不运行真实的 `claude` CLI，绝不读写真实的 `~/.claude`。应用一律用 E2E 模式（`AGENT_OFFICE_E2E=1`）加临时目录运行。不加依赖。
- **质量门槛**：`npm run typecheck`、`npm test` 全绿。涉及界面的必须有截图（`artifacts/screenshots/wp8/`），并且自己逐张看过，至少迭代两轮。
- **文案**：一律走 i18n（zh-CN 默认，en 备选）。
- **交付报告**：完成了什么、文件清单、验证命令和结果、截图路径、已知问题、对契约的新增、需要别的包配合的事项。

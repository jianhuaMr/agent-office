# v0.2.0 并行工作包的共同规则（WP10–WP12）

## 先读
- **`docs/OFFICE.md`**：本轮唯一的设计依据。
- **`docs/TRUST.md`**：状态显示的规则，任何画面都不能违反。
- `docs/WIDGET.md`：挂件。
- `docs/AGENTS.md`、`docs/DESIGN.md`：背景。
- `CLAUDE.md`：隐私。
- `docs/RELEASING.md`：提交信息。

## 铁律
**不为了画面热闹制造虚假的工作状态。**
- 工作中的同事永远在工位上做真实的事。
- 生活动作只发生在空闲的人身上。
- 会议只在真实协作时召开。
- 桌上的文件只放磁盘上核验过的文件。
- 拿不准时，宁可少画、宁可写“暂时无法确认”。

## 契约（架构师已写好，不要改动已有字段或签名）
- `src/shared/staff.ts`
- `src/shared/delivery.ts`
- `src/shared/demoStaff.ts`
- `src/shared/types.ts`、`src/shared/ipc.ts` 中标注 `(WP10)` / `(WP12)` 的项
- `src/renderer/src/engine/api.ts` 中标注 `(WP10)` / `(WP11)` / `(WP12)` 的项

确实需要时可以新增**可选**字段，但必须在报告里列出来。如果需要改别的线拥有的契约或文件，用 SendMessage 发给 `main`（架构师）说明理由，不要自己改。

## 分工（只改自己拥有的路径）

| 线 | 拥有 |
|---|---|
| 数据线 | `src/main/**`（`shell/windows.ts`、`shell/widgetMenu.ts` 除外）、`src/preload/**`、`tests/unit/core/**`、`tests/unit/main/**` 以及新建的主进程测试 |
| 空间线 | `engine/world/**`、`engine/render/`（`furniture.ts` `scene.ts` `screens.ts` `overlay.ts` `paint.ts` `frame.ts` `figure.ts`，以及新建的 `deskItems.ts` `lighting.ts`）、`engine/core/palette.ts` `daynight.ts` `fit.ts`、`engine/engine.ts`、`engine/sim/seating.ts`、`engine/render/characters.ts`（只做描边和脚下阴影）、`src/renderer/src/playground.ts`、`tests/unit/engine/**` |
| 界面线 | `src/renderer/src/ui/**`、`store/**`、`i18n/**`、`mock/**`、`src/shared/demoStaff.ts`（在架构师的版本上丰富）、`tests/e2e/**` |
| 人物线（后启动） | `engine/sim/`（`director.ts` `sim.ts` `widgetSeats.ts` `hud.ts`）、`engine/render/art/**`、`engine/core/appearance.ts`；会议的白板文字与空间线协调 |

`engine/api.ts`、`engine/index.ts`、`src/shared/**` 归架构师所有。

## 分支和提交
- 直接提交到当前分支 `claude/nifty-davinci-vcgz2t`。**不要 push**，由架构师验收后统一推送。
- 不要改写历史，不要 `git stash` / `git reset` / `git checkout -- <别人的文件>`，也不要 rebase。
- **并行**：别的线同时在同一个工作区里改代码。只用 `git add <明确路径>` 提交自己拥有的路径，不要用 `git add -A` 或 `git add .`。
- `git commit` 遇到 `index.lock` 时，等几秒再重试。
- 如果 typecheck 或测试只是因为别人改到一半的文件而失败，不要去碰那些文件；保证自己的部分是干净的，并在报告里写明。
- **提交信息**：英文。前缀用功能编号：`[WP10]` 交付物、`[WP11]` 空间、`[WP11b]` 会议、`[WP12]` 同事身份。标题写做了什么，正文写为什么（技术或产品理由）。最后两行：
  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01DaUuZHbwRCXpa3yMKGggZt
  ```
- 每个提交保持小而完整，自己的部分 typecheck 全绿。

## 隐私与安全
- 公开仓库。测试数据必须是合成的，路径用 `/work/demo-finance` 这类虚构路径；不得写入任何个人信息。
- 绝不运行真实的 `claude` CLI，绝不读写真实的 `~/.claude` 和真实的用户数据目录。应用一律用 E2E 模式（`AGENT_OFFICE_E2E=1`）加临时目录运行。
- 不加依赖。

## 质量门槛
- `npm run typecheck`、`npm test` 全绿；改到的 E2E 全绿。
- 涉及画面的必须截图，放在 `artifacts/screenshots/v020/<线名>/`（data / space / ui / people）。
  - 每张都自己看过，至少迭代两轮。
  - 1× 和 2× 都要看；做 25% 缩小检查。
- 性能：办公室 30 fps 的预算不变。静态层要缓存；每帧不得新建大对象；文件系统操作一律异步，不得阻塞事件处理。
- 文案一律走 i18n（zh-CN 默认，en 备选）。中文文案用短句，不堆砌形容词。

## 交付报告
1. 完成了什么，以及与设计文档的偏差和理由；
2. 文件清单和提交列表；
3. 验证命令和结果（测试数量）；
4. 截图路径，每张截图说明自己看到了什么；
5. 已知问题；
6. 对契约的新增；
7. 需要别的线配合的事项。

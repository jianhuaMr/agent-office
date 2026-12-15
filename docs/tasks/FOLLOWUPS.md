# 验收遗留项（架构师记录，WP5/修复回合处理）

## 来自 WP1 / WP3 验收
1. `tests/e2e/app.spec.ts:64` 仍断言 `'dispatch is not implemented yet'`；E2E 模式下派活已走假 SDK → 改为：用不存在的 cwd 派活，断言错误以 `CWD_INVALID:` 开头。
2. E2E 隔离：`AGENT_OFFICE_E2E=1` 时 core 不应再监听真实 `~/.claude`（除非 `AGENT_OFFICE_E2E_REAL_HOME=1`），否则测试会读到本机真实会话、截图里混入真实会话。
3. 主进程加 `--disable-component-update`（Chromium 组件更新会访问被代理拦截的域名），确认启动时不再有外部网络请求。
4. 通知：`waiting` 且 `params.certain === 0`（启发式推断）时不要弹系统通知（只在 UI 里显示“?”）。
5. 界面：`HooksStatus.error` 以 `PORT_MISMATCH:` 开头时，设置页提示“端口已变化”，提供“重新安装”按钮。
6. 状态机：`waiting` 且 `certain: true` 的员工，不要在 `activeWindowMinutes` 后直接下线（用户可能离开电脑一阵子）；改为至少 120 分钟或 `activeWindowMinutes*4` 取大者。
7. `package.json` 的 `homepage` 是占位 URL；README 需全面重写（WP5）。
8. 已知限制（写进 README 的 FAQ）：`AskUserQuestion` 只能放行、不能在办公室里作答；托盘只列主会话；开机启动仅打包后的 mac/win 生效。

## 测试事故记录（已处理）
- WP3 早期一次本地 E2E 草稿中 `resumeInTerminal` 真的在 Xvfb 里拉起了终端并执行了 `claude --resume <假 id>`（临时 CLAUDE_CONFIG_DIR），CLI 用容器凭据启动并在临时目录写了账号信息文件，未创建会话、未发送任何 prompt；临时目录已删除，进程已不在。已加 E2E 防护：E2E 模式下绝不启动外部程序/原生对话框（`ec0f632`）。

## 来自 WP4 验收
9. `scripts/shot-playground.mjs`：页面 CSP 禁止 eval，导致 `--wait-for` 字符串等待失效 → 截图脚本创建 context 时加 `bypassCSP: true`（仅测试脚本，不影响产品 CSP）。
10. 契约新增 `OfficeEngine.getScale()`（已加到 api.ts，WP2 实现）→ UI 的放大/缩小改为基于当前缩放步进（去掉启发式估算）。
11. 建议契约新增 `AgentSnapshot.lastError?: string`（WP1 在 turn.end{error}/API 错误时填写，下一次活动清空）→ UI 错误卡直接显示。
12. 删除不再引用的 `src/renderer/src/widget.css`（WP0 遗留）。
13. 窄屏抽屉打开时遮住 toasts；960×600 下审批按钮需要滚动 → 审批卡置顶/按钮常驻可见。

# 验收遗留项（架构师记录，WP5/修复回合处理）

## 来自 WP1 / WP3 验收
1. `tests/e2e/app.spec.ts:64` 仍断言 `'dispatch is not implemented yet'`；E2E 模式下派活已走假 SDK → 改为：用不存在的 cwd 派活，断言错误以 `CWD_INVALID:` 开头。
2. E2E 隔离：`AGENT_OFFICE_E2E=1` 时 core 不应再监听真实 `~/.claude`（除非 `AGENT_OFFICE_E2E_REAL_HOME=1`），否则测试会读到本机真实会话、截图里混入真实会话。
3. 主进程加 `--disable-component-update`（Chromium 组件更新会访问被代理拦截的域名），确认启动时不再有外部网络请求。
4. 通知：`waiting` 且 `params.certain === 0`（启发式推断）时不要弹系统通知（只在 UI 里显示“?”）。
5. 界面：`HooksStatus.error` 以 `PORT_MISMATCH:` 开头时，设置页提示“端口已变化”，提供“重新安装”按钮。
6. 状态机：`waiting` 且 `certain: true` 的同事，不要在 `activeWindowMinutes` 后直接下线（用户可能离开电脑一阵子）；改为至少 120 分钟或 `activeWindowMinutes*4` 取大者。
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

## 来自架构师对“精确模式”钩子的安全/体验审查（WP5b 处理）
背景（已核实：Claude Code 公开 CHANGELOG + 2.1.347 SDK 类型 `sdk.d.ts` 的 settings hooks 定义）：
- HTTP 钩子自 **2.1.63** 起支持；失败（连不上/超时/非 2xx）默认 `onFailure:'continue'`：动作照常执行，但**失败会被报告**——钩子错误会显示在 Claude Code 对话记录里（`PreToolUse:Bash hook error: …`）。即：**办公室没开时，用户每次工具调用都可能看到一行钩子报错**，体验很差。
- HTTP 钩子是同步的：响应体会被 Claude Code 当作钩子输出解析（可含 `permissionDecision:"allow"`、`additionalContext` 等）。多用户机器上，若办公室未运行，其他本机用户可以抢占该端口并回写决策/注入上下文。
- command 钩子支持 `async: true`（≥2.1.23；≥2.1.75 起异步完成消息默认不显示）；新版本会报告**失败的**后台钩子，所以命令必须永远以 0 退出。

14. **钩子传输方式 `hooks.transport: 'auto' | 'http' | 'command'`（默认 `auto`）**（契约字段由架构师在 WP5b 开始前加好）：
    - `auto`：macOS/Linux 且 PATH 中能找到 `curl` → `command`；否则（含 Windows）→ `http`。
    - `command` 条目（每个事件一个 group，matcher 规则不变）：
      `{"type":"command","command":"curl -s -m 2 -X POST -H 'Content-Type: application/json' --data-binary @- 'http://127.0.0.1:<port>/hooks/<token>' >/dev/null 2>&1 || true","async":true,"timeout":5}`
      ——异步不阻塞、输出丢弃（无法注入决策/上下文）、永远 exit 0（办公室没开时完全静默）。纯 POSIX sh 语法，不用 bashism。
    - 构造命令前校验：token 必须匹配 `^[A-Za-z0-9_-]{16,64}$`（与 settings 校验一致）、port 为 1024–65535 整数，否则拒绝安装（防 shell 注入）。
    - 识别“我们的条目”：http 条目按 URL 路径 `/hooks/<当前 token>`（任意端口）；command 条目按上面这个确切形状 + 当前 token（任意端口）。切换传输方式 = 先移除我们的旧条目再写新条目（同一次原子写入、同样走预览/确认）。
    - `HooksStatus` 增加 `transport?: 'http' | 'command'`（已安装条目的实际方式）；设置页显示当前方式并允许切换（切换时若已安装 → 弹预览重新安装）。
    - 测试：applyInstall/applyUninstall 的 command 形态、幂等、http→command 迁移、不碰用户自己的条目；**POSIX 实测**：用 `/bin/sh -c '<命令>'` 把一段 hook JSON 从 stdin 喂进去 → 测试 HookServer 收到事件；服务器关闭时 → 退出码 0、stdout/stderr 均为空。
15. **版本门槛**：`cliVersion` 可解析（取第一个 `\d+\.\d+\.\d+`）且 < **2.1.75** → 拒绝安装，错误码 `CLI_TOO_OLD:2.1.75`，界面提示“精确模式需要 Claude Code ≥ 2.1.75，请先运行 `claude update`”；版本未知（没找到 CLI）→ 允许，但预览弹窗里给出警告。
16. HookServer：**已通过 token 校验**的请求即使超大（>1 MB）也回 `200 {}`（丢弃事件、记一次日志），不要回 413——否则 Claude Code 会在对话里报钩子错误。硬上限照旧：>8 MB 直接断开。
17. README「精确模式」小节写清楚：两种传输方式的差异；办公室没开时会怎样（command：静默；http：Claude Code 里会出现钩子报错，可在设置里一键卸载）；多用户/共享机器上不建议开启精确模式（端口可被本机其他用户占用）；手动卸载方法（删除 `settings.json` 里含 `/hooks/` 的我们的条目，或用自动备份 `settings.json.agent-office.bak.*` 还原）。

## 来自架构师的安全复查（小加固，WP5b 处理）
18. `shell:openPath`：只直接打开**目录**；若是文件则改用 `shell.showItemInFolder(p)`（避免渲染进程一旦被攻破就能“打开”可执行文件）。补单测。
19. Windows Terminal 启动参数：`wt.exe` 会把 `;` 当作子命令分隔符 → `-d` 目录和命令参数里的 `;` 需转义为 `\;`。补单测（`terminalLaunchCandidates('win32', 'C:\\a;b', id)`）。
20. 主进程给默认 session 加 `setPermissionRequestHandler((_wc, _perm, cb) => cb(false))` 与 `setPermissionCheckHandler(() => false)`（渲染进程只加载本地页面，不需要任何权限；Notification 由主进程发）。确认 UI 里的系统通知/剪贴板功能不受影响（剪贴板走 IPC）。

## 来自 WP2 验收（WP5b 处理，低优先级打磨）
21. 小部件夜景：岛屿地毯上仍能看到菱形/同心色带（多个灯光池叠加的凹陷）→ 小部件夜间改为“整体环境色 + 每张桌子一个很小的暖色台灯光晕”，不要大范围光池；截图复查 `widget-night`。
22. `OfficeCanvas`：显示器缩放变化（窗口拖到另一块 DPR 不同的屏幕）时也要调用 `engine.resize()`（`matchMedia('(resolution: Xdppx)')` 监听，变化后重新注册），ResizeObserver 不会因此触发。

## 来自 WP5a 验收（真实应用 + 真实引擎的截图，WP5b 处理）
23. **办公室自动缩放太小**：1440×900 窗口（DPR 1）里办公室只按 1× 画（704×416），四周大片空白；Retina（DPR 2）同尺寸窗口里也只用 2 个设备像素（=1×），而 3 个设备像素（=1.5×）正好放得下。新的适配策略（契约注释已更新，`api.ts`）：
    - `fit = min(可用CSS宽/W, 可用CSS高/H)`；`K = floor(fit × dpr)`（设备像素，≥1）。
    - 若 `K / (fit × dpr) ≥ 0.85` → 用整数设备像素 `K`（像素完美）；否则 → 用分数缩放 `fit × dpr` 做最近邻铺满（关闭平滑；世界仍按原生分辨率画进离屏缓冲，只在最后一次 blit 时缩放；叠加文字照旧按设备分辨率绘制；命中测试/`agentScreenRect` 用同一个 K）。
    - 手动缩放始终是整数设备像素；`getScale()` 返回 `K / dpr`（可为小数）；UI 的 +/− 按设备像素步进：`(Math.round(getScale()*dpr) ± 1) / dpr`（`OfficeCanvas.tsx` 现在是 `Math.round(getScale()) + dir`，要改）。
    - 小部件场景不变（设置里的整数缩放）。
    - 单测：DPR 1/2/1.25 下若干窗口尺寸的 K 选择；截图复查 1440×900 主窗口（DPR 1 与 `--force-device-scale-factor=2` 各一张）。
24. **settings.json 格式保留**：安装/卸载钩子后重写文件时，沿用原文件的缩进（检测首个缩进行：tab 或 N 个空格）和结尾换行有无；这样大多数格式的文件卸载后都能逐字节还原。补单测（4 空格、tab、无结尾换行）。
25. E2E 脚本化模式下 `cliFound: true` 且路径为 “scripted E2E SDK …”：版本门槛（第 15 项）把它视为“版本未知”。

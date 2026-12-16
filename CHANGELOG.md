# 更新日志

本文件记录 Agent Office 每个版本改了什么、为什么改，最新的版本在最上面。GitHub Releases 页面的说明文字取自这里。写法与发版规则见 [docs/RELEASING.md](docs/RELEASING.md)。

## v0.1.5 — 2026-12-16

### 新功能
- 办公室缩放变细了：滚轮每格约 10%（触控板可以平滑缩放），右下角的 +/− 按钮每次约 20%，可以停在任意合适的大小。滚轮以光标所在位置为中心缩放，按钮以画面中心为准；“适应窗口”和以前一样。

### 改进
- 非整数倍缩放时画面依然清晰：每个像素一样大，边缘最多有 1 像素的柔化，不再出现粗细不一的像素列；接近整数倍（相差 3% 以内）时自动对齐到整数倍，完全锐利。窗口大小导致“适应窗口”不是整数倍时也一样。
- 最小可以缩小到整个办公室都放得下（最小 0.5 倍），最大仍是 8 倍。
- GitHub Releases 页面上的每个版本都有中文更新说明（本次发布时会把 v0.1.0、v0.1.4 的说明一并补上）。

### 注意事项
- 从这个版本起，版本号由项目自身决定，一个版本号只对应一个构建：已经发布的版本不会再被替换。

### 开发记录
- `cc761a7` [WP7] Fine-grained zoom: ~10% per wheel notch, ~20% per button, sharp bilinear for fractional scales
  - 为什么：按整设备像素缩放在 DPR 1 下是 1×→2×→3×，跨度太大；分数倍用最近邻会出现宽窄不一的像素，所以改用“先整数倍最近邻放大、再平滑缩放到目标倍数”。滚轮保留未对齐的连续缩放值，避免触控板的小步进被对齐吞掉。
- `64f6388` [WP7] Privacy rules for the public repo; neutralise the real-format transcript fixtures
  - 为什么：仓库是公开的；真实格式的 2.1.347 测试转录虽已替换正文，但仍带有会话 id、时间戳、客户端平台、入口、消息/请求 id 等元数据，现已确定性地替换为合成值，并删除解析器不使用的环境类附件记录。仅影响测试数据。
- `92a55e6` [WP7] Release from package.json with CHANGELOG notes; immutable versions; docs/RELEASING.md
  - 为什么：按运行序号生成版本号无法对应到源码状态，重跑还可能替换已发布的安装包；改为以 package.json 为准、标签已存在即失败、说明取自本文件。
- （本提交）版本号 0.1.5 与 CHANGELOG

## v0.1.4 — 2026-12-16

### 新功能
- 应用内自动更新：Windows 安装版和 Linux AppImage 启动时及每 6 小时检查一次 GitHub Releases，在后台下载新版本，下载好后在“设置 → 关于”或托盘菜单里点“重启并更新”；不点的话下次退出时自动安装。也可以手动“检查更新”，或关闭“自动检查更新”。
- Windows 免安装版、macOS 和 deb 包不能自动更新，“设置 → 关于”里提供“前往下载页”。

### 注意事项
- 这是第一个带应用内自动更新的版本：从 v0.1.0 升级需要手动下载安装一次，之后才能自动更新。
- 应用会访问 github.com 检查和下载更新，可在“设置 → 关于”里关闭。

### 开发记录
本版本由 Release 工作流第 4 次运行（2026-12-16）构建，标签 `v0.1.4` 指向 `9b13bb0`。当时版本号的最后一位取自工作流运行序号，所以没有 v0.1.1–v0.1.3。

- `9b13bb0` [WP6] Release pipeline for auto-update: GitHub publish config, per-run versions, latest*.yml + blockmaps; README
- `172123a` [WP6] In-app auto-update: electron-updater service, update:* IPC, About tab UI, tray item

## v0.1.0 — 2026-12-16

预发布版本：第一个公开构建，包含从零开始的全部初始开发。

### 新功能
- **零配置看全局**：自动发现本机所有 Claude Code 会话（终端、IDE 插件、SDK 程序），按项目分组；谁在忙、谁在等你、谁干完了，一眼可见。
- **像素办公室**：程序化生成的原创像素美术——开放工位、玻璃会议室（白板显示 Todo）、茶水间、机房、随本地时间变化的窗外天色。
- **子代理**：主会话调用的子代理以“实习生”的形象从电梯走进来，坐在主管旁边，干完活递交报告后离开。
- **员工详情**：当前动作、Todo 列表、时间线、Token 统计、模型与权限模式；可打开项目目录、复制 `claude --resume` 命令或在终端继续该会话。
- **派活**：选择目录、角色、模型和权限模式，让 Claude 在办公室里开工；在办公室里批准 / 本会话总是允许 / 拒绝工具调用，可以继续对话、中断或结束。
- **精准模式（可选）**：一键安装 Claude Code Hooks，状态实时、“等你授权”不再靠猜；安装前预览改动、自动备份，可一键卸载。
- **桌面挂件**：透明、无边框、置顶的迷你办公室小岛，空白处点击穿透到桌面。
- 托盘、系统通知、全局快捷键、中英文界面（默认简体中文）、可选音效、减少动画模式、演示模式。
- 完全本地：不上传任何数据，没有遥测。
- macOS、Windows、Linux 安装包（未签名）。

### 注意事项
- 这个版本标记为**预发布**，且没有应用内自动更新（自动更新从 v0.1.4 开始）。
- **v0.1.0 的安装包被替换过两次。** 在“版本不可变”规则建立之前，Release 工作流运行了三次，每次都重新构建并**替换**了 v0.1.0 Release 上的文件：
  - 第 1 次运行：提交 `6417485`
  - 第 2 次运行：提交 `1d310a8`
  - 第 3 次运行：提交 `a5155ec`

  因此不同时间下载的 v0.1.0 可能是不同的构建。Releases 页面现在提供的只有最后一次（`a5155ec`）的构建，标签 `v0.1.0` 也指向它。从 v0.1.5 起，同一个版本号不会再被重新构建或替换。

### 开发记录
标签 `v0.1.0` 指向 `a5155ec`；下面是到该提交为止的全部提交（`git log a5155ec`，新的在前）。

- `a5155ec` configDirs tests: expect host-form absolute paths (pass on Windows)
- `645db83` Global shortcut Ctrl/Cmd+Alt+Shift+O (no clash with VS Code / Chrome); PowerShell resume command on Windows; CI runs typecheck, unit tests and build on Windows
- `1d310a8` [WP5b] README: two hook transports (Windows Git Bash lookup), CLI >= 2.1.75, settings.json style kept, Windows download/tray/portable notes, engine E2E and clock-offset env
- `6417485` [WP5b] Windows review in progress: registry/installer/linkage/shortcut fixes, login-item test, .gitattributes
- `ba9ebb3` Release workflow: pushing the release branch publishes a pre-release; bash on all runners; skip the NSIS uninstaller
- `c5bc46f` Set homepage to the GitHub repository
- `aa738b4` [WP5b] Windows precise mode: auto uses the command transport when Git Bash is found the way Claude Code finds it (CLAUDE_CODE_GIT_BASH_PATH, git.exe on PATH, default install folders), else http; registry ignores a tool.start whose tool already ended (async hooks out of order)
- `ebfc176` [WP5b] Engine E2E: a replayed transcript (lead + subagent) joins the demo agents in the scene
- `ec1d260` [WP5b] Real-engine E2E: office auto-fit, selection both ways, hover, follow, zoom/fit, reduced motion, idle while hidden; widget transparency, click-through and menu (engine debugState exposed only with ?e2e=1); E2E clock offset for screenshots
- `116ff51` [WP5b] Engine: office auto-fit (whole device pixels when they fill >= 85%, else a fractional nearest-neighbour fill), one-device-pixel zoom steps, widget night = ambient + small lamp halos, DPR-change resize for the widget too
- `69f7e46` [WP5b] Hardening: openPath only opens directories (files/bundles are revealed), wt.exe ';' escaping, deny all web permissions
- `2af92cd` [WP5b] Settings: hook transport control (switch while installed → preview → reinstall), CLI_TOO_OLD and unknown-version messages; E2E covers the command transport through /bin/sh
- `71f9e8f` [WP5b] Precise mode: async command transport (auto/http/command), token/port validation, transport migration, CLI >= 2.1.75 gate, 200 for oversized bodies, settings.json style kept
- `524c2c6` [arch] WP5b brief
- `69fd453` [arch] Engine scale contract: fractional CSS scale snapped to device pixels; follow-ups from WP5a acceptance
- `0be91dd` [WP5a] README: HTTP hooks need Claude Code >= 2.1.63; spell out the shared-machine risk
- `cb1e438` [WP5a] README: complete Chinese user guide (linkage modes, privacy, install per OS, office legend, settings, FAQ) and developer docs (tests, E2E env vars, packaging, CI)
- `7f472b9` [WP5a] CI (typecheck, unit, build, E2E under Xvfb, screenshots) and release workflow (mac/win/linux packages, draft GitHub Release)
- `6d43bb3` [WP5a] About link reads package.json homepage; type-clean perf script and dispatch spec
- `62d3f3b` [WP5a] Performance check script: getAppMetrics with the window visible vs hidden, agent-update rate
- `2957c22` [WP5a] E2E suite: boot, transcript-live, hooks, dispatch, widget, persistence, demo
- `427dd5e` [arch] Contract: Settings.hooks.transport ('auto' | 'http' | 'command') and HooksStatus.transport
- `6d44971` [arch] Follow-ups from WP2 acceptance
- `149d915` [WP5a] Dispatch opens the new agent's detail drawer; list pill marks certain waits with '!'
- `58c78c0` [WP2] Round-3: softer widget night lighting (lifted ambient, dimmer pools)
- `a2bc2cb` [WP5a] No spellcheck dictionary download: drop the session's spellcheck languages on creation
- `7bf7738` [WP2] Round-2 art: softer night pods (less ceiling/bloom), lighter widget night ambient without the single banded pool, corridor runner rug
- `2f051ad` [WP2] Engine unit tests (appearance, day/night, A*, world validity, seating, director + sim lifecycle); round-1 art fixes (back-to-back monitors, warm desk lamps, occupancy-driven ceiling lights, widget desk spacing, outlined zZ, avatar padding)
- `973f9d3` [WP2] Real engine: scene renderer (static layer, z-sorted furniture/characters, night lighting), overlay text, camera/input/loop, avatars, sound; playground presets
- `b58ee58` [WP5a] UI follow-ups: port-mismatch reinstall, zoom from getScale(), lastError card, pinned approval, toasts beside drawer
- `c8b1c99` [arch] Follow-ups: token pattern matches settings validation
- `13b0039` [arch] Follow-ups: small hardening items from security review
- `be9e5f8` [arch] Follow-ups: silent async command hook transport, CLI version gate, 200 for oversized hook bodies
- `09bb5db` [WP5a] Main-process follow-ups: E2E config-dir isolation, no background network, lastError, certain waits
- `b56b54d` [arch] WP5a brief
- `b1bb50a` [WP2] Placeholder engine: implement getScale() (new contract method)
- `33fc38a` [arch] AgentSnapshot.lastError (optional)
- `7b8bc2c` [arch] Engine getScale() contract; acceptance follow-ups
- `696e51c` [WP4] Screenshot polish: panel sizing, short-window composer, keep selected row visible
- `2c7164d` [WP1] Unique generated agent names
- `2c5a53a` [WP2] Engine WIP: palette, PRNG, day/night, appearance, office/widget maps, A*, seating, director, sim, character pixel art, furniture
- `ec0f632` [WP3] E2E mode: never launch a terminal, file manager or browser, never open a native folder picker
- `58e56fe` [WP1] Data core tests, replay script, config dir dedupe fix
- `e7bc1e7` [WP4] Unit tests (store, bridge, i18n, feed, diff, markdown, errors) + review fixes
- `6beaa63` [WP3] Unit tests: locator (posix/win32 shims), SDK event mapping, roles, terminal, notifications, tray menu, window state
- `9542402` [WP4] UI: i18n, store, office canvas, panels, dialogs, widget, living browser mock
- `c405e22` [WP3] Claude linkage + desktop shell WIP: locator, SDK runner, hooks server/installer, windows, tray, notifications
- `9fb6947` [WP1] Data core WIP: parser, tailer, transcript source, registry, demo, settings store, fixtures
- `da749a6` [arch] Task briefs for WP1-WP4
- `7f11821` [WP0] Disable session spellchecker (no dictionary downloads from Google CDN)
- `c2da3ee` [WP0] Project scaffold: electron-vite, typed IPC, preload, module stubs, tests, packaging
- `98db900` [arch] Subagent meta.json linkage, RenderAvatar, feed params
- `04c5077` [arch] Design doc and shared contracts

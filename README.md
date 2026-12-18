# Agent Office

**把你电脑上所有正在运行的 Claude Code 智能体，变成一间活的像素办公室。**

每个 Claude Code 会话是一名员工：在工位上敲代码、翻文档、跑命令，举手等你授权，干完活去茶水间摸鱼，空闲久了在沙发上打盹。你可以在办公室里直接给员工**派活**、**审批**工具调用、**追加指示**；办公室也能缩成一个透明的**桌面挂件**常驻屏幕角落。

<!-- screenshots -->

## 功能一览

- **零配置看全局**：自动发现本机所有 Claude Code 会话（终端、IDE 插件、SDK 程序），按项目分组；谁在忙、谁在等你、谁干完了，一眼可见。
- **像素办公室**：程序化生成的原创像素美术——开放工位、玻璃会议室（白板显示 Todo）、茶水间、机房、会随本地时间变化的窗外天色；快速的工具切换只改变工位上的动画，较慢的状态变化才让员工走动。
- **子代理**：主会话调用的子代理（Agent / Task）以“实习生”的形象从电梯走进来，坐在主管旁边，干完活递交报告后离开。
- **员工详情**：当前动作、Todo 列表、时间线、Token 统计、模型与权限模式；可打开项目目录、复制 `claude --resume` 命令或直接在终端继续该会话。
- **派活**：选择目录、角色、模型和权限模式，让 Claude 在办公室里开工；工具调用在办公室里批准 / 本会话总是允许 / 拒绝，完成后可以继续对话、中断或结束。
- **精准模式（可选）**：一键安装 Claude Code Hooks，状态实时、“等你授权”不再靠猜。安装前预览改动、自动备份，可一键卸载。
- **桌面挂件**：透明、无边框、置顶的迷你办公室小岛，空白处点击穿透到桌面。
- **托盘、系统通知、全局快捷键**、中英文界面（默认简体中文）、可选音效、减少动画模式、演示模式。
- **完全本地**：不上传任何数据，没有遥测；应用自身唯一的外网请求是到 github.com 检查更新（可关闭）。

## 三种联动方式

| 模式 | 需要做什么 | 数据从哪来 | 能做到什么 |
|---|---|---|---|
| **自动感知**（默认） | 什么都不用做 | 只读监听 `~/.claude/projects/**/*.jsonl` 会话记录（含子代理记录） | 会话、工具调用、子代理、Todo、Token、标题；“等你授权”靠推断（显示为 **?**） |
| **精准模式**（可选） | 设置 → 精准模式 → 预览改动 → 安装 | Claude Code 的 Hooks（异步 curl 命令或 HTTP）发到本机 `127.0.0.1:<端口>/hooks/<随机令牌>` | 精确的会话开始/结束、工具前后、等待授权/等待输入（显示为 **!**）、子代理开始/结束 |
| **派活** | 本机已安装并登录 Claude Code | 应用通过 Claude Agent SDK 启动你本机的 `claude` | 新建任务、多轮对话、中断/结束、在办公室里审批工具调用 |

三路数据按会话合并成同一名员工：派活的会话同样会写会话记录，精准模式的事件优先于推断。

### 自动感知

- **做什么**：定时扫描 Claude Code 的会话目录（默认 `~/.claude`，同时支持 `$CLAUDE_CONFIG_DIR` 和设置里追加的目录；在 macOS 上从访达或程序坞打开时，会在后台读一次你的登录 shell 里设置的 `CLAUDE_CONFIG_DIR`，读到后自动开始监听，不用重启），增量读取新写入的内容。启动时只载入“历史范围”（默认 24 小时）内的会话。
- **不做什么**：只读，不修改任何文件；不能区分“工具在等授权”和“工具运行得慢”——Bash、Edit 等可能需要授权的工具 8 秒没有结果时，员工会举手并显示 **?**（`auto` 权限模式下放宽到 45 秒），这只是推断，不会弹系统通知。

### 精准模式（Hooks）

- **做什么**：在 Claude Code 的用户设置 `~/.claude/settings.json`（设置了 `$CLAUDE_CONFIG_DIR` 时为该目录下的 `settings.json`）里加入本应用的 hook 条目（SessionStart、SessionEnd、UserPromptSubmit、PreToolUse、PostToolUse、PostToolUseFailure、Notification、Stop、SubagentStart、SubagentStop、PreCompact）。Claude Code 把这些事件 POST 到应用内只监听 `127.0.0.1` 的本地服务，地址里带随机令牌。等待授权 / 等待输入变成确定状态（**!**），并会弹系统通知。
- **两种传输方式**（设置 → 精准模式 → 传输方式；已安装时切换会先预览，再在同一次写入里替换本应用的条目）：
  - **命令（推荐，“自动”时优先）**：`{"type": "command", "command": "curl -s --noproxy '*' -m 2 … 'http://127.0.0.1:<端口>/hooks/<令牌>' >/dev/null 2>&1 || true", "async": true, "timeout": 5}`。Claude Code 在后台异步运行 curl，输出全部丢弃、总是正常退出——**办公室没开时完全静默**，也无法影响 Claude Code。“自动”在 macOS / Linux 上找得到 `curl` 时选它；在 **Windows** 上找得到 **Git Bash** 时选它（Claude Code 在 Windows 上用 Git Bash 运行命令 hook，Git for Windows 自带 curl；查找顺序与 Claude Code 相同：`CLAUDE_CODE_GIT_BASH_PATH` → PATH 上的 `git.exe` 对应的 `bin\bash.exe` → `%ProgramFiles%` / `%ProgramFiles(x86)%` / `%LOCALAPPDATA%\Programs` 下的 `Git\bin\bash.exe`）。异步 hook 偶尔乱序到达，应用会忽略已结束工具的迟到“开始”事件。
  - **HTTP**：`{"type": "http", "url": "http://127.0.0.1:<端口>/hooks/<令牌>", "timeout": 2}`。找不到 curl / Git Bash 时“自动”使用它。
- **安全措施**：只有你在设置里点“安装”才会改文件；安装前先展示 diff 预览；写入前自动备份为 `settings.json.agent-office.bak.<时间戳>`（最多保留 10 份）；原子写入；只增删本应用自己的条目（URL 路径为 `/hooks/<本应用的令牌>`），你自己的 hooks 和其他配置一律不动。写回时保留原文件的缩进、换行符、结尾换行和 BOM；卸载时移除这些条目，文件逐字节恢复原样。令牌和端口在写入前都会校验（命令会经过 shell）。
- **不做什么**：hook 只用来“看”，应用总是立即回 `200 {}`，**不会**替你批准、拒绝或拦截任何东西，也不会向对话里注入内容；不安装会阻塞终端的 PermissionRequest hook。
- **需要知道的**：
  - 需要 Claude Code **2.1.75 及以上**（异步命令 hook），旧版本安装时会提示先运行 `claude update`；检测不到版本时预览里会给出提醒。
  - **办公室没开时**：命令方式完全静默；HTTP 方式下 Claude Code 连不上本地服务，可能会在对话里提示 hook 出错（不影响 Claude Code 正常工作）。长期不用办公室时，请在设置里一键卸载。
  - 默认端口 47821。启动时优先用已安装的 hooks 指向的端口；被占用时先稍等重试几次，仍被占用才临时换一个端口（只在这次运行中使用，不会保存，下次启动会再回到原来的端口）。换了端口时设置页会提示“端口已变化”：要么关掉占用端口的程序后重启办公室，要么点“重新安装…”让 hooks 指向新端口。
  - **多用户 / 共享机器上不建议开启**：办公室没运行时，本机其他用户可以抢占这个端口，冒充办公室给 Claude Code 回写授权决策或注入上下文（HTTP hook 的响应会被 Claude Code 解析）。
  - **手动卸载**：删除 `settings.json` 中指向 `127.0.0.1`、路径含 `/hooks/` 的本应用条目（HTTP 条目的 `url`，或命令条目 `command` 里的 curl 地址），或用自动备份 `settings.json.agent-office.bak.*` 覆盖还原。
- 只有精准模式会修改 `~/.claude` 下的文件；其余功能都只读。

### 派活

- **做什么**：用你本机的 `claude`（自动探测，也可以在设置里指定路径）在指定目录启动一个会话，使用你已有的 Claude Code 登录状态和配置。权限模式默认“每次询问”：需要授权的工具调用会在办公室里弹出审批卡片（批准 / 本会话总是允许 / 拒绝并说明原因）。
- **不做什么**：应用不需要、也不保存任何 API Key；不会替终端里的会话审批（终端会话的授权仍在终端里完成）；“跳过权限”模式会有醒目警告，请谨慎使用。

### 隐私

所有处理都在本机完成：会话记录只在本地读取，hook 服务只监听 `127.0.0.1`，没有遥测，Chromium 的组件更新、拼写检查词典下载等后台联网也全部关闭。应用自身只会访问 github.com 来检查和下载更新（不发送任何个人数据），可在设置 → 关于里关闭“自动检查更新”。只有你主动派活时，你本机的 Claude Code 才会像平时一样联网工作。

## 安装与首次运行

从项目的 GitHub Releases 页面下载对应系统的安装包（由 `release` 工作流构建）：

| 系统 | 文件 |
|---|---|
| macOS（Apple 芯片 / Intel） | `agent-office-<版本>-arm64.dmg` / `agent-office-<版本>-x64.dmg`（另有 zip） |
| Windows | `agent-office-<版本>-setup-x64.exe`（安装版）或 `agent-office-<版本>-portable-x64.exe`（免安装） |
| Linux | `agent-office-<版本>-x86_64.AppImage` 或 `agent-office-<版本>-amd64.deb` |

安装包没有用开发者证书签名（macOS 版是 ad-hoc 签名、未经 Apple 公证），第一次打开时系统会拦一下：

- **macOS**（以下步骤按 macOS 文档整理，尚未在真机上逐步核对）：
  1. 打开 dmg，把 **Agent Office** 拖进“应用程序”，以后都从“应用程序”里启动（不要直接在 dmg 或“下载”文件夹里运行）。
  2. 第一次打开时，macOS 提示无法验证它、没有打开，点**完成**。
  3. 打开**系统设置 → 隐私与安全性**，往下找到提示“Agent Office”已被阻止的那一行，点**仍要打开**，用密码或触控 ID 确认后再点一次**仍要打开**。macOS 15 起，按住 Control 点按 → 打开的办法已经不能绕过这一步；macOS 14 及更早的版本仍然可以用它。
  - 也可以用一行终端命令代替第 2、3 步（去掉“从互联网下载”的标记）：`xattr -dr com.apple.quarantine "/Applications/Agent Office.app"`
  - 用到你的文件夹时 macOS 会单独询问：你的 Claude Code 项目在“文稿”“桌面”“下载”或外接磁盘上时，会问是否允许 Agent Office 访问；第一次点“在终端继续”时，会问是否允许它控制“终端”。
  - macOS 版是 ad-hoc 签名（没有开发者证书）：每装一个新版本（包括新的试用包），macOS 都把它当成一个新的应用，上面的“仍要打开”和文件夹、终端的询问都可能再出现一次。
- **Windows**：Edge 下载时若提示“不常下载”，在下载列表里点 **… → 保留 → 显示更多 → 仍然保留**；运行时 SmartScreen 提示“Windows 已保护你的电脑”，点**更多信息 → 仍要运行**。免安装版的开机启动会登记你启动的那个 exe（移动它后需重新开关一次）。
- **Linux**：
  - AppImage：`chmod +x agent-office-*.AppImage && ./agent-office-*.AppImage`。若提示缺少 `libfuse.so.2`，安装 `libfuse2`（Ubuntu 24.04 上是 `libfuse2t64`）。
  - deb：`sudo apt install ./agent-office-*.deb`。
  - 若启动时报 Chromium 沙箱错误（部分发行版限制了非特权用户命名空间），可以加 `--no-sandbox` 参数启动。

### 更新

- **Windows 安装版**和 **Linux AppImage** 会自动更新：启动时和每 6 小时检查一次 GitHub Releases，在后台下载新版本（Windows 安装版只下载有变化的部分），下载好后在设置 → 关于或托盘菜单里点“重启并更新”即可；不点的话，下次退出应用时自动安装。也可以在设置 → 关于里手动“检查更新”，或关闭“自动检查更新”。
- **Windows 免安装版**、**macOS**（ad-hoc 签名、未公证，无法自动更新）和 **deb** 包：设置 → 关于里点“前往下载页”，从 Releases 下载新版本覆盖即可。

**首次运行**：会先出现一段引导，检测 Claude Code 并介绍三种模式。“演示模式”**默认关闭**：办公室里只出现你真实的会话，没有会话时就是空的。想先看看效果，可以在引导里或空办公室里点“开启演示”，或在设置 → 办公室里打开。

演示员工是编出来的（包括“等你确认”“交付文件”这些状态），不是你的会话。开着演示时：顶栏会显示“演示中 · N 位演示员工”，挂件上有“演示”标记，托盘菜单和提示也会写明哪些是演示员工；演示员工不会弹系统通知，也不计入 macOS 程序坞图标上的数字角标。

从 0.2.1 升级上来时，如果演示模式还是旧的默认值“自动”，会一次性改成“关闭”；你自己选的“开启”保持不变。降级回 0.2.1 时，它能照常读取新版写的设置文件（不认识的字段会被忽略），演示模式保持你当时的选择。

## 环境要求

- 查看会话（自动感知、精准模式）：**什么都不需要**，有 Claude Code 写下的会话记录即可。
- 派活：本机已安装 [Claude Code](https://docs.claude.com/en/docs/claude-code/setup) 并完成登录（终端里能正常运行 `claude`）。
- 支持 macOS、Windows、Linux（x64；macOS 另有 arm64）。

## 使用指南

### 主窗口

- **顶栏**：忙碌 / 等你 / 空闲计数、今日 Token、**派活**、**挂件**开关、**设置**，以及右侧面板的折叠按钮。
- **办公室**：可拖拽平移；滚轮（每格约 10%，以光标为中心）或右下角按钮（每次约 20%，以中心为准）细调缩放，“适应窗口”恢复默认；点击员工选中，双击镜头跟随。
- **右侧面板**：员工列表（按项目分组，子代理缩进显示在主管下方，下班的员工在“今日下班”分组里）和选中员工的详情。窗口较窄时面板变成抽屉。
- **底部动态条**：谁开始了什么任务、改了哪个文件、需要你处理什么。

### 办公室图例

| 状态 | 位置 | 表现 |
|---|---|---|
| 工作中 · 思考 | 工位 | 托腮，头顶“…”气泡 |
| 工作中 · 写代码（Edit/Write） | 工位 | 快速敲键盘，屏幕滚动彩色代码行 |
| 工作中 · 阅读（Read） | 工位 | 屏幕显示文档，慢速滚动 |
| 工作中 · 搜索（Grep/Glob） | 工位 | 屏幕上放大镜闪动 |
| 工作中 · 跑命令（Bash） | 工位 | 黑底绿字终端，机房 LED 加速闪烁 |
| 工作中 · 上网（WebFetch/WebSearch） | 工位 | 屏幕上的地球 / 网页 |
| 工作中 · 派子任务（Agent/Task） | 工位 | 打电话，实习生从电梯进场 |
| 工作中 · 规划（TodoWrite） | 工位 | 冒出便利贴 |
| 工作中 · 其他工具（MCP 等） | 工位 | 齿轮图标 |
| 等你处理（授权 / 提问 / 等输入） | 工位 | 举手，头顶跳动的 **!**；只是推断时显示 **?**；台灯黄色闪烁 |
| 刚完成（约 20 秒） | 工位 | 伸懒腰，头顶 ✓ |
| 空闲 | 茶水间 / 饮水机附近 | 喝咖啡、看手机 |
| 休息（空闲超过 5 分钟） | 沙发 | 打盹 zZ |
| 出错 | 工位 | 冒汗 / 红色 ✗，直到下一次活动；详情里显示错误信息 |
| 下班（超过活跃窗口没有动静 / 会话结束） | 走向电梯 | 淡出；列表里保留在“今日下班” |
| 子代理 | 主管旁边 | 体型略小、戴工牌，结束时递交报告后离开 |

每位员工的名字和相貌由会话 ID 决定，同一会话永远同名同貌；可以在详情里改名。

### 员工详情、审批与对话

- 详情面板显示项目与分支、模型、权限模式、当前动作、Todo、任务、Token 统计和时间线。
- 命令行会话：**打开目录**、**复制恢复命令**（`claude --resume <会话 ID>`）、**在终端继续**。在 macOS 上，“在终端继续”会在“终端”里打开一个新窗口：先进入项目文件夹，再用你自己的 shell（会读取 `~/.zshrc` 等配置）运行办公室找到的那个 `claude`；不需要“自动化”权限。只有“终端”确实接手了，才算成功，否则会提示失败并给出可复制的命令。
- 派活的员工：底部输入框可以继续追加指示（`Ctrl/⌘ + Enter` 发送），可以**中断**当前这一轮或**结束**会话。
- 需要授权时，审批卡片固定在详情顶部：**批准**、**本会话总是允许**、**拒绝**（可填写原因告诉 Claude）。

### 派活

点顶栏的 **派活**（或按 `N`）：填写任务描述，选择工作目录（会记住最近 5 个），选择角色（全栈工程师、代码审查员、测试工程师、文档写手等预设）、模型（默认 / opus / sonnet / haiku）和权限模式（每次询问[推荐] / 自动接受编辑 / 计划模式 / 跳过权限），可选给员工起个名字。提交后新员工从电梯走进来坐下开工，详情面板自动打开。

### 桌面挂件

点顶栏的 **挂件** 或在托盘菜单里打开：一座漂浮在桌面角落的迷你办公室，角上显示忙碌 / 等你计数。可拖动；空白处点击穿透到桌面；单击员工打开主窗口并选中他；右键菜单：打开办公室 / 派活 / 隐藏挂件 / 退出。大小、是否置顶、是否点击穿透可在设置里调整。

### 副屏模式

把办公室铺满第二块屏幕（外接显示器，或当副屏用的平板等小屏幕），抬头看一眼就知道谁在等你、谁在忙、谁刚做完。

- **打开**：
  - 托盘菜单 → **副屏模式**；
  - 或 设置 → 桌面挂件 → **副屏模式**，在这里还能选显示在哪块屏幕上。默认选第二块屏幕，只有一块屏幕时需要手动选。
- **显示什么**：
  - 办公室按整数倍放大，像素清晰，每个人头上都有名字；
  - 屏幕剩下的地方是一条信息栏，分三组：**等你**（等你处理 / 出错了 / 可能在等你）、**在忙**、**刚完成**（交付待看，以及 30 分钟内做完的一轮工作）；
  - 没有总数和排名。
- **只读**：副屏上没有按钮，点它不会确认交付、不会打开任何东西，也不会抢走你正在用的窗口的焦点。
- **断开与重连**：
  - 显示器断开时副屏窗口自动收起，托盘里显示“副屏模式（显示器未连接）”；
  - 接回来后自动回来，不用重新打开；
  - 如果主窗口原来在那块屏幕上，打开副屏模式时会被挪到主屏。
- **退出**：在副屏上按 `Esc`，或者关掉那个窗口，或者在托盘 / 设置里关掉。

设计规则见 [`docs/BOARD.md`](docs/BOARD.md)。

### 托盘与通知

- 托盘图标的提示文字显示计数；菜单列出员工及状态（点击定位），以及显示办公室、桌面挂件开关、派活、退出。关闭主窗口后应用继续在托盘（macOS 菜单栏）里运行；桌面环境不支持托盘时，关闭主窗口即退出。
- 系统通知（可分别关闭）：员工**确定**需要你处理时（精准模式或办公室审批；推断出的 **?** 不通知）；员工完成一轮持续 30 秒以上的工作时。点击通知打开主窗口并定位到该员工。

### 快捷键

| 按键 | 作用 |
|---|---|
| `N` | 派活 |
| `/` | 搜索员工 |
| `F` | 镜头跟随选中的员工 |
| `0` | 重置视角 |
| `[` / `]` | 上一位 / 下一位员工 |
| `Esc` | 关闭对话框 / 取消选中 |
| `Ctrl + Alt + Shift + O`（macOS：`⌥ + Shift + ⌘ + O`） | 显示 / 隐藏主窗口（全局）。macOS 上全屏时先退出全屏再隐藏；没有打开挂件时隐藏整个应用，回到之前用的应用 |

## 设置说明

| 分页 | 设置项 |
|---|---|
| 通用 | 界面语言（跟随系统 / 简体中文 / English）、音效（默认关）、减少动画、开机启动、系统通知（需要我处理时 / 完成一轮工作时） |
| 办公室 | 活跃窗口（默认 30 分钟，超过算下班）、休息时间（默认 5 分钟）、历史范围（启动时载入多久内的会话，默认 24 小时）、演示模式（关闭 / 自动 / 开启，默认关闭） |
| Claude | Claude Code 命令行的检测结果与自定义路径、Agent SDK 状态、会话目录（可追加其他 Claude 配置目录） |
| 精准模式 | 安装状态、本地服务端口、最近一次事件；预览改动 / 安装 / 卸载 |
| 桌面挂件 | 显示挂件、总在最前、空白处点击穿透、大小（像素放大倍数） |
| 关于 | 版本、检查更新 / 重启并更新、自动检查更新开关、隐私说明、快捷键、文档与项目主页链接 |

设置保存在应用自己的用户数据目录（`settings.json`），修改立即生效。

## 常见问题与已知限制

- **为什么有的员工头顶是 ? 而不是 !？** 没装精准模式时，“等你授权”只能根据“工具调用迟迟没有结果”推断，可能是命令本身跑得慢。安装精准模式后就是确定的 **!**。
- **在办公室里无法回答 `AskUserQuestion`**：派活的员工用 `AskUserQuestion` 向你提问时，审批卡片会列出问题和选项，但办公室只能“放行”这次调用，不能填写答案。可以选择“拒绝”并把你的回答写在拒绝原因里（Claude 会收到这段文字），或在终端里继续该会话。
- **托盘菜单只列主会话**，子代理只在主窗口和挂件里显示。
- **开机启动只在打包后的 macOS / Windows 版本生效**，Linux 和开发模式下这个开关不起作用。开机自动启动时不弹出主窗口，只出现托盘（macOS 菜单栏）图标和挂件，需要时再从托盘、快捷键或挂件打开办公室。
- **Linux 托盘**：部分桌面环境（例如未装 AppIndicator 扩展的 GNOME）不显示托盘图标，可以用全局快捷键或挂件代替。
- **终端里的授权请求不能在办公室里批准**：精准模式只“看”不“管”，办公室只能审批自己派出去的员工。
- **会话没有出现？** 检查设置 → Claude 里的会话目录是否正确（例如使用了 `CLAUDE_CONFIG_DIR`、或 Claude Code 跑在另一个用户 / WSL 里），可以手动追加目录；超过“历史范围”的旧会话不会载入。
- **精准模式提示“端口已变化”**：hooks 指向的端口被别的程序占用，应用这次换了端口。关掉占用它的程序后重启办公室就会回到原端口；也可以点“重新安装…”让 hooks 指向新端口。
- **Windows 托盘图标找不到？** 它可能收在任务栏右侧的 **^** 里，可以把它拖到任务栏上常驻。
- **退出应用**：从托盘菜单或挂件右键菜单选择“退出”（Windows / Linux 上关闭主窗口只是隐藏到托盘；macOS 上关闭主窗口只是把它藏起来，点 Dock 图标或菜单栏图标里的“显示办公室”就回来，用 ⌘Q 退出）。

## 开发

### 环境与常用命令

- Node.js ≥ 22.12（npm 10）。`npm install` 后 Electron 二进制会在第一次运行时下载，也可手动执行 `node node_modules/electron/install.js`。
- 开发不需要真实的 Claude Code 会话：可以用演示模式，或用回放脚本把 fixture 写进一个临时配置目录。

| 命令 | 作用 |
|---|---|
| `npm run dev` | 开发模式（electron-vite：渲染进程 HMR，主进程 / 预加载改动自动重启） |
| `npm run build` | 生产构建到 `out/`（main ESM / preload CJS / renderer 多页面） |
| `npm start` | 预览已构建的应用（先 `npm run build`） |
| `npm run typecheck` | 类型检查（`tsconfig.node.json` + `tsconfig.web.json`，含 `scripts/*.mjs`） |
| `npm test` | 单元测试（vitest，`tests/unit/**`） |
| `npm run test:e2e` | 端到端测试：先构建，再用 Playwright 启动**构建产物**；无显示器时自动套 `xvfb-run`（`-- --no-build` 跳过构建） |
| `npm run playground` | 只启动渲染进程的 Vite 服务器，在普通浏览器里打开 `/playground.html`、`/index.html`（自动使用浏览器 mock） |
| `npm run shot -- --url-path /playground.html --out wp2/office` | 无需 Electron 的页面截图（见 `scripts/shot-playground.mjs` 顶部说明） |
| `npm run icons` | 重新生成图标（`resources/icon.png`、macOS 用的 `resources/icon-1024.png`、`resources/tray/*`） |
| `npm run package:linux` / `package:win` / `package:mac` | electron-builder 打包到 `release/` |
| `node scripts/replay.mjs --src fixtures/transcripts/basic-cli.jsonl --config /tmp/claude-x --speed 4` | 把会话记录按真实节奏“重放”进配置目录（配合 `CLAUDE_CONFIG_DIR=/tmp/claude-x npm run dev`） |
| `node scripts/perf-check.mjs` | 性能检查：构建产物 + 演示模式 + 回放（8 名以上员工），分别统计窗口可见 / 隐藏时各进程的 CPU 与内存、每秒状态推送次数 |

### 架构概览

详细设计见 [`docs/DESIGN.md`](docs/DESIGN.md)，实现约定见 [`docs/AGENTS.md`](docs/AGENTS.md)。

```
src/
  shared/            契约：types / events / ipc / tools / settings
  main/              主进程：启动编排 settings → core → shell → linkage，退出时逆序释放
    core/            设置存储、会话记录扫描与解析、AgentRegistry 状态机、演示源
    linkage/         Claude 联动：CLI 探测、SDK 派活运行器、角色预设、Hooks 服务器与安装器
    shell/           主窗口 / 挂件窗口、托盘、通知、快捷键、开机启动
  preload/           把 OfficeAPI 暴露为 window.office（contextIsolation + sandbox）
  renderer/
    src/engine/      像素办公室引擎（纯 TS + Canvas 2D，可在浏览器 playground 独立运行）
    src/ui/ store/ i18n/   React 界面、zustand 状态、中英文文案
tests/
  unit/              vitest
  e2e/               Playwright + Electron（helpers.ts：launchApp、回放、hook 请求、截图）
scripts/             E2E 运行器、回放、性能检查、截图、playground、图标生成
fixtures/            会话记录样本（含子代理）
```

三路数据（会话记录、HTTP hooks、Agent SDK，加上演示源）统一归一成 `NormalizedEvent`，进入同一个 `AgentRegistry` 状态机，按会话合并后以 ≤10Hz 的增量更新推给所有窗口。

### 测试

- **单元测试**（`npm test`）：解析器、状态机、hooks 安装器 / 服务器、派活运行器、引擎、UI 组件等。
- **端到端测试**（`npm run test:e2e`，`tests/e2e/*.spec.ts`）：每个用例都用独立的临时 userData 和临时 `CLAUDE_CONFIG_DIR` 启动构建产物，**绝不读写真实的 `~/.claude`，也不会启动真实的 Claude Code**：
  - `boot`：窗口与 `window.office`、无控制台错误、只监听临时配置目录、网络日志里没有任何外网请求、正常退出；
  - `transcript-live`：回放 fixture → 员工出现、工作 → 完成、Todo、子代理出现在主管下方并在结束后离场；
  - `hooks`：预览 / 安装写入临时 `settings.json`，向 hook 服务发送事件 → 员工“等你处理 !”，卸载后文件逐字节还原；
  - `dispatch`：通过界面派活（脚本化的假 SDK）→ 审批卡片 → 批准 → 完成 → 追加指示开始第二轮（960×600 最小窗口）；
  - `engine`：真实引擎（演示 + 回放）——自动适配缩放、列表与场景双向选中、悬停、双击跟随、缩放 / 适应窗口、减少动画、窗口隐藏时停帧；挂件透明、点击穿透与右键菜单；
  - `widget`：顶栏开关挂件窗口；`persistence`：设置在重启后保留；`demo`：演示模式 10 秒内至少 5 名员工。
  - 截图输出到 `artifacts/screenshots/wp5/`。
- E2E 模式的环境变量（也可用于手动调试）：

| 变量 | 作用 |
|---|---|
| `AGENT_OFFICE_E2E=1` | E2E 模式：不加单实例锁、不弹阻塞对话框、日志镜像到 `globalThis.__agentOfficeLogs`；只监听 `$CLAUDE_CONFIG_DIR`（和设置里追加的目录），不监听 `~/.claude`；派活使用脚本化的假 SDK；不启动任何外部程序 |
| `AGENT_OFFICE_USER_DATA=<目录>` | 用该目录作为 userData（设置、缓存） |
| `CLAUDE_CONFIG_DIR=<目录>` | Claude 配置目录（会话记录、精准模式写入的 `settings.json`） |
| `AGENT_OFFICE_E2E_PICK_DIR=<目录>` | E2E 模式下“选择目录”对话框直接返回该目录 |
| `AGENT_OFFICE_E2E_REAL_HOME=1` | E2E 模式下仍然监听 `~/.claude` |
| `AGENT_OFFICE_E2E_REAL_SDK=1` | E2E 模式下派活使用真实的 Agent SDK 和本机 `claude`（会真实调用 Claude） |
| `AGENT_OFFICE_E2E_REAL_SHELL=1` | E2E 模式下真的打开终端 / 文件夹 / 链接 |
| `AGENT_OFFICE_E2E_CLOCK_OFFSET_MS=<毫秒>` | E2E 模式下主进程时钟整体平移（固定昼夜、演示时间线用于截图） |

### 打包与发布

- `npm run package:linux|win|mac` 在 `release/` 下生成安装包（目标见 `electron-builder.yml`：mac dmg+zip arm64/x64、win nsis+portable x64、linux AppImage+deb x64）。安装包不用开发者证书签名、不公证；macOS 版做 ad-hoc 签名（`mac.identity: '-'`）。
- `package.json` 里的 `homepage` 是占位地址：deb 包元数据和“关于”页的项目主页链接都读取它。发布工作流会自动把它设置为构建所在的 GitHub 仓库地址；本地打包前请改成真实地址。
- 不打包 Claude Agent SDK 自带的平台原生 CLI（约 300 MB），派活使用用户本机的 `claude`。

### CI

- `.github/workflows/ci.yml`：每次 push / PR 在 Ubuntu 上执行 `npm ci` → 安装 Electron 二进制 → 类型检查 → 单元测试 → 构建 → 在 `xvfb-run` 下跑 E2E，并上传截图（失败时额外上传 Playwright trace）。另有一个 macOS（Apple 芯片）任务：同样的类型检查、单元测试、构建和 E2E，再打一个 arm64 的 `.app`，检查它是完整的 ad-hoc 签名（`scripts/verify-mac-app.mjs`）并启动一次（`scripts/smoke-packaged.mjs`）。
- `.github/workflows/release.yml`：版本号取 `package.json` 的 `version`，Release 说明取 `CHANGELOG.md` 中对应的 `## v<版本>` 小节。推送 `release` 分支时，在 macOS / Windows / Linux 上分别打包，然后**直接发布**（非草稿、非预发布）`v<版本>` 的 GitHub Release，附带安装包以及自动更新所需的 `latest*.yml` 和 `*.blockmap`，已安装的应用会据此自动更新。版本号已存在（标签已在远端）或 CHANGELOG 缺少对应小节时直接失败——一个版本号只对应一个构建，绝不覆盖。推送 `v*` 标签（必须等于 `package.json` 的版本）时创建 **草稿** Release；手动运行只打包。发版步骤与 CHANGELOG / 提交信息规则见 [docs/RELEASING.md](docs/RELEASING.md)，各版本改动见 [CHANGELOG.md](CHANGELOG.md)。

### 在容器 / root 环境下运行

Linux 下以 root 运行时 Chromium 要求关闭沙箱，且必须在**命令行**上指定：

```bash
npm run dev -- --noSandbox
ELECTRON_DISABLE_SANDBOX=1 npm start
xvfb-run -a npm run dev -- --noSandbox   # 无显示器
```

E2E 已自动传入 `--no-sandbox`。

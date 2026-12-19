# Agent Office —— 桌面上的 Claude 智能体像素办公室

> 版本：v1 设计稿（架构师：主会话；实现：Opus 子代理；验收：主会话）
> 本文是**唯一的需求与架构依据**。实现者如发现与契约（`src/shared/**`、`src/main/contracts.ts`、`src/renderer/src/engine/api.ts`）冲突，以契约为准，并在交付报告里指出。

---

## 1. 一句话

把你电脑上所有正在运行的 Claude Code 智能体，变成一间**活的像素办公室**：每个会话是一名员工，他们在工位上敲代码、翻资料、跑命令、举手等你授权、干完活去茶水间摸鱼。办公室**只看不碰**：它不启动、不操作、也不替你回答任何会话，授权、回答和继续对话都回到开会话的地方去做；办公室也能缩成一个**透明桌面挂件**常驻桌面角落。

## 2. 目标用户与场景

- 同时开着多个 Claude Code 终端/IDE 会话的开发者，想**一眼看到**谁在忙、谁卡住等我、谁干完了。
- 想要一个**好看、有生命力**的桌面陪伴物，而不是又一个仪表盘。
- 想知道哪个会话在等自己、该回到哪个终端或窗口去处理，而不必挨个翻终端。

## 3. 两种“联动”方式（由浅到深）

| 模式 | 配置 | 数据来源 | 能力 |
|---|---|---|---|
| **自动感知**（默认） | 零配置 | 监听 `~/.claude/projects/**/*.jsonl` 会话记录（含 `<session>/subagents/agent-*.jsonl`） | 识别会话、工具调用、子代理、Todo、Token、标题；“等待授权”靠启发式推断（标记为不确定） |
| **精准模式**（可选） | 设置里一键安装 HTTP Hooks（先预览 diff，自动备份，可一键卸载） | Claude Code `type:"http"` hooks → 本地 `127.0.0.1:<port>/hooks/<token>` | 精确的会话开始/结束、工具前后、Notification（等待授权/等待输入）、Stop、SubagentStart/Stop |

两路数据（加上演示源）统一归一成 `NormalizedEvent`（见 `src/shared/events.ts`），进同一个 `AgentRegistry` 状态机，**按 sessionId 合并**。

0.2.1 及更早的版本还有第三种方式“派活”：办公室通过 Claude Agent SDK 自己启动会话，并在办公室里审批、追加消息、中断和结束。0.3.0 起整个移除，办公室只看不碰；以前派出去的会话就是普通会话（照常从会话记录里看到），设置里只读列出它们，方便到 Claude 里继续。`tests/unit/readOnly.test.ts` 守住这一点：`src/` 不得引入 Agent SDK，只有名单里的文件能启动子进程，IPC 通道不得以派活 / 审批类动词命名。

## 4. 体验设计

### 4.1 主窗口布局

```
┌──────────────────────────────────────────────────────────────────────┐
│ ◉ Agent Office   忙碌 3 · 等你 1 · 空闲 2   今日 1.2M tok   [团队][挂件][⚙]   │  顶栏
├──────────────────────────────────────────────────────┬───────────────┤
│                                                      │ 员工列表（按项目分组）│
│                 像素办公室（Canvas，可拖拽/缩放）          │  ● 小橙  编辑 App.tsx │
│                                                      │  ! 阿蓝  等待授权     │
│                                                      ├───────────────┤
│                                                      │ 详情面板（选中员工）   │
│                                                      │  头像/项目/标题/模型   │
│                                                      │  当前动作 / Todo      │
│                                                      │  时间线 / Token       │
│                                                      │  [打开目录][在终端继续]│
├──────────────────────────────────────────────────────┴───────────────┤
│ 动态条：14:02 小橙 修改了 src/App.tsx · 14:01 阿蓝 需要你授权 Bash …          │
└──────────────────────────────────────────────────────────────────────┘
```

- 点击像素员工 ↔ 选中列表项 ↔ 详情面板，三者联动；双击员工镜头跟随。
- 右侧面板可折叠，办公室全屏。
- 首次启动引导：检测 Claude Code → 介绍三种模式 → 没有活跃会话时提供“演示模式”。

### 4.2 办公室场景（像素风，俯视 3/4 视角）

- 原生分辨率 16px 网格，整数倍放大（`imageSmoothingEnabled=false`），文字（名字、气泡）在屏幕空间用系统字体绘制保证中文清晰。
- **全部美术程序化生成**（像素字符串图 + 调色板换色），不依赖外部素材，**原创风格**：温暖木地板、青橙点缀、夜晚显示器辉光。
- 区域：
  - **入口/电梯**（左侧）：员工上线从这里走进来，下线走出去淡出。
  - **开放工位区**（中央）：≥4 个工位组（pod）× 4 工位 = ≥16 工位；同一项目的员工尽量坐同一组，组上方悬挂项目名牌；对面而坐（上排面朝镜头，下排背对镜头能看到屏幕内容）。
  - **会议室**（右上，玻璃墙）：白板显示当前选中员工/最忙员工的 Todo 列表。
  - **茶水间/休息区**（右下）：咖啡机（冒热气）、饮水机、沙发（3 个位置）、书架、绿植。
  - **机房角**（左下）：机柜 LED 闪烁，运行命令越多闪得越欢。
  - **墙面**：窗户（天空按本地时间变化：清晨/白天/黄昏/夜晚星星）、挂钟显示真实时间、电视屏显示今日统计。
- 超过工位数：多出来的员工抱着笔记本坐在休息区/会议室（不崩、不重叠）。

### 4.3 状态 → 表现映射（核心）

原则：**快速的工具切换只改变工位上的动画/屏幕内容/图标；只有较慢的状态变化才让员工走动**，避免满屋乱跑。

| status / activity | 位置 | 表现 |
|---|---|---|
| working / thinking | 工位 | 托腮，头顶“…”气泡缓动 |
| working / writing（Edit/Write/NotebookEdit） | 工位 | 快速敲键盘，屏幕滚动彩色代码行（绿增红删） |
| working / reading（Read） | 工位 | 屏幕显示文档页、慢速滚动，偶尔点头 |
| working / searching（Grep/Glob/LS/ToolSearch） | 工位 | 屏幕放大镜图标闪动 |
| working / running（Bash/PowerShell 等） | 工位 | 屏幕黑底绿字终端；机房 LED 加速 |
| working / browsing（WebFetch/WebSearch） | 工位 | 屏幕地球仪/网页 |
| working / delegating（Agent/Task） | 工位 | 打电话动画；实习生从电梯进场 |
| working / planning（TodoWrite/Task*/PlanMode） | 工位 | 便利贴冒出 |
| working / tooling（MCP/其他） | 工位 | 齿轮图标 |
| waiting（permission/question/input） | 工位 | 举手，头顶跳动的“!”（不确定时显示“?”），工位台灯黄色闪烁 |
| done（刚完成一轮，约 20s） | 工位 | 站起伸懒腰/小跳一下，头顶 ✓ |
| idle（完成后等待新指令） | 30s 后去茶水间/饮水机，再回工位附近溜达 | 喝咖啡、看手机 |
| resting（空闲 > 5 分钟） | 沙发 | 睡觉 zZ |
| error | 工位 | 冒汗/红色 ✗，持续到下一次活动 |
| offline（超过活跃窗口无活动 / SessionEnd） | 走向电梯 | 淡出消失（列表里保留在“今日下班”分组） |
| 子代理（subagent） | 从电梯走到主管工位旁的小凳/同组空位 | 体型略小、戴工牌；结束时走到主管身边递“报告”纸张再离开 |

新的用户 prompt 到达时：不在工位的员工立刻走回工位（加速）。

### 4.4 员工身份

- `displayName`：由 sessionId 做种子从名字池生成（中文：小橙、阿蓝、豆豆…；英文：Mochi、Pixel…），同一会话永远同名同相貌。
- `avatarSeed` → 发型/发色/肤色/上衣/配饰（眼镜/耳机/帽子），引擎确定性生成；同一项目倾向相近上衣色（团队制服感）。
- 头顶名牌：悬停/选中时显示名字 + 当前动作短语（“正在编辑 App.tsx”）。

### 4.5 桌面挂件（Widget）

- 独立 BrowserWindow：透明、无边框、置顶、不进任务栏、可拖动，默认在屏幕右下角，约 420×220。
- 内容：同一引擎的 `widget` 场景——一块漂浮的“迷你办公室小岛”（木地板平台 + 最多 6 个迷你工位，背景透明），员工、气泡、状态与主窗口一致；角上显示 忙碌/等待 计数徽章。
- 鼠标穿透：透明区域点击穿透到桌面（`setIgnoreMouseEvents(true,{forward:true})`），鼠标移到实体内容上时切回可交互。
- 单击员工 → 打开主窗口并选中；右键菜单：打开主窗口 / 隐藏挂件 / 退出。

### 4.6 托盘、通知、快捷键

- 托盘图标（像素小楼），tooltip 显示计数；菜单列出员工及状态，点击定位；“显示办公室 / 桌面挂件 开关 / 退出”。
- 系统通知只在“确定需要你”时响（v0.3.0，`src/main/shell/notifications.ts` 的 `notifyVerdict` 策略表）：确定在等你授权或在问你问题；登录失效。推测的等待（`?`）、“在等你输入”、别的出错都不通知。完成一轮工作（本轮持续 > 30s）的通知默认关闭，开关保留（已保存的选择不变）。没看的交付永远不是待办：不闪、不挂红点、不催。勿扰期间通知先不响，勿扰结束时汇总一条“勿扰期间：等你 N · 完成 M”（和回来摘要同一份数据，两个都是 0 就不发）。点击通知 → 打开主窗口定位同事。
- 全局快捷键 `CmdOrCtrl+Alt+Shift+O` 显示/隐藏主窗口。
- 可选开机启动（mac/win）。
- 音效（默认关）：WebAudio 合成轻微键盘声、完成叮、等待提示音。

### 4.7 等你的时候

员工在等授权、等回答或等输入时，详情和挂件写明它在等什么、去哪里处理（按会话入口：终端 / Claude 桌面应用 / 编辑器，认不出时只写“在 Claude 里处理”，`ui/lib/handleWhere.ts`），并提供复制 `claude --resume` 命令；“在终端继续”只给在终端里运行的主会话。办公室里没有批准、拒绝、中断、结束按钮，也没有输入框。（0.2.1 及更早的派活对话框已在 0.3.0 移除。）

## 5. 技术架构

### 5.1 技术栈

- **Electron**（最新稳定版）+ **electron-vite** + **TypeScript**（strict）+ **React 19**（仅 UI 外壳）+ **zustand**。
- 办公室引擎：**纯 TS + Canvas 2D**，不依赖 React/Electron，可在浏览器 playground 独立运行。
- 测试：**vitest**（单元）、**Playwright**（引擎 playground 截图 + `_electron` 端到端，容器内用 `xvfb-run`）。
- 打包：**electron-builder**（mac dmg/zip arm64+x64、win nsis+portable、linux AppImage+deb）+ GitHub Actions 三平台构建。
- Claude 联动：只读会话记录和接收 hooks；不依赖 Claude Agent SDK（0.3.0 起移除）。只有两个文件会启动子进程：Claude 命令行探测（`claude --version`，以及读登录 shell 的 PATH）和“在终端继续”打开终端。

### 5.2 进程与模块

```
src/
  shared/                 # 契约（架构师维护）：types / events / ipc / tools / settings
  main/
    index.ts              # 启动编排：settings → core → shell → linkage（脚手架建立，集成阶段维护）
    contracts.ts          # 主进程模块间契约（架构师维护）
    core/        (WP1)    # 数据核心：settings 存储、transcript 扫描/尾随/解析、AgentRegistry 状态机、演示源、回放、数据类 IPC
    linkage/     (WP3)    # Claude 联动：CLI 探测、Hooks 服务器与安装器、本机自检、联动类 IPC
    shell/       (WP3)    # 系统外壳：主窗口/挂件窗口、托盘、通知、快捷键、开机启动、窗口类 IPC
  preload/index.ts (WP0)  # 按 ipc.ts 契约把 OfficeAPI 暴露为 window.office
  renderer/
    index.html / widget.html / playground.html
    src/engine/  (WP2)    # 像素办公室引擎（api.ts 为契约）
    src/ui/      (WP4)    # React 界面
    src/store/   (WP4)
    src/i18n/    (WP4)
```

数据流：

```
 jsonl 文件 ──TranscriptSource──┐
 HTTP hooks ──HookServer────────┼──► NormalizedEvent ──► AgentRegistry（状态机 + tick）
 演示/回放 ──DemoSource─────────┘                         ├─► AgentsUpdate（节流 ≤10Hz）──► 所有窗口
                                                          └─► FeedItem ──► 动态条 / 系统通知 / 托盘
```

### 5.3 Transcript 解析要点（已用 Claude Code 2.1.347 真实文件核对）

- 位置：`<configDir>/projects/<编码后的cwd>/<sessionId>.jsonl`；子代理：`<configDir>/projects/<dir>/<sessionId>/subagents/agent-<agentId>.jsonl`，旁边有 **`agent-<agentId>.meta.json`**（实测字段：`agentType`、`description`、`toolUseId`＝父会话里 `Agent` 工具调用的 tool_use id、`model`）→ 子代理命名与父子关联**以 meta.json 为准**，读不到再退化为按时间配对。子代理 jsonl 每行带 `isSidechain: true`、`agentId`、`sessionId`（=父会话）。configDir 默认 `~/.claude`，并支持 `$CLAUDE_CONFIG_DIR` 与设置里追加多个。
- 每行一个 JSON；`type` 常见：`user`、`assistant`、`attachment`、`ai-title`（`aiTitle`）、`custom-title`、`summary`、`last-prompt`、`system`、`queue-operation`、`tools-used` 等——**未知类型一律忽略，绝不抛错**。（0.3.0）未知类型和无法解析的行只算“看不懂的信号”（heartbeat `signal: 'unknown'`），不算工作中的证据，见 `docs/STATE-TABLE.md`。
- `assistant`：**每个 content block 单独一行**，同一 `message.id` 的多行共享同一个 `usage` → token 统计必须按 `message.id` 去重。block 类型：`thinking`、`text`、`tool_use`（`id/name/input`）。`message.stop_reason`：`tool_use` / `end_turn` / `max_tokens` / null。
- `user`：`message.content` 为字符串（用户 prompt）或数组（`tool_result` 块带 `tool_use_id`、`is_error`；或 `text` 块）。哪些算“你输入的提示”由 `src/main/core/transcript/promptKind.ts` 的 `classifyPrompt` 统一判断（0.3.0，转录和 hook 共用；分类表见 `docs/STATE-TABLE.md` §4）：`isMeta`、命令与命令输出、系统注入、`isCompactSummary`、子代理任务、带 `sourceToolUseID` 或和 `tool_result` 同一条记录的文字、`origin.kind` / `promptSource` 表明非人类来源的都不算；同一条记录的多个文字块合成一条提示；`[Request interrupted by user` 视为本轮中断。
- 通用字段：`sessionId`、`cwd`、`gitBranch`、`version`、`entrypoint`（`cli`/`sdk-ts`/`remote_mobile`…）、`permissionMode`（用户行上，`default`/`acceptEdits`/`plan`/`bypassPermissions`/`auto`…）、`timestamp`（ISO）、`isSidechain`、`agentId`（子代理行）。
- 启动时：只处理 mtime 在 `historyHours` 内的文件；每个文件读**头部 64KB**（cwd/首条 prompt）+ **尾部 512KB**（当前状态/标题），作为 `historical` 事件喂给状态机（不产生通知/动态）；之后按偏移量增量读取新追加内容（处理半行）。活跃会话可在后台低优先级全量扫描以补全 token 统计（文件 < 50MB）。
- 文件发现：轮询（1s 统计近期活跃文件大小，10s 全量重扫目录）——跨平台最稳；可叠加 `fs.watch` 加速。
- **等待授权启发式**（无 hooks 时）：最后一个事件是 `tool.start`（Bash/Edit/Write/MultiEdit/NotebookEdit/WebFetch/WebSearch/mcp__*），8s 内无 `tool.end` 且文件无增长，且 `permissionMode` 不是 `bypassPermissions`/`dontAsk` → `waiting{reason:'permission', certain:false}`；之后有内容的新事件或“往前走”的信号清除（0.3.0 起，只说明“还活着”的无内容增长不清除，见 `docs/STATE-TABLE.md` 的 `alive` 行）。

### 5.4 AgentRegistry 状态机

- 输入：`NormalizedEvent`（按 `ref` 定位员工，不存在则创建）+ 周期 `tick(now)`（1s）。
- 输出：`AgentSnapshot[]` 变化（upsert/remove）+ `FeedItem` + `TimelineEntry`（每员工环形缓冲 300 条）。
- 计时阈值（来自设置）：`doneHoldSeconds=20` → idle；`restingAfterMinutes=5` → resting；`activeWindowMinutes=30` → offline；`historyHours=24` 后从列表移除。
- `historical` 事件只重建状态，不发 Feed/通知；载入完成后按“最后事件时间”套用计时阈值（例如 2 小时前结束的会话直接是 offline）。
- 子代理：`kind:'subagent'`，`parentId` 指向主会话员工；主会话员工的 `Agent`/`Task` 工具 `input.description`/`subagent_type` 用于给子代理命名（按时间先后与未匹配的子代理文件配对，配不上就用默认名）。子代理文件长时间无增长 → offline（离场）。
- 同一会话多来源：hook/sdk 的事件优先级高于 transcript 推断（例如 hook 给出的 waiting 是 certain）。
- （0.3.0）代码分层，都在 `src/main/core/model/`，新功能加在外层，不往状态机里塞：
  1. **信号进门** `intake.ts`：校验事件、标记“正在发生 / 回放历史”、乱序窗口与去重规则（`docs/STATE-TABLE.md` §5）；
  2. **每个会话的状态** `machine/`：严格按 `docs/STATE-TABLE.md` 的决策表，按关注点拆成几个小文件（`store` → `status` → `work` → `waits` → `tools` → `turns` → `lifecycle` → `index`）；
  3. **协作记录** `collab.ts`：你和每位同事之间发生过什么（交给他、来找你、点了头、拿给你看……），只在这里生成，所有窗口只通过 `collabView` 读，见 [`docs/COLLAB.md`](COLLAB.md)；
  4. **画面数据** `view.ts`：快照、统计、给员工档案的在场信息；`registry.ts` 只是对外的入口。
- （0.3.0）来源接缝：Claude Code 特有的东西（配置目录与转录文件位置、hook 名称、提示来源字段）都在 `SessionSource` 后面（`src/main/core/sources/`，hook 这一路由 `src/main/linkage/hooks` 接收、用同一套分类映射）；状态核心只吃 `NormalizedEvent`，需要知道的几个工具名和权限模式由来源的 `SourceDialect` 告诉它，状态机里不写任何工具名（`tests/unit/core/sessionSource.test.ts` 检查）。只改结构，目前只有这一个来源。

### 5.5 安全

- BrowserWindow：`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`；preload 只暴露 `window.office`（OfficeAPI）；渲染进程设置严格 CSP。
- 所有 IPC 入参在主进程校验（类型、长度、路径存在性）。
- Hook 服务器只监听 `127.0.0.1`，URL 路径含随机 token；请求体上限 1MB；只接受 POST JSON。
- 修改 `~/.claude/settings.json` 前：生成预览 diff 给用户确认 → 备份为 `<userData>/hooks-backups/settings.json.agent-office.bak.<时间戳>`（保留 10 份；v0.3.0 起不再放在用户文件旁边）→ 原子写入（临时文件 + rename；`settings.json` 是符号链接时写到链接目标旁边再 rename 到目标上，链接保持不变）→ 只增删带本应用标记 URL 的 hook 条目，绝不动其他配置。
- 不收集、不上传任何数据；不在日志中打印 prompt 全文以外的敏感信息（API key 等永不落盘到日志）。

### 5.6 性能预算

- （v0.3.0）**按需出帧**（`engine/loop/scheduler.ts`，纯逻辑有单测）：只有画面会变时才画。主窗口、挂件、副屏看板用同一个调度器。
  - 有人走动、淡入淡出、门在开关、镜头在移动：按动作上限出帧——主窗口 30fps、挂件 15fps、看板 20fps（减少动态效果时 20 / 10 / 15fps）。
  - 只有原地动画（有人在工作时的打字、屏幕、机柜灯和房间里的装饰，气泡淡出）：按**环境动画上限**出帧——主窗口 12fps、挂件 8fps（不超过动作上限）。
  - 可能持续一整天的两种状态——长时间等待（需要我超过 2 分钟）和打盹（休息的人在沙发上睡着，头顶 “zZ”）：脉冲圈、小人本身、`!` / `?` 的上下摆动、出错时的汗滴和升起的 “zZ”，一起按一个全场共用的**慢步时钟**换帧——主窗口每 250 ms 一步（一次脉冲 8 步），挂件每 500 ms 一步（4 步）。所以画面里只有这些在动时，主窗口最多 4fps、挂件最多 2fps，等的人、睡的人再多也一样（`render/scene.ts` 的 `SLOW_STEP_MS`）。减少动态效果时脉冲圈和 “zZ” 静止显示，不为它们出帧。
  - 其余情况（空办公室、所有人都闲着）画面静止：不出帧。呼吸、眨眼、头顶标记、轮播的字幕、“42 秒 / 已 6 分钟”这类文字、下一分钟的天色，各自声明下一次变化的时间，到点才画一帧（两帧间隔不小于环境上限）。静止时房间自己的动画（绿植、风扇、窗外、屏保、机柜灯）停在当前帧，有人走动或工作时再继续。
  - 静止时循环仍然至少每秒醒一次推进仿真（不画），所以“自己决定起身”的人最多晚 1 秒出现，不会跳格。
  - 外部变化（员工状态、设置、选中、指针、尺寸、重新显示）在下一帧画出：静止时立刻画，刚画过一帧时最多等一个动作帧间隔（连续的更新会合并，不会丢）。
  - 窗口隐藏/最小化：不出帧，也不唤醒。挂件窗口为了透明置顶关闭了后台节流，这会让页面在窗口隐藏后仍自认为“可见”；所以挂件窗口一隐藏就重新打开节流（页面随即收到“已隐藏”，引擎停帧），再显示时关闭。看板窗口也一样：它以不抢焦点的方式显示、一直不获得焦点，开着节流时浏览器内核可能把它当成后台或被遮挡的页面（macOS 按窗口的遮挡状态），按需出帧的循环就可能连第一帧都不画；所以看板显示时关闭节流，被隐藏（例如整个应用被隐藏）时重新打开。
  - E2E 模式下 `debugState()` 给出 `frames`（已画帧数）、`ticks`（循环醒来次数）、`tier`（motion / ambient / rest / hidden）和 `wakes`（各原因的帧数），供测试断言“T 秒内 N 帧”。长时间运行检查见 `docs/SOAK.md`。
- 无动画变化时 CPU 占用 < 3%。
- 状态推送节流 ≤10Hz，增量 upsert；时间线按需拉取。
- 静态图层（地板/墙/家具）离屏缓存；角色图集按外观缓存。（v0.3.0）角色的每一帧存成位图（ImageBitmap），不是 canvas 元素：Chromium 里一个带 2D 上下文的小 canvas 约占 23 KB 渲染进程内存，同样大小的位图约 4 KB。每个会话和子代理都有自己的外观，一天下来外观会越来越多，所以只保留最近画过的 128 套（办公室最多同时容纳 73 人），更早离开的外观再出现时重新生成。

## 6. 工作包与验收标准

> 下表是 v1 的历史记录。WP3、WP4 里的派活、多轮、审批、中断和角色预设已在 0.3.0 移除（见 §3）。

| WP | 内容 | 验收 |
|---|---|---|
| WP0 脚手架 | electron-vite+React+TS、vitest、playwright、electron-builder；依赖一次性装齐；preload 按契约完整实现；main/index.ts 启动编排与各模块桩 | `npm run typecheck && npm test && npm run build` 全绿；`xvfb-run` 启动截图非白屏 |
| WP1 数据核心 | settings 存储、transcript 源、解析器、Registry、演示源、回放脚本、数据 IPC | 解析器/状态机单测（真实脱敏 fixture + 合成 fixture），覆盖：token 去重、子代理、标题、中断、等待启发式、historical 不发通知 |
| WP2 引擎 | 程序化像素美术、地图、寻路、导演（状态→行为）、渲染、相机、气泡、昼夜、挂件场景、playground | playground 中各状态截图逐一评审；16+ 员工不重叠；隐藏时暂停 |
| WP3 联动+外壳 | CLI 探测、SDK 派活/多轮/审批/中断、角色预设、Hook 服务器与安装器（预览/备份/卸载）、窗口/挂件/托盘/通知/快捷键 | 运行器用注入的假 `query` 单测审批流；安装器对临时 settings.json 单测幂等与卸载；挂件窗口透明截图 |
| WP4 UI | 顶栏、列表、详情、派活、审批、设置、Hooks 引导、动态条、首启引导、i18n（zh-CN 默认/en）、挂件 UI | 用 mock OfficeAPI 在浏览器下截图评审；全部文案走 i18n |
| WP5 集成 | 端到端：临时 `CLAUDE_CONFIG_DIR` + 实时追加 fixture → 员工出现/切换状态/离场；打包；CI；README | E2E 绿；Linux AppImage 产出；mac/win 产物尽力；README 中文图文 |

## 7. 非目标（v1 不做）

- 代替终端审批 CLI 会话的权限请求。PermissionRequest hook 只以异步命令方式安装（Claude Code 不等它、不读它的输出，只用来知道“需要一个授权决定了”：别的 hook 或规则可能直接放行而不弹框，所以只算猜测（“?”），弹框时由 Notification `permission_prompt` 确认）；HTTP 方式是同步的，不装。
- 启动、操作或回答任何会话（0.3.0 起，办公室只看不碰）。
- 云端同步、多人共享办公室。
- 编辑 Claude Code 的其他配置。

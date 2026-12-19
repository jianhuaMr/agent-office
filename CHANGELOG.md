# 更新日志

本文件记录 Agent Office 每个版本改了什么、为什么改，最新的版本在最上面。GitHub Releases 页面的说明文字取自这里。写法与发版规则见 [docs/RELEASING.md](docs/RELEASING.md)。

## 开发中（下一个版本）

这一节随开发逐步补充，发版时并入正式的版本小节。

### 开发记录
- `4303fde` [v0.3.0] Add a packaged-app smoke script (scripts/smoke-packaged.mjs)
  - 为什么：端到端测试只用开发环境启动应用，没有任何检查能说明打包后的应用（asar、包结构、签名状态、沙盒）真的能启动。
- `8e171b7` [v0.3.0] Run typecheck, unit, E2E and a packaged-app smoke test on macOS in CI
  - 为什么：macOS 安装包一直在发布，但应用从未在 macOS 上运行过；CI 只在 Linux 上跑端到端测试。
- `14e213a` [v0.3.0] CHANGELOG: open the in-development section and record the first two commits
- `6e9b88b` [v0.3.0] Narrow window: let a double-click on a person follow them
  - 为什么：窄窗口里第一下点击就弹出抽屉和遮罩，第二下点不到办公室，双击跟随失效。
- `075c8f7` [v0.3.0] Shrink the main window into its display when it no longer fits
  - 为什么：保存的窗口尺寸比它落到的显示器还大时（例如换到一块小屏），窗口会有一部分在屏幕外。
- `b0abf46` [v0.3.0] E2E: assert against the window size the app really gets; reach the roster as the UI offers it
  - 为什么：macOS 不允许窗口大于屏幕；小屏上窗口不到 1100 px 宽，同事列表收进抽屉，原来的测试假定屏幕总是够大。
- `5aa847b` [v0.3.0] macOS CI: print display facts and failed tests' page snapshots to the log
  - 为什么：失败时的截图和追踪文件不一定取得到，日志需要自带足够的诊断信息。
- `6b1cc90` [v0.3.0] CHANGELOG: record the small-display fixes and the macOS CI diagnostics
- `ec9dbfa` [v0.3.0] Set an explicit macOS application menu (Cmd+W closes only the main window)
  - 为什么：没有自己的菜单时用的是 Electron 默认菜单：打包版里能刷新页面、打开开发者工具，⌘W 会关掉当前键盘焦点所在的任何窗口（包括桌面挂件）。
- `a922e44` [v0.3.0] Widget: first click counts on macOS, drag follows the cursor across displays, no zoom
  - 为什么：macOS 上对非活动窗口的第一次点击默认只激活窗口；拖动时又被限制在当前显示器内，挂件无法拖到另一块屏幕。
- `e75ebb8` [v0.3.0] Turn the widget setting off when its window is closed outside the app
  - 为什么：挂件窗口被系统关闭后，设置里仍显示“已开启”，与实际不符。
- `19b1793` [v0.3.0] macOS: bring the office to the front on show; leave full screen before hiding
  - 为什么：从其他应用里点托盘或按快捷键时，窗口可能出现在当前应用后面；全屏状态下直接隐藏会留下一块空的桌面空间。
- `bae7690` [v0.3.0] macOS: closing the main window hides it instead of destroying it
  - 为什么：关闭即销毁会丢掉视图状态，再次打开要重新加载。
- `3ecc84e` [v0.3.0] Start quietly at login: main window hidden, tray and widget only
  - 为什么：开机自启时弹出主窗口，与“放着不用管”的用法相悖。
- `7236e0a` [v0.3.0] Away digest: a system sleep that starts before 5 min of idle counts as away
  - 为什么：合盖睡眠时计时器停止，空闲不足 5 分钟就睡眠的离开不会被记为离开。
- `29984a6` [v0.3.0] macOS log out / shut down: never hold the quit, flush settings synchronously
  - 为什么：异步的退出流程会拦住系统的注销或关机。
- `84544ba` [v0.3.0] Log notifications the OS did not show
  - 为什么：未签名或本机签名的应用在 macOS 上可能发不出通知，失败此前不留任何记录。
- `1e3993d` [v0.3.0] Widget: close the quick card when the pointer leaves an unfocused widget
  - 为什么：挂件从未成为键盘焦点窗口时不会收到失焦事件，卡片会一直开着。
- `859dc4a` [v0.3.0] CHANGELOG: record the macOS shell fixes
- `27bac9e` [v0.3.0] Count the macOS real temp paths (/private/var/folders/…, /private/var/tmp) as temporary folders
  - 为什么：macOS 的临时目录是符号链接，会话报告的是 /private/var/folders/… 形式，原来的判断认不出来。
- `9ba0ae0` [v0.3.0] Recognise a temporary folder before walking up for .git
  - 为什么：先往上找 .git 会无谓地访问受系统保护的文件夹（桌面、下载等）。
- `9e13c6c` [v0.3.0] Treat a .git probe that is denied or times out as "unknown", never as "no repo"
  - 为什么：系统弹出文件夹访问授权时调用会一直等待；把超时当成“没有仓库”会让项目被归错部门，而且错的结果会被保存。
- `20e4327` [v0.3.0] Delivery checks: a refused or unanswered stat is "could not be checked", never "not there"
  - 为什么：没有权限检查不等于文件不存在；两个卡住的检查还会占满名额，拖住之后所有的核实。
- `ffd8b0b` [v0.3.0] Make the Claude Code lookup reliable for an app started from Finder / the Dock
  - 为什么：从访达或程序坞启动的应用只有最小的 PATH；探测登录 shell 时不关闭输入可能挂住，也不支持 fish。
- `f83f6f3` [v0.3.0] Follow the CLAUDE_CONFIG_DIR of the user's login shell on macOS without blocking startup
  - 为什么：图形界面启动的应用读不到 shell 配置里导出的 CLAUDE_CONFIG_DIR，会盯着错误的目录。
- `3ffe542` [v0.3.0] Keep the hook server on the port the installed hooks use; never save a moved port
  - 为什么：端口被占用时服务换了端口并把新端口存进设置，已安装的 hooks 仍指向旧端口，重启也恢复不了。
- `f3b4458` [v0.3.0] macOS "continue in terminal": open a private .command script in Terminal instead of AppleScript
  - 为什么：AppleScript 需要“自动化”授权，授权框还开着时就报告成功；恢复命令用的是裸的 claude，可能解析到别的安装。
- `d49d6ab` [v0.3.0] Ad-hoc sign the whole macOS app bundle (identity "-"), no notarization
  - 为什么：此前整个应用包没有签名（只有 Electron 主程序自带的链接器签名），从浏览器下载后会被 macOS 判为“已损坏”。
- `4c55a36` [v0.3.0] Fail CI and the release workflow when a macOS app is not ad-hoc signed or does not start
  - 为什么：签名状态和能否启动此前只打印、不断言。
- `6424095` [v0.3.0] macOS Info.plist: purpose strings for folder and Terminal access, minimum macOS 13
  - 为什么：访问文稿、桌面、下载等文件夹时系统会弹授权框，没有用途说明时用户看不到应用为什么需要访问。
- `45aef13` [v0.3.0] macOS app icon from a 1024 px source, so the .icns has a 512@2x image
  - 为什么：512 px 的图标生成的 .icns 没有 512@2x 这一档，Retina 屏上会被放大发糊。
- `3bc2726` [v0.3.0] Trial builds can carry the coming version (preview_base), e.g. 0.3.0-preview.N
  - 为什么：这个分支是下一个次版本，试用包按“下一个补丁版本”编号会与实际不符。
- `6ae9bde` [v0.3.0] macOS trial builds: one universal dmg in its own artifact, nothing to choose
  - 为什么：试用时不必先弄清芯片类型再选安装包。
- `1d93b3b` [v0.3.0] README: macOS first-run steps for current macOS (Open Anyway, xattr)
  - 为什么：macOS 15 起，未公证的应用不能再用“右键 → 打开”放行。
- `8089a2e` [v0.3.0] CHANGELOG: record the macOS linkage and packaging commits
- `c2679db` [v0.3.0] Add engine options for a read-only, whole-pixel office view
  - 为什么：没人操作的画面不需要悬停和缩放，也不能选中或确认任何东西；小屏上按整数倍放大才能保持像素清晰。
- `dd19f66` [v0.3.0] Add board mode's main-process side: display choice, state machine, window, tray item
  - 为什么：第二块显示器（例如当副屏用的平板）会频繁断开和重连：显示器消失时不该关掉这个模式，而是等它回来；也绝不猜哪一块是之前选的那块。
- `a6cb7dc` [v0.3.0] Add the board page: whole-pixel layout, read-only strip, settings section
  - 为什么：副屏通常不接受点击、从远处看：需要一个没有任何控件、只读、不显示累计数字的状态板。
- `9d2248d` [v0.3.0] Document board mode (README section, docs/BOARD.md)
  - 为什么：用户需要知道怎么开、怎么退出；实现者需要知道规则和排查时看哪几行日志。
- `887af6d` [v0.3.0] Hiding the office with the shortcut never hides the board window
  - 为什么：macOS 上按快捷键隐藏整个应用时会把副屏上的画面一起藏掉。
- `5f61ee9` [v0.3.0] CHANGELOG: record board mode
- `aa4cd6a` [v0.3.0] Persist the "check for updates automatically" switch; guard the settings allow-list
  - 为什么：这个开关不在主进程的设置键白名单里，关掉它会被当成未知键拒绝，重启后又变回打开；新增的测试让以后漏登记的设置键直接测试失败。
- `6bf5968` [v0.3.0] Demo mode off by default; migrate the old 'auto' once; label demo people everywhere
  - 为什么：办公室承诺画面上的都是真的：没有会话时自动演出虚构的同事（包括“等你授权”和通知）是假状态。演示改为明确选择，并且处处标明。
- `9ddd137` [v0.3.0] Count hook requests by event name and refusal reason, kept for 7 days
  - 为什么：精准模式没有信号时，无法区分“没装好”和“只是没人干活”；只记事件名、拒绝原因、来源入口和次数，不记正文、路径和会话 id。
- `a1b80c7` [v0.3.0] Add the read-only diagnostics:selfCheck request
  - 为什么：某个入口的会话没出现时，以前只能手工翻日志和配置；现在一次只读请求汇总这台电脑上办公室看得见什么。
- `caf3f8b` [v0.3.0] Show a "what the office can see on this computer" self-check in Settings
  - 为什么：自检结果要让人读得懂、能复制给别人；复制的文本只含数量和入口名，不含路径、会话内容和机器信息。
- `54b6f64` [v0.3.0] CHANGELOG: record the self-check, hook counters and demo-mode default
- `3c068a0` [v0.3.0] Write "continue in terminal" scripts under userData and cd again after the rc files
  - 为什么：文件写入只能发生在应用自己的数据目录里（实现者守则第 7 条）；脚本以前写在系统临时目录，应用很快退出时会留下。另外用户的 shell 启动文件如果切换了目录，会话会在错误的文件夹里恢复。
- `2f8be6d` [v0.3.0] Run dispatched sessions with the config dir hooks and watching use
  - 为什么：从访达启动时应用后来才得知登录 shell 里的 CLAUDE_CONFIG_DIR：钩子和监视用了它，办公室启动的会话却没用，两边对不上。
- `51159e3` [v0.3.0] Stamp schemaVersion in settings written by flushSync
  - 为什么：关机路径写出的设置文件没有版本号，下次启动会把迁移再跑一遍，把用户后来的选择改回去。
- `3a5bbbc` [v0.3.0] Make the self-check scan drop old files at its bound and share it between dirs
  - 为什么：会话文件很多时，扫描上限按目录顺序截断，可能恰好漏掉今天的会话，灯却显示“还没有数据”；第二个目录也会被饿死。
- `9343cf6` [v0.3.0] Keep the self-check live-signal light off green without hooks or server
  - 为什么：精准模式已卸载、本机服务已停时，灯不能因为一天内收到过事件就显示绿色。
- `55ce610` [v0.3.0] Find and remove hooks left in ~/.claude after the primary config dir moved
  - 为什么：主配置目录换了之后，早先装在 ~/.claude 里的钩子应用就看不见、也卸不掉了：改过用户的设置必须能原样撤销。
- `711c7e5` [v0.3.0] Drop the obsolete Apple Events purpose string and the Terminal prompt from the docs
  - 为什么：“在终端继续”不再发送 Apple 事件，这条权限说明已无对应行为，文档里说会弹出的授权提示也不会出现。
- `0b03eb0` [v0.3.0] Refresh the tray menu on every display change, also while board mode is off
  - 为什么：应用启动后才接上第二块显示器时，托盘里的副屏开关一直是灰的，这是最常见的用法。
- `bf649f1` [v0.3.0] Put the widget back when it is dropped on the board's display
  - 为什么：挂件拖到副屏所在的显示器后先盖在画面上，下一次显示器变化时又被藏起来，找不回来。
- `9e85125` [v0.3.0] Do not show a hidden main window when the board moves it off its display
  - 为什么：对隐藏的窗口调用最大化会把它显示出来：副屏模式不应打断正在做的事。
- `ec2c7a6` [v0.3.0] Show the board window where it is wanted now, not where it was opened
  - 为什么：页面加载完成前如果目标位置变了，窗口会跳回打开时的位置，而状态显示的是新位置。
- `91147a7` [v0.3.0] Leave board mode on Cmd+W when the board window has the focus
  - 为什么：文档写了 ⌘W 可以退出副屏模式，但 macOS 应用菜单接管了这个快捷键，只对主窗口生效。
- `cd7ab65` [v0.3.0] Make "automatic" in the board's display picker ignore the saved display
  - 为什么：明确选“自动”时仍然沿用上次保存的显示器（可能是主屏），和选项的字面意思不符。
- `934275b` [v0.3.0] Only show the widget again when the board is what hid it
  - 为什么：应用被系统隐藏后，任何一次显示器变化都会把挂件自己叫出来。
- `6c9ab8c` [v0.3.0] Wait for the displays to settle before shrinking the main window
  - 为什么：唤醒或接入显示器的瞬间，工作区会短暂变小；立刻收缩窗口并保存，会让窗口永久变小。
- `a55aba4` [v0.3.0] Keep board mode on when the system log off or an update restart closes its window
  - 为什么：系统注销或更新重启时窗口先被关闭，会被误当成用户主动退出副屏模式。
- `b1a99b4` [v0.3.0] Mark demo people as demo on the board
  - 为什么：副屏是唯一一处把演示人物当成真实“等你处理”显示而不加标注的地方。
- `01f81ca` [v0.3.0] CHANGELOG: record the fixes made after the review of the macOS and board work
- `da7f91a` [v0.3.0] Run the resume-command shell test with a no-op program that exists on macOS
  - 为什么：测试里用作“之后留下的 shell”的空程序在 macOS 上路径不同，导致 macOS 上这四项测试失败；断言没有变。
- `9bf12e4` [v0.3.0] CHANGELOG: record the macOS test fix
- `149e962` [v0.3.0] Apply the deferred main-window move also after app hide or minimize, and drop it when stale
  - 为什么：窗口是否“看不见”必须在让它重新可见之前判断，否则整个应用被隐藏或窗口最小化时，记下的挪动会被丢掉，主窗口回来时盖在副屏上。
- `a5de329` [v0.3.0] Make the board display select show where the board is or will go
  - 为什么：副屏关着时下拉框总显示“自动”，实际却用上次保存的屏幕；再选一次“自动”不产生变化事件，什么也不会发生。
- `534f526` [v0.3.0] On quit, delete only "continue in terminal" scripts older than 30 seconds
  - 为什么：终端要先读完 shell 启动文件才执行脚本；点了“在终端继续”马上退出应用时，脚本已经被删掉。
- `9a83159` [v0.3.0] Tell a cut-short transcript walk apart from the head-read cap in the self-check
  - 为什么：只是读文件头的上限到了、而 24 小时内的结果其实完整时，自检不该显示“可能漏数”。
- `586984e` [v0.3.0] Name the other settings files with office hooks in the precise-mode tab and the preview
  - 为什么：状态显示“只装了一部分”，卸载还会改另一个文件，界面上却没写是哪个文件。
- `0a28b47` [v0.3.0] CHANGELOG: record the second round of review fixes
- `8790361` [v0.3.0] BOARD.md: state when a deferred main-window move is applied and when it is dropped
  - 为什么：文档写的行为比代码实际做到的多：整个应用被隐藏后用程序坞或 Cmd+Tab 回来时，这次挪动会作废。文档改为如实写明并列为已知限制。
- `c016569` [v0.3.0] CHANGELOG: record the board documentation correction
- `8e7519f` [v0.3.0] Check the wrong-token answer for a large body without racing the connection close
  - 为什么：服务器只看请求头就拒绝并关闭连接，客户端还在写大请求体时可能先收到连接重置；这项测试在 macOS 上因此偶发失败。改为只发请求头再读状态码，期望值不变。
- `6e22d81` [v0.3.0] CHANGELOG: record the hook server test fix
- `8e6c5e2` [v0.3.0] Staff file: count damaged entries and log how many were left out
  - 为什么：同事档案里有个别条目损坏时，以前悄悄丢掉、不留痕迹；现在记一行数量（不含内容和完整路径），也为“只有完全完好的文件才进备份”提供判断依据。
- `374152f` [v0.3.0] Staff store: fsync before rename; remove temp files a crash left behind
  - 为什么：临时文件没落盘就改名，断电时可能留下半截文件；上次崩溃留下的临时文件也没人清理。
- `5aaa044` [v0.3.0] Staff store: rolling backups; restore a damaged staff.json from the newest valid one
  - 为什么：档案文件一旦损坏就被整个重置，名字、装扮、座位全部丢失。现在保留最近几份完好的副本，损坏时从最新的一份恢复，损坏的文件留作排查。
- `acbdbc1` [v0.3.0] Test staff.json compatibility with 0.2.1 in both directions
  - 为什么：升级后要能原样读出 0.2.1 的档案，新版写出的档案退回 0.2.1 也要能读；用合成数据和冻结的旧读取逻辑锁住这一点。
- `5c56a31` [v0.3.0] CHANGELOG: record the staff file safety work
  - 为什么：开发记录要覆盖每个提交。
- `a551e83` [v0.3.0] Remove the dispatch, follow-up, interrupt, end and approval UI
  - 为什么：办公室改为只看不碰：它不再替人发起、追加、中断、结束会话，也不在办公室里审批；这些都回到 Claude 里做，办公室只如实呈现。
- `8d7241a` [v0.3.0] Remove the SDK runner, the dispatch IPC and the approval contract
  - 为什么：界面去掉之后，后台启动和操控会话的代码、通道与类型已无人使用，留着只会增加出错和误用的可能。
- `5e7c7ea` [v0.3.0] List sessions an earlier version started, read-only, in Settings
  - 为什么：旧版本从办公室派出的会话不能凭空消失；在设置里只读列出，并给出在 Claude 里继续的命令。
- `0b38e6d` [v0.3.0] Drop the dispatch settings with a settings migration
  - 为什么：派活相关设置已无意义；用一次迁移删除，旧设置文件照常读取，退回旧版本也能正常打开。
- `02a0fa8` [v0.3.0] Remove the dependencies only dispatching needed
  - 为什么：这些依赖只为派活服务，去掉后安装包更小，需要跟进的第三方代码也更少。
- `5a4afb5` [v0.3.0] Add a guard test that keeps the office read-only
  - 为什么：用测试锁住“只看不碰”：以后任何改动若重新引入操控会话的依赖、进程或通道，测试会直接失败。
- `721993e` [v0.3.0] Rewrite the docs for an office that only shows sessions
  - 为什么：文档要和产品一致，不能再描述已经去掉的派活功能。
- `64540de` [v0.3.0] CHANGELOG: record the removal of dispatching
  - 为什么：开发记录要覆盖每个提交。
- `d2b310a` [v0.3.0] Paint office, widget and board frames only when something changed
  - 为什么：以前不管有没有变化都按固定帧率一直重画，整天挂着会白白耗电、占 CPU；现在只在有变化或动画需要时才画，同样负载下 CPU 和帧数约减半。
- `164a62b` [v0.3.0] Turn background throttling back on while the widget window is hidden
  - 为什么：挂件窗口为了保持流畅关掉了后台节流，结果隐藏后仍以每秒约 60 次继续重画；隐藏时恢复节流就不再白画。
- `e0c3292` [v0.3.0] Add a soak script that runs the built app for hours and checks memory, CPU and frames
  - 为什么：要能整天开着用，就得有办法长时间运行并检查内存、CPU 和帧率是否越跑越高；这个脚本给出可重复的检查和明确的上限。
- `aedb26c` [v0.3.0] Drop the removed capabilities field from the scene activity test
  - 为什么：这个测试写在去掉派活之前，两边合到一起后类型检查失败。
- `c102bbe` [v0.3.0] CHANGELOG: record on-demand frames and the soak script
  - 为什么：开发记录要覆盖每个提交。
- `c03b01a` [v0.3.0] CHANGELOG: remove duplicated dispatch-removal entries
  - 为什么：开发记录里每个提交只应出现一次。
- `290179f` [v0.3.0] Keep the board window unthrottled while shown so it paints without focus
  - 为什么：副屏整天放在第二块屏幕上、从不被点中；改为按需重画后，macOS 上它在后台被当成不可见而一帧不画。显示时关闭后台节流、隐藏时恢复，副屏就能及时画出每次变化，隐藏后也不白画。
- `6c18750` [v0.3.0] CHANGELOG: record the board throttling fix
  - 为什么：开发记录要覆盖每个提交。
- `18826b8` [v0.3.0] Keep a redacted local log file and open its folder from the self-check
  - 为什么：出问题时以前无据可查；现在在本机留一份有大小上限的日志，只记事件类型和错误类型，不记对话内容、用户名或完整路径，并能从自检里直接打开。
- `7428ce3` [v0.3.0] Reload crashed or hung windows with backoff, then show a fallback page
  - 为什么：窗口崩溃或卡死后会一直白着；现在自动重开，连续失败时显示一页白话说明和“重新打开”，不会出现空白窗口。
- `6a2efcb` [v0.3.0] Catch render errors at each window root with a retry panel
  - 为什么：界面某处出错会让整个窗口空白；现在只显示一个带“重试”的小面板，其他窗口不受影响。
- `805d2eb` [v0.3.0] Start in parts: a failing startup step degrades instead of stopping the app
  - 为什么：启动时任何一步失败都会让整个应用起不来；现在各步互不拖累，失败的一步在自检里用一句白话说明。
- `ae5986e` [v0.3.0] Ignore reload and DevTools shortcuts in packaged builds
  - 为什么：误按刷新快捷键会让窗口重载、丢掉当前视图；正式包里这些开发用快捷键不再生效。
- `8aa1c88` [v0.3.0] Flush the staff directory and acknowledgements synchronously on quit
  - 为什么：快速退出时最后一秒的档案和已读改动可能没写进文件；退出时同步写盘，确认文件也改为原子写入。
- `03ad59f` [v0.3.0] Clear a startup issue from the self-check once that part works again
  - 为什么：自检显示的内容必须属实：某部分恢复后，不应继续显示它启动失败。
- `33efb7a` [v0.3.0] Match blocked reload / DevTools letters by the typed key, not only the physical code
  - 为什么：只按物理键位判断，在其他键盘布局下会拦错键或漏拦；改为同时看实际输入的字母。
- `b2689aa` [v0.3.0] Shorten absolute paths with spaces in log lines
  - 为什么：含空格的路径以前只截掉了前半段，后面的文件夹名会留在日志里；现在整段缩短。
- `0437021` [v0.3.0] Classify prompt sources and signal kinds before they reach the registry
  - 为什么：工具结果、系统注入、子代理和压缩摘要等也会被当成“你发了话”；现在只有人亲手输入的话才算。
- `a8e0a47` [v0.3.0] Follow one state decision table, whatever order signals arrive in
  - 为什么：同一组信号先后顺序不同时，办公室显示的状态也不同；现在按一张决策表处理，乱序到达也得到相同结果，拒绝和中断不再算出错。
- `cd5f016` [v0.3.0] Test that every surface reads the same derived state
  - 为什么：主窗口、挂件、托盘和副屏必须说同一件事；用测试锁住它们读的是同一份状态。
- `442b537` [v0.3.0] Treat a tool stopped with Esc as no error when hooks report it first
  - 为什么：按 Esc 停下工具本来不是出错，但在精准模式下仍会记一次错误。
- `865504d` [v0.3.0] Let a running tool's progress records clear a guessed permission wait
  - 为什么：长时间运行的自动放行命令会一直显示“可能在等你”；它的进度输出说明它在运行，应当清除这个猜测。
- `9e56f62` [v0.3.0] Leave IDE and harness context blocks out of a typed prompt
  - 为什么：在编辑器里使用时，最近一句话和标题显示成了编辑器附带的上下文标签，而不是人输入的话。
- `2d7e562` [v0.3.0] Treat a prompt from an unrecognised source as an unreadable signal
  - 为什么：来源不明的信号不能当作“在工作”的证据，否则会让人误以为会话还活着；与决策表保持一致。
- `97a919e` [v0.3.0] Compare the widget's and the notifier's output with the shared state
  - 为什么：原来的测试只检查了源码，没有真正比较挂件和通知的输出。
- `00e61cb` [v0.3.0] Precise mode: edit settings.json in place, touching only our entries
  - 为什么：修改 Claude 设置文件时只能动办公室自己写的条目，用户的其他内容必须一个字节都不变。
- `1f5164e` [v0.3.0] Precise mode: install StopFailure, PermissionDenied and PermissionRequest; offer the update
  - 为什么：要准确区分出错、被拒绝和等授权，需要这三个只读钩子；已安装的用户只会看到“有更新可用”和改动预览，不会被悄悄改写。
- `9bd5426` [v0.3.0] Precise mode: one-click "修复" points our entries at the moved port
  - 为什么：端口变化后以前只能卸载再重装；现在预览后一键改到新端口。
- `b4c58a9` [v0.3.0] Precise mode: the hook command gives up within a second when nothing listens
  - 为什么：办公室没在运行或已卸载时，钩子命令不能拖慢 Claude，也不能输出任何内容。
- `dc59caa` [v0.3.0] Precise mode: "彻底移除" deletes every entry we ever wrote, after a preview
  - 为什么：要能干净地移除办公室写过的所有条目，包括旧格式和其他位置的设置文件，并且先给预览。
- `60d40a0` [v0.3.0] Top bar: one signal light — precise, estimating or not connected
  - 为什么：一眼就能看出现在是精准、估算还是没连上；用词与自检一致。
- `8039cd5` [v0.3.0] Precise mode: PermissionRequest is a guessed wait until the dialog is confirmed
  - 为什么：这个钩子在别的规则自动放行、根本没有弹窗时也会触发；在弹窗确认出现之前只能算猜测，不能画成确定的“等你”。
- `2d07c68` [v0.3.0] Precise mode: the update offer says which lines change, per transport
  - 为什么：更新提示说“只新增几行”，但对部分用户其实会改写已有的行；提示必须如实。
- `a0e322d` [v0.3.0] Precise mode: document that an empty "hooks" object goes with our entries
  - 为什么：说明文档说移除后文件逐字节还原，但原本就有的空 hooks 对象也会被删掉；文档必须如实。
- `ffb1e31` [v0.3.0] Test the hook command's connect timeout against a connect nobody answers
  - 为什么：原来的测试连接被立即拒绝，分不出新旧命令；改为对无人应答的连接测试超时。
- `49ed6ac` [v0.3.0] Precise mode: the leftover-entries line says old entries still run
  - 为什么：旧端口的残留条目其实仍会触发，原来的说法让人以为它们无害。
- `61d86bf` [v0.3.0] Treat PermissionRequest as a guessed wait in the state table, whatever the order
  - 为什么：两份改动对授权请求的判断相反；统一为“先猜测、弹窗确认后才确定”，并保证信号乱序到达时结果不变。
- `3671dab` [v0.3.0] Resilience e2e: check the main window is ready through the main process before crashing it
  - 为什么：这个测试偶尔失败：在测试工具还没收到回复时就让页面崩溃，会让整条连接断掉；改为通过主进程确认页面就绪。
- `c68870e` [v0.3.0] CHANGELOG: record resilience, state accuracy and precise mode
  - 为什么：开发记录要覆盖每个提交。
- `80db984` [v0.3.0] Make the staff and acks store tests pass on Windows
  - 为什么：一个测试按“/”截取文件夹路径，在 Windows 上不成立；另一个固定只等 80 毫秒，写盘加上落盘和备份后在慢机器上不够。断言不变。
- `b53fa32` [v0.3.0] CHANGELOG: record the Windows test fixes
  - 为什么：开发记录要覆盖每个提交。
- `05c5bdc` [v0.3.0] Step a long wait's pulse ring, sprite and markers on a slow shared clock
  - 为什么：有人等你很久时，提示圈让画面一直以每秒 12 帧刷新；改为统一的慢节奏（办公室每秒 4 次、挂件 2 次），提示照样醒目，整天开着也不白耗电。减少动态效果时仍是静止标记。
- `85ab92e` [v0.3.0] Put a nap's "zZ" on the same slow clock as a long wait
  - 为什么：打盹的“zZ”也让画面一直刷新，改到同一个慢节奏上。
- `63495e0` [v0.3.0] Keep sprite frames as image bitmaps, for the 128 looks drawn most recently
  - 为什么：同事来来去去时，人物图片缓存会一直增长，长时间运行内存缓慢上涨；改为占用更小的位图，并只保留最近用到的 128 种外观。
- `67db96a` [v0.3.0] Let a replay give its message and tool ids a suffix of their own
  - 为什么：长时间测试反复回放同一段记录时，重复的编号会让回合永远结束不了，测出的帧率失真；这是测试工具的问题，不是应用的问题。
- `0f94a0b` [v0.3.0] Judge soak memory growth by private memory over the later half of the run
  - 为什么：工作集里含有系统随时回收的文件缓存，忽高忽低，看不出趋势；改为看进程私有内存在后半程的增长，上限仍是每小时 30 MB。
- `56d4a45` [v0.3.0] CHANGELOG: record the slow waiting clock and the sprite cache fix
  - 为什么：开发记录要覆盖每个提交。
- `b5c57c2` [v0.3.0] Never write defaults over a settings.json that could not be read
  - 为什么：设置文件暂时读不到（被杀毒软件或同步盘占用）时，默认设置会在一秒内覆盖原文件，所有设置和精准模式的口令都会丢；现在先重试，仍读不到就只在内存里运行，绝不覆盖。
- `37cd208` [v0.3.0] Keep an unreadable acks.json in memory instead of overwriting it
  - 为什么：已读记录文件读不到时同样会被覆盖，已结束的会话可能重新出现；改为只在内存里运行，并在自检里说明。
- `80c3f80` [v0.3.0] README: remove precise mode before going back to 0.2.x
  - 为什么：新版写入的钩子格式旧版认不出，退回旧版后会重复记录事件；先说明退回前要“彻底移除”。
- `43ffe70` [v0.3.0] Back up settings.json into userData and keep a linked settings.json a link
  - 为什么：备份文件以前堆在用户的 Claude 设置旁边；设置文件是链接时，写入还会把链接换成普通文件。现在备份放进应用自己的数据目录，链接保持为链接。
- `3275efa` [v0.3.0] Match only the exact URL shape we write in the complete removal
  - 为什么：“彻底移除”以前会把其他工具外形相似的本机钩子也当成办公室的；现在只认办公室自己写的那一种格式。
- `3e895f5` [v0.3.0] STATE-TABLE §4: queued command modes as classifyPrompt sorts them
  - 为什么：规则表的写法要和代码完全一致，并由测试直接读表核对。
- `0618e5e` [v0.3.0] Throttle a widget created under the board; keep window throttling in step after reloads
  - 为什么：挂件在副屏下面创建时从未显示过，后台节流一直关着，整天为没人看的窗口作画；同时在页面重载、系统唤醒后重新对齐节流设置。
- `e807044` [v0.3.0] Paint the new minute when the loop wakes just past it
  - 为什么：办公室静止时，整点分钟的唤醒刚好错过就不再画，窗外天色可能几个小时不变。
- `edc5a21` [v0.3.0] Keep the frame loop running after a frame that throws
  - 为什么：画面循环中任何一次出错都会让它停住，直到有新数据才恢复；现在按退避重试，并只记录一次错误类型。
- `f8541f5` [v0.3.0] Draw people's sprites on sim time, not the room's clock
  - 为什么：人物用的是静止时冻结的时钟，画出的帧与调度器声明的不一致。
- `06a885d` [v0.3.0] Do not open the fallback page's reopen link in the browser
  - 为什么：开发环境下点“重新打开”还会额外打开系统浏览器。
- `936f7b5` [v0.3.0] Derive the top-bar signal light and the self-check from the same fields
  - 为什么：顶栏信号灯和自检在配置目录读不到等情况下会说法不一；两处必须说同一件事。
- `3d5da43` [v0.3.0] Retry a render error by itself on the widget and the board
  - 为什么：挂件和副屏通常没人点，一次偶发的界面错误会让“重试”面板挂一整天；现在自己隔一段时间重试几次。
- `0892463` [v0.3.0] Restart a widget or board page that stops sending heartbeats
  - 为什么：没人操作的挂件或副屏如果卡死，系统的“无响应”检测不会触发；用心跳发现并自动重开。
- `abd2328` [v0.3.0] Aim the new-minute wake past the minute so it paints once
  - 为什么：新分钟的唤醒刚好落在分钟之前，会先画旧分钟、紧接着再画一次。
- `a06ac5b` [v0.3.0] Do not repaint on a resize report that changes nothing
  - 为什么：尺寸没变的通知也会触发重画。
- `a941345` [v0.3.0] Count a frame painted outside the loop instead of painting it twice
  - 为什么：缩放、拖动时立即画的一帧之后，循环又把同样的画面再画一遍。
- `58f8956` [v0.3.0] CHANGELOG: record the fixes from the foundation review
  - 为什么：开发记录要覆盖每个提交。
- `b8cf3e5` [v0.3.0] Split the state core into intake, state machine and view model layers
  - 为什么：判断状态的核心文件有两千多行，所有逻辑挤在一起，难读难改；拆成信号进门、状态机、画面数据三层，行为不变，现有测试一个不改全部通过。
- `dd72b34` [v0.3.0] Put Claude Code specifics behind a SessionSource interface
  - 为什么：把 Claude Code 特有的路径、工具名和来源字段从核心里解开，为以后接其他工具留出接缝；只改结构，界面上不出现新工具的名字。
- `c2c4cdd` [v0.3.0] Add the collaboration record: one source of collaboration moments
  - 为什么：办公室要显示你和同事之间真实发生的协作（交代、来找你、点头、送成果等）；这些时刻只在一个地方按证据生成，所有窗口读同一份，回放历史和迟到的信号一律不演。
- `6460a18` [v0.3.0] CHANGELOG: record the core split and the collaboration record
  - 为什么：开发记录要覆盖每个提交。
- `25fcf8f` [v0.3.0] Visual baseline of the office: script, pixel diff and the current pictures
  - 为什么：改办公室画面时要能看出哪里变了、哪里没变；有了基准图，每次改动都逐像素对比，意外的变化不会混进去。
- `3955575` [v0.3.0] Floor plan as a validated layout table; port the current office unchanged
  - 为什么：办公室的布局原来散在绘制代码里；改成一张经过校验的布局表，先原样搬过来，画面不变，之后换新平面图只改数据。
- `cecc93a` [v0.3.0] Wall screen and meeting-room TV show no counts
  - 为什么：办公室里不放成绩墙和累计数字，墙上屏幕和会议室电视只显示当下的事。
- `5478061` [v0.3.0] Night ceiling light over a group only while someone there really works
  - 为什么：夜里灯只照着真正在干活的人，空着的区域不亮，一眼能看出谁还在忙。
- `85562a0` [v0.3.0] The approved new office floor
  - 为什么：按确认过的全景稿换成新的办公室平面：我的位子是普通工位之一，每件家具都有用处。
- `ec7b796` [v0.3.0] Visual baseline of the new office floor
  - 为什么：新平面图定稿后更新基准图，后续改动以它为准对比。
- `3f60e98` [v0.3.0] Add StaffInfo.presence and fill it in the staff directory
  - 为什么：同事要一直在办公室里，即使当前没有会话；画面需要知道每位同事此刻是在位、外出还是下班。
- `3f2ead3` [v0.3.0] Make presence actor state and add declarative beats with a priority table
  - 为什么：同事在位、小憩、下班，以及来找你、等你、交付这些动作要有统一的表演规则和优先级，避免几个动作互相打断。
- `3fb4cf3` [v0.3.0] Add an e2e for bind, work and unbind of a team member
  - 为什么：端到端确认同事从绑定、干活到解绑，画面上的人始终在场、状态对得上。
- `d175dc5` [v0.3.0] Type the office's beat kinds with the record's own CollabBeatKind
  - 为什么：画面能演的协作动作只能来自协作记录本身的类型，画面这边不再自己写一份名单，防止两边对不上。
- `51b8d7e` [v0.3.0] Read the user's desk from the floor plan's mySeat
  - 为什么：我的位子以平面图为准，画面不再另外约定一个字段。
- `ad8cf22` [v0.3.0] Place the first standing desks on the floor plan's standing row
  - 为什么：人多时加出的站立工位按平面图规定的那一排摆放，不再用写死的位置。
- `8c6c1f2` [v0.3.0] Never hand the floor plan's mySeat to anyone but the user
  - 为什么：我的位子任何时候都不会分给同事，即使我的人物还没显示出来、或者办公室坐满了。
- `f1a3979` [v0.3.0] CHANGELOG: record the new office floor, presence and glue
  - 为什么：开发记录要覆盖每个提交。
- `dcef688` [v0.3.0] Turn "finished a turn" notifications off by default
  - 为什么：整天开着也不该被打扰；完成一轮不是需要你的事，默认不提醒，已经明确设置过的保留原样。
- `e760a6b` [v0.3.0] Notify only certain needs-me; hold notifications during do-not-disturb
  - 为什么：通知只在确定需要你的时候发；勿扰期间先压住，结束时给一条汇总。
- `5dcb9b3` [v0.3.0] Call an unseen delivery "已交付" instead of "交付待看" on every surface
  - 为什么：没看过的交付不是待办，不该显示成要你处理的样子。
- `ea32609` [v0.3.0] Replace the empty-office card with one quiet line at the top
  - 为什么：空办公室不再用一张大卡片挡住画面，只在顶部留一行提示。
- `a32352c` [v0.3.0] Say where to answer by the session's entry point, not "back to the terminal"
  - 为什么：在桌面应用里干活的人不该被告知回到终端；按会话的入口说清在哪里处理。
- `eb12b5a` [v0.3.0] Show 【今天】 in the side panel while nobody is selected
  - 为什么：不用点任何东西也能看到今天你和同事之间发生了什么。
- `29753da` [v0.3.0] Put coverage and onboarding in everyday words; drop the last dispatch wording
  - 为什么：用日常的说法描述办公室能看到什么，去掉派活、经营这类已不存在功能的词。
- `888427e` [v0.3.0] README: describe the v0.3.0 office in plain words
  - 为什么：说明新办公室：我的位子、同事一直在、协作时刻、今天、勿扰。
- `5ec85cb` [v0.3.0] E2E: empty strip, no notification for a finished turn, certain wait, do-not-disturb
  - 为什么：端到端确认整天使用时的提醒规则和勿扰汇总。
- `af6894e` [v0.3.0] Add "me" and do-not-disturb settings, settings schema 3
  - 为什么：我的名字、外观和勿扰需要存下来；加一次设置迁移，降级也能读。
- `cb58a7d` [v0.3.0] Watch whether the computer is in use and keep do-not-disturb in main
  - 为什么：办公室里我的椅子要在我离开电脑时空出来；只看电脑有没有在用，不看我在做什么。
- `04857cc` [v0.3.0] Draw me at my desk in the office and on the board, headphones while do-not-disturb
  - 为什么：我在办公室里有自己的人物；勿扰时戴上耳机，一眼能看出。
- `c5fe6c3` [v0.3.0] Settings → 我: name tag, outfit, presence switch, do-not-disturb schedule
  - 为什么：名字、外观、是否显示离开、勿扰时间段都能在设置里改。
- `302993f` [v0.3.0] Notifier reads the real presence and do-not-disturb state
  - 为什么：通知和勿扰并行开发，合并时把通知接到真正的状态上。
- `a6a4dd9` [v0.3.0] Load the tray's do-not-disturb line at run time in the renderer test
  - 为什么：渲染端的类型检查不收录主进程文件，改成运行时加载。
- `6f895fb` [v0.3.0] Remove the today's-tokens counter from the top bar
  - 为什么：办公室里不放累计数字。

## v0.2.1 — 2026-12-18

过渡版本：修复 v0.2.0 里的问题，并提前告知派活将在下一个大版本移除。

### 改进
- **办公室默认画面更大、居中**：打开时办公室尽量铺满窗口；缩小到刚好看全整个办公室时就停住，不会越缩越小。
- **气泡不再超出画面**，互相避让、更窄；等你处理和出错的人优先显示。
- 详情里，最新的交付排在操作按钮前面，“查看成果”是主按钮。
- 搜索员工只剩一个结果时自动选中；当前选中的人被搜索条件隐藏时会提示；消息输入框上方写明这条消息发给谁。
- 设置里的“自动检查更新”写明了联网内容：Agent Office 只向 GitHub 查询版本信息、下载安装包，不发送任何会话内容。
- “在终端继续”旁边写明：它会新开一个终端运行恢复命令；如果这个会话还在别处运行，会同时出现第二个进程。

### 修复
- 办公室派出的任务在等你批准时，不再被误报成“需要回终端处理”，批准按钮保持可用；同一个批准请求只提醒一次。
- 详情里的“结束”按钮点第一下以后不再变宽移位，第二下点在同一个位置。
- 桌面挂件：点开员工卡片时窗口不再改变大小，用来减少点击时的闪烁。
- 桌面挂件：双击空白处不再切换形态，避免误触。形态仍可以在设置里或右键菜单 → 形态里切换。
- 迷你办公室：顶部字幕里已经显示的人，不再同时冒出一个文字气泡。

### 注意事项
- **派活将在下一个大版本移除。** Agent Office 今后只呈现你在 Claude Code 等工具里的工作，不再在办公室里派活。请把正在进行的办公室任务收尾；你在终端里开的会话不受影响。
- 从这个版本起，办公室派出的会话会记在本机数据目录的 `office-sessions.json` 里（只有会话编号、工作目录和派活时间，不含任务内容，不上传），下一个版本会据此列出这些会话。
- **这个版本发布前没有经过人工复测**，只通过了自动测试。以下内容没有人在真机上核实过：
  - Windows 上点击挂件时的闪烁是否消失；
  - 精准模式下办公室派出任务的批准流程和单次提醒；
  - 右键菜单切换挂件形态、双击空白处不再切换；
  - 办公室默认画面大小、气泡避让、迷你办公室字幕在真实使用中的效果；
  - 搜索后的自动选中和“发给谁”提示；
  - “在终端继续”的说明、派活对话框里的移除提示、设置里的联网说明；
  - `office-sessions.json` 在 Windows、macOS、Linux 上的写入；
  - macOS 和 Linux 安装包。
- 已知问题：“主窗口偶尔空白”和“结束会话后的状态核实”还在等复现步骤，这个版本没有改动。

### 开发记录
- `aca997b` [Release] Manual runs build trial packages (<next patch>-preview.<n>) by default
  - 为什么：试用包不建标签、不建 Release，也不占用正式版本号。
- `f00aec2` [v0.2.1] An office approval keeps its buttons and is announced once
  - 为什么：精准模式下，Notification hook 会把办公室自己的批准请求覆盖成“回终端处理”，而派活会话没有终端。
- `75c2002` [v0.2.1] Widget form changes in Settings only, not by double click or right-click menu
- `257202f` [v0.2.1] Detail: the stop button keeps its width when armed
- `28a33ea` [v0.2.1] Detail: the latest delivery comes before the actions, "查看成果" is the primary button
- `16655e2` [v0.2.1] Search: a single match is selected, a hidden selection is named, the composer says who receives
- `ac264fe` [v0.2.1] Dispatch "role" becomes this task's way of working; the detail shows it next to the title
  - 为什么：之后被 d4751a4 撤回：派活将在下一个大版本移除，不再为它做打磨。
- `ef33a05` [v0.2.1] Widget keeps room for its cards, so opening one no longer resizes the window
  - 为什么：透明窗口在 Windows 上改变大小会闪一下，所以窗口始终留出卡片的位置，不再随卡片开合改变大小。
- `a471ef0` [v0.2.1] Office: zooming out stops at the fitted view, and the fit fills more of the window
- `d0ba2cf` [v0.2.1] Office bubbles stay inside the view, step around each other, and are narrower
- `f0f9bdc` [v0.2.1] Mini office: the person in the caption strip gets no text bubble as well
- `bd9f3b7` [v0.2.1] Unit tests pass on Windows: real temp paths, either path separator, a polled debounce
  - 为什么：Windows CI 上的 8.3 短路径、反斜杠路径和防抖计时导致单元测试失败，产品代码不受影响。
- `6ca2892` [Office] Add layout mock-ups behind ?layout= for review
  - 为什么：只在加了 ?layout= 预览参数时生效的布局效果图，用于讨论；已被 f0c0a7a 撤回，默认地图从未改变。
- `0a5603a` [Office] Add the reference-plan layout as mock-up 5
  - 为什么：同上，已被 5b43ae2 撤回。
- `5b43ae2` [v0.2.1] Remove the reference-plan layout mock-up (revert 0a5603a)
- `f0c0a7a` [v0.2.1] Remove the layout mock-ups behind ?layout= (revert 6ca2892)
- `d4751a4` [v0.2.1] Keep the dispatch dialog's role wording as in v0.2.0 (revert ac264fe)
- `5857088` [v0.2.1] Widget: the right-click menu switches the form again; double click still does not
  - 为什么：右键菜单是有意的操作，予以恢复；容易误触的双击空白处切换仍然去掉。
- `f3e8279` [v0.2.1] Settings: the auto-update switch says what goes over the network
- `93a9886` [v0.2.1] "Continue in terminal" says it opens a new terminal and may start a second process
- `ac1b997` [v0.2.1] Dispatch dialog: say that dispatch is removed in the next major version
- `69f0b7e` [v0.2.1] Record the ids of sessions dispatched from the office in office-sessions.json
  - 为什么：只记会话编号、工作目录和派活时间，不记任务内容；写入失败不影响派活。
- `4fdc7c1` [v0.2.1] Widget e2e: the test title says the menu offers the form switch again
- （本提交）版本号与 CHANGELOG

## v0.2.0 — 2026-12-17

这次是大版本更新：办公室里的员工变成了固定的人，完成的工作会留在桌上等你查看；桌面挂件重新设计；所有状态都以可以核实的证据为准。

### 新功能

**员工和部门**
- **项目就是部门，部门里的人是固定的。** 同一个项目（同一个 Git 仓库）的会话由同一批员工负责：名字、长相、工位都不变，重启应用以后也还是同一个人。主目录、桌面、下载、临时目录里的零散会话归入同一个“临时项目组”。
- **员工档案**：显示已经陪你工作了多少天、完成了多少项任务、最近 7 天和累计的交付，以及最近完成的文件（可以直接打开），还有这个员工的性格和习惯。统计从“记录始于”那天算起，没有等级、金币、抽卡或签到。
- **换装**：发型、发色、上衣、裤子、鞋、配饰和胡子都可以改。办公室、挂件和头像里同时生效。
- **团队视图**：按部门列出所有员工，包括今天不在的，标注在岗、已下班或今天没来。
- **部门设置**：可以改名、选主题（自动或手动）、换位置（左上、右上、左下、右下）、固定位置。
- **派活预览**：派活对话框会提前告诉你“将由 小午（财务部）接手”，或者“将招聘一位新员工”。

**交付物**
- **成果放在桌上，人可以去休息。** 一轮工作正常结束时，员工伸个懒腰，把交付物放到桌上，然后照常去休息；交付物一直留在桌上，直到你看过。
- **按文件类型显示不同物件**：表格是绿色文件夹，文档是蓝色文档，演示是橙色幻灯片夹，图片是小相框，代码是灰紫色文件夹；只有文字回答时是一张米白色便签。
- **交付卡片**：点桌上的物件，或者在详情、挂件、档案里点“查看成果”，可以看到这一轮的完整回复和写出的文件，文件可以直接打开或在文件夹中显示。打开卡片就算看过了。
- **交付只认真实文件**：只显示这一轮成功写出、经检查确实存在于本机的文件。回复里提到的旧文件、没写成功的文件都不会出现。

**办公室**
- **新的办公室布局**：地图收紧，人物更大；四个部门各有固定区域、主题装饰和铭牌。另外有会议室、休息区、茶水间，人多时启用备用工位和站立工位。
- **人物是主角**：在等你处理的员工是整个画面最醒目的地方，白天和深夜都一样。
- **五段昼夜**：清晨、白天、傍晚、夜晚、深夜光照各不相同。深夜顶灯关闭，只有工作中工位的台灯亮着。
- **会议室只在真实协作时使用**：主管同时带着两个以上实习生工作时，大家进会议室。白板显示谁在做、谁交回了、谁在等你、谁遇到了困难，交回的报告放在会议桌上。
- **工位会积累生活痕迹**：招牌物件、小绿植、相框、老员工的纪念物，以及越堆越高的已完成文件，全部来自真实的工作天数和任务数。
- **办公室信息屏**：显示等你、出错、工作中的人数，以及今日交付数。

**桌面挂件（重新设计）**
- **三种形态**：迷你办公室（适合副屏）、员工横排（适合屏幕角落）、极简状态条（适合专注工作）。双击空白处或从右键菜单切换。
- **实时思考**：直接显示员工此刻在想什么，例如“先把 parser 的错误分支拆出来…”，不再只是“…”。
- **离开回来时的摘要**：离开 5 分钟以上再回来，挂件会告诉你这段时间里谁完成了、谁在等你、谁出错了。
- **专注模式**：右键选择专注 30 分钟、1 小时或到今天结束，期间只有需要你的员工会动。
- **双屏**：第一次打开时，多屏默认放在副屏右下角，单屏默认放在主屏右下角。拔掉副屏时挂件移回主屏，插回来后回到原位。

### 改进

**状态更可信**
- **一套图例，所有窗口统一**：等你是琥珀色，可能在等是浅琥珀，出错是红色，交付待看是蓝色，工作中是绿色。顶栏、列表、办公室、信息屏、挂件、托盘的计数和用词完全一致。
- **“暂时无法确认”**：一段时间没有新证据时，员工安静地坐着，头上一个灰色的“?”，不会假装还在工作。
- **推测要说明是推测**：没开精准模式时，“等你授权”是根据迹象推测的，标成“可能在等你”并单独计数，不和确定在等的混在一起。
- **时态诚实**：只有工具真正执行成功后，才会说“改了某个文件”。
- **结束就是结束**：会话结束后不会再“复活”，重启应用以后也一样；结束的会话会带走它没看的交付，文件仍可以从档案里打开。
- **来源和覆盖说明**：每个员工显示来源（终端、VS Code、JetBrains、SDK 程序、办公室派活等）。首次引导和“设置 → 关于”里说明了办公室能看到哪些对话、看不到哪些（例如 claude.ai 网页版和桌面版里的普通聊天）。

**操作**
- 在办公室里单击一个人只是选中它，双击才是跟随；交付卡片从桌上的物件、详情、挂件或档案打开。
- 员工列表按部门分组。
- 托盘和挂件打开的是真正需要你的那个人，包括主管手下在等你的实习生。

### 注意事项
- **第一次运行 v0.2.0 时**：已有的会话全部视为已看过，不会一打开就满屏文件。已有的项目自动成为部门，已有的会话自动分配给员工，以前起的昵称会保留。
- 应用会在本机的数据目录里新建两个文件：`staff.json`（员工和部门）和 `acks.json`（已看过的交付）。数据只存在本机，不上传，没有遥测。
- 如果员工记录暂时读不到（例如文件被其他程序占用），团队和档案页会提示“员工记录暂时读不到，改动不会保存”，此时不能编辑；文件能读后会自动恢复。
- 交付物只在会话还在时留在桌上，最多 12 小时。
- 从 v0.1.4 或更新的版本可以应用内自动更新；从 v0.1.0 升级需要手动下载一次。

### 开发记录
从 v0.1.5（`854e0d2`）之后的全部提交，新的在前。

- `59e7cd4` [WP10] Delivery contract comment: an ended session takes its delivery with it
- `12e3494` [WP9] Tray: English counts errors as "1 error" / "2 errors"
- `3024282` [WP12] A demo department is refused only the areas real departments hold
- `a15f291` [WP12] A staff.json that could not be read is read again in the background
- `bee7300` [WP12] Department settings: a demo department's map closes the spots real departments hold
- `6cea6a7` [WP9] Widget roster: a lone guessed wait's name is pale amber, not certain-wait amber
- `c0ad807` [WP12] Detail header: the rename pencil is closed while the staff record is read-only
- `8a0fc8c` [WP12] Every way back into the office settles who it is before anything is announced
- `4b8d245` [WP11b] Meeting table: sheets on the lead's pile are spread enough to count
- `92d7321` [WP9] English: one word per attention level on every surface
- `69e3b78` [WP10] Widget island: someone working at the coffee spot works on a tablet, with the tool badge
- `39033d2` [WP11b] Meeting: one sheet per hand-in, urgent rows first on a small board, unconfirmed interns named
- `e2c4d98` [WP10] Docs: an ended session takes its unseen delivery with it, for good
- `bf19b6e` [WP10] "Mark all as seen" marks exactly the deliveries its menu showed
- `ff34926` [WP10] Persist session ends in acks.json; the replay ends those sessions again
  - 为什么：“已结束”原来只在内存里；回放转录时无法知道会话已结束，重启后它会在办公室多待最多 30 分钟，并把正在用的会话挤到新招的人身上。
- `7ff1c53` [WP9] Widget: a resting person reads 休息中, like the name tag, list and tray
- `6c95cef` [WP10] A session that ends records its end: every turn up to it is finished
  - 为什么：Stop 先到、回复后读到的情况下，结束时没有交付可记，重启回放会把这一轮当成未看的交付请回来。
- `81fd09b` [WP9] A finished turn with nothing to review reads 空闲 everywhere, never 刚完成
- `8f10420` [WP12] Auto theme: every English keyword only matches as a whole word
- `76793b7` [WP9] Tray: calm agents read idle or resting; unseen delivery reads 交付待看
- `3435a52` [WP9] Tray item of a lead escalated by an intern opens the intern
- `1b4339f` [WP12] Names and titles are measured in code points on edit and on load
- `5ddfb00` [WP12] Refuse moving a demo department while real departments hold areas
- `3207b5b` [WP12] An unreadable staff.json: no migration, no hires, read-only directory
- `10734c8` [WP12] Show a read-only staff record and close its edit entry points
- `a2d7b09` [WP12] A returning session never arrives as a person someone present holds
- `4a1aae5` [WP10] Widget menu marks seen only what it showed; acks record the turn end
- `479b844` [WP9] Office name tag: a calm agent says 空闲 / 休息中 with the calm dot, every level its legend colour
- `56e1905` [WP10] A session that ends records its dropped delivery as finished
- `c34466c` [WP12] Profile habits name the signature desk item; drop translations nothing uses
- `fc1830c` [WP12] Auto theme: short English keywords only match whole words
  - 为什么：“quickstart”“gui-tools”这类名字里含有 art、ui，会被误判为设计部门。
- `bb18644` [WP12] Staff directory: a readOnly flag for when the staff record can't be read
- `4b247e6` [WP10] Replay: a turn already seen or older than 12 h keeps no session in the office
  - 为什么：回放时已看过或超过 12 小时的回合仍被当成未看交付，首次升级会把早已结束的会话全部招成员工。
- `5795b1c` [WP9] Widget island "+N" chip: waits, errors and guesses worded apart, coloured by the most urgent
- `658082c` [WP9] Widget: double-click and the quick card's 详情 open the intern who needs you
- `db8d808` [WP9] Detail: a guessed wait gets a pale-amber card titled 可能在等你, without a reason tag
- `49eb956` [WP9] List rows: an agent with an unseen delivery says 交付待看, not 空闲 or 打盹
- `1592a2a` [WP9] Widget: a finished turn with nothing to show reads 空闲, not 刚完成一轮工作
- `d62eff7` [WP11] Space brief: state the goals as requirements instead of quoted feedback
- `ef1b743` [WP11b] Meeting table: a second report from the same chair lies beside the first
- `08910b9` [WP12] People: rest habits only at break spots, standing desks look like work, no lone chat corner
- `efe0ef7` [WP10] People: ritual replays at a new desk, reduced motion without gestures, honest idle time
- `4a0f569` [WP10] Widget island: a delivered person pushed to the lounge holds the deliverable
- `a1799de` [WP11b] Meeting board: count every intern, mark who left, sort by urgency, fold before rows overlap
- `1453b11` [WP12] Demo directory: temporary places share one group, as in main
- `35c2b6f` [WP9] Office name tag: an unseen delivery says 交付待看, not 空闲
- `4982845` [WP10] Widget presets and shots for the pill's colours and a "+N" that hides deliveries
- `8d3151f` [WP11] Make tool badges neutral so none reads as a status colour
- `9cdd27a` [WP12] UI screenshots: the temporary group's department settings
- `cb08dba` [WP10] Browser mock counts today's deliveries
- `88a9c4e` [WP12] Office list groups by department: its name and theme icon, the folders in the tooltip
- `2e01714` [WP12] Department settings: the temporary group shows where its talks come from; a bump is announced
- `2ab97a0` [WP12] Browser mock departments: names up to 40, a bumped holder goes to the temporary group
- `c41282a` [WP11] Top-row desk things go down before their sitter, under the waiting halo
- `a366209` [WP12] A saved name, title or look shows at once; the mock pushes staff:update throttled like main
- `4fb3ff6` [WP12] Profile: an empty week says "最近 7 天没有交付", a short record says since when; save errors are localized
- `573b1ed` [WP11] Playground lunch preset uses the real behaviour
- `eade9af` [WP11] Scene: drop the dead stretch micro mapping; every walking style keeps its steps
- `ec66ff4` [WP11b] Handed-in reports stay on the meeting table at their seats
- `2974d7b` [WP12] Dispatch preview asks again when the directory or who is free changes
- `719a856` [WP12] Team view subtitle: people and present both count staff only; interns counted apart
- `8ed4069` [WP10] Widget: pill and "+N" take the most urgent colour; "+N" names hidden deliveries; hover card shows names only
- `6a874e7` [WP11] Overflow: two more hot desks in the lobby and standing desks after that
- `3a5a496` [WP9] Timeline: "no news since" the last evidence; the tool awaiting approval is not running
- `b6cf40c` [WP9] Top bar and list badges count like the info screen, the widget and the tray
- `d8e4efd` [WP12] Moving a department into a held area never displaces a third one
- `f9b1a7d` [WP11] Seating: interns follow their lead to the lead's new desk
- `c725dd9` [WP12] Demo rename checks the name against the whole demo directory
- `8ea900a` [WP10] The delivery just acknowledged stays openable from its card
- `a28fa2c` [WP11b] Meeting room: a real meeting when a lead works with two or more interns at once
- `3bbc8b8` [WP10] Acknowledge the delivery on screen; a pinned quick card follows a newer one; say where a card came from
- `f6e2d01` [WP10] A click on a person only selects; the delivery card opens from the desk, detail, widget or profile
- `5e20f84` [WP10] People: stretch and put the deliverable down, then live by the idle rules, each in their own way
- `f62eee7` [WP12] Characters: four walking styles, a stretch, a put-down, a book and a phone on breaks
- `34b7c1e` [WP10] agents:acknowledge(agentId, at) clears only the delivery the user saw
- `a76c6aa` [WP11] Desk slots: every thing on a desk has its own place, tested for overlap
- `989a113` [WP10] Review decisions: person click only selects, ack carries the seen delivery, one way to count
- `e50a9e5` [WP11] Info screen: errors as their own red count; the count line always fits
- `d435f0b` [WP11] City lights fade from the late-night share at dawn instead of jumping
- `666030b` [WP11] Deliverable click box is the sprite only; bubbles also keep off its badge
- `6f44527` [WP10] Engine E2E: close the delivery card the resting agent's click opens
- `39e037f` [WP10] Widget quick card: a viewed delivery is tagged 已交付, not 交付待看
- `d7664a7` [WP12] UI screenshots: make the 25% glance by scaling down the 1x shot
- `9b2fa8e` [WP11] Deliverables: big, front-centre, on a tray of blue light
- `9740136` [WP11] E2E auto-fit check reads the office size from the engine
- `d6f1b65` [WP12] Screenshot pass: readable note text, centred wardrobe preview, consistent dates
- `407c5db` [WP12] Temporary locations share one department; fold older per-folder ones into it
  - 为什么：主目录、桌面、下载这类地方不是项目，每个文件夹各成一个部门会把地图占满。
- `9033d9d` [WP11] Squint test script for the office
  - 为什么：把画面模糊后测量显著度，用数字检验“等你的人是最醒目的”。
- `3c95718` [WP11] Playground: staffed office, deliveries and tenure presets
- `fb27335` [WP11] Engine: staff directory, plates, info screen and desk click targets
- `08eca56` [WP11] Scene: department themes, desk items and deliveries, people first
- `892fffb` [WP11] Day and night in five periods, drawn as one cached light layer
  - 为什么：光照画成一层缓存的光照图，而不是整体压暗，深夜里人物仍然清楚。
- `ee579a9` [WP11] Office map: 38×22 with department areas, meeting room and seating by staff
- `72cc75d` [WP12] Design: sessions in home, Desktop, Downloads and temp dirs share one temporary department
- `2bfdada` [WP12] Rebuild the demo directory from the demo agents' own names and seeds
- `02e06b2` [WP12] Show the office within 2 s even if folders or files are slow to answer
  - 为什么：部门要按最近的 .git 目录确定，慢盘或网络盘上的文件检查不能挡住首屏。
- `321a099` [WP12] Never overwrite a staff.json that could not be read
  - 为什么：读不了的员工记录如果被当成新文件覆盖，所有员工和部门会丢失。
- `35dfc8c` [WP12] E2E: delivery card acknowledges, profile rename, wardrobe, department swap, dispatch preview
- `324bb06` [WP12] Keep staff names unique when migrating nicknames and dispatch names
- `37f55f7` [WP12] A session keeps its person across restarts; replays never count twice
- `349e7b8` [WP12] Browser mock: a newly arrived agent's record starts today
- `66679ee` [WP10] Widget deliveries: work on the little desk, files in the cards, kind on the pill
- `d77f2f2` [WP10] Keep document candidates when trimming to 50
- `bb0f47c` [WP10] Verify only deliveries that will be shown or recorded
- `f8e741e` [WP10] Deliverables: local regular files written during the turn, opened safely
- `14ff3ca` [WP12] Profiles, wardrobe, team view and department settings in the main window
- `34eb368` [WP10] Delivery card, shared file list and kind icons
- `5611bbe` [WP12] Demo directory: number a veteran's name instead of looping when all are taken
- `1551ab9` [WP10] Contract: delivery:open-failed for a file that exists but could not be opened
- `56bfb8a` [WP9] Widget "+N" card: count errors apart from waits
- `21a631d` [WP9] Toasts and feed rows: a guessed wait is headed 可能在等你 in pale amber
- `2069d00` [WP12] Demo office works in the four showcase departments
- `6cb5966` [WP9] Timeline: guessed waits read as a guess; a silent agent's open tool is not "running"
- `e9b9312` [WP9] Office list, group badges, avatar dots and detail pill follow the attention level
- `ba8cb4d` [WP9] Tray: count errored agents apart from the ones waiting for you
- `f866050` [WP9] Count every SDK message of an office agent as evidence
- `c5b45cd` [WP9] Close any open turn as an error when an office agent's process exits
- `37f453b` [WP9] Office name tag: wording and dot follow the attention level
- `5bfe9ad` [WP12] Staff directory in the renderer: store, selectors, live mock IPC, wardrobe-aware avatars
- `cad8edd` [WP10] Mock office: four demo departments, deliveries of every kind with verified items and full text
- `2205367` [WP9] Mark guessed waits as uncertain in the timeline
- `026c3b4` [WP9] Contract: timeline entries can be marked as inferred (a guessed wait)
- `b005e78` [WP12] E2E: a session stays the same person across a restart
- `197ece3` [WP12] Wire the staff directory and verified deliveries into the core and IPC
- `f1292a8` [WP12] Staff service: bind agents to people, count their work, demo directory in memory
- `f6a4b8e` [WP10] Deliveries carry their kind, verified files and the full reply
- `b7c6c00` [WP9] Mock casts and widget shots for the trust states
- `1885a39` [WP9] Detail and coverage polish from the screenshot review
- `fbec659` [WP12] Staff directory core: department keys, seat binding, honest stats, areas, staff.json store
- `cd7d399` [WP9] Widget office: an unconfirmed agent is named in the caption and its "?" is never covered
- `2bc095a` [WP10] Delivery verification helpers: candidate paths, on-disk check, safe open
- `9e4b6a8` [WP9] Timeline: entries from the same millisecond keep their real order
- `b2a75ec` [WP9] E2E: stop while an approval is pending goes offline at once and stays offline
- `ebdc6ad` [WP9] Regression corpus: 13 synthetic scenarios replayed through the real pipeline with golden checkpoints
  - 为什么：用合成数据回放真实处理流程并比对检查点，防止状态判断回退；数据全部是合成的。
- `de0cea5` [WP12] People lane brief: delivery behaviour, personality, real meetings
- `3164b12` [WP12] IPC contract: staff directory, staff and department edits, dispatch preview, safe delivery open
- `6b9887f` [WP9] Coverage: onboarding step and Settings → About say which conversations the office can see
- `31c86c8` [WP12] UI lane brief: delivery card, profile, wardrobe, team view, department settings
- `3dd6e05` [WP9] Widget, office and tray: guesses counted apart, "unconfirmed" in words, one legend, source in the detail
- `d8dc503` [WP12] Engine contract: setStaff, desk/plate/staff click events, wardrobe override in figures and avatars
- `0e45646` [WP10] Design: deliverables found through scripts and replies, verified on disk; v0.2.0 lane rules and data brief
- `71e8e3c` [WP12] Contract: delivery kind/items/text, agent staffId/departmentId, wardrobe limits, demo directory
- `3440825` [WP9] Engine: "unconfirmed" sits still with a grey "?"; maybe-waits counted apart; shared legend colours
- `0b056fe` [WP9] Idle reminder after a finished turn is not a wait
- `f486819` [WP12] Shared pure contract: delivery kinds and safe-open list; staff traits, desk items, themes, titles
- `8c2a722` [WP10] Office v2 design: deliverables on the desk, persistent staff and departments, space and light
  - 为什么：身份原来按会话计，“陪你工作 36 天”这类统计不可能为真；改为按项目（部门）绑定固定员工，交付物与人解绑，并定下“只画真实发生的事”的原则。
- `ba1992a` [WP9] Evidence freshness: a working agent without new evidence becomes "unconfirmed"
- `0dc7673` [WP9] Ended means ended: late lines of an ended session never revive it; stop kills the CLI before settling approvals
- `c07ba3c` [WP9] Tense honesty: edits, commands and "edited X" only after a tool succeeded; recognise refused tools
- `2426bb5` [WP9] Contract: attention level "unconfirmed", AgentSnapshot.unconfirmedSince, ToolCall.denied, shared/sources.ts
- `d5c5c7d` [WP9] Trust spec: evidence-backed states, "unconfirmed", tense honesty, ended means ended; WP9 brief
  - 为什么：状态只来自可核实的证据：没有新证据就是“暂时无法确认”，推测单独标注和计数，结束的会话不能被迟到的记录唤醒。
- `308989f` [WP8] E2E helper: pick the main window by URL instead of the first window
- `f260073` [WP8c] Demo E2E: wait for a working demo agent instead of expecting one at once
- `a96dbbe` [WP8c] Widget E2E: first enable picks the roster, form switch keeps the anchored corner, menu, acknowledge on click, away digest
- `df01874` [WP8c] Widget review fixes: short card labels, focus tag on the pill, no baseline gap under the pill
- `9327c24` [WP8b] Finish engine package: legible figure markers, transparent playground shots, widget tests
- `5326658` [WP8c] WIP: widget forms, figure component, overlays, mock presets (paused mid-package, not reviewed)
  - 为什么：额度中断时保存的半成品，随后由后续提交完成并评审。
- `70bf728` [WP8b] WIP: posed figures, widget seating, HUD and text helpers (paused mid-package, not reviewed)
  - 为什么：额度中断时保存的半成品，随后由下一个提交完成并评审。
- `f4655d3` [WP8a] Demo: live thoughts in both languages, every widget state visible when the office opens
- `27edadb` [WP8a] Live thoughts, deliveries with acknowledgement (acks.json), stay-in-office rule, today's delivery count
- `22d141b` [WP8c] Widget shell: anchored placement, content-sized window, new context menu, away watcher, attention-ordered tray
- `d0e45ac` [WP8] Task briefs for the three parallel widget packages (data, engine, shell/UI)
- `cf97c91` [WP8] Placeholder renderFigure / FIGURE_SIZE export so the widget UI can build against it
- `97d63b9` [WP8] Contracts: attention model, LiveText, Delivery, widget forms/placement, acknowledge + widget IPC, renderFigure
- `c9b7daa` [WP8] Widget v2 design: three forms, attention model, deliveries, interactions, roadmap
- （本提交）版本号 0.2.0 与 CHANGELOG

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

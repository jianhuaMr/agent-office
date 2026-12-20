# 状态决策表（V0.3.0）

> 本表是“一个会话现在是什么状态、画成什么样”的唯一规则。`tests/unit/trust/stateTable.test.ts` 直接读取下面的决策表逐格回放：改了表就是改了行为，测试会跟着变；改了代码而没改表，测试会失败。与 `docs/TRUST.md` 冲突时以本文为准。

## 0. 原则

1. **只有你亲手输入的提示才算“你交代了任务”。** 工具结果、hook 或系统注入的消息、斜杠命令和它展开出来的内容、子代理收到的任务、上下文压缩摘要、定时 / 循环 / 轮询唤醒、其他会话或远程来源发来的消息，都不算：不开始“你交代的新一轮”，不计入轮数，也不会自己清掉“等你”。
2. **拒绝不是出错。** 被拒绝的工具没有执行，记为“未执行（你拒绝了）”，不计入出错数，同事也不会变成“遇到困难”。
3. **打断不是出错，也不是“刚完成”。** 你按 Esc 打断以后同事直接回到“空闲”，没有交付，没有“完成”动态。
4. **看不懂的信号不让状态变得更确定。** 无法解析的行、不认识的记录类型或 hook 事件：状态保持不变；它只说明进程还在（同事不会因此下线），不算“在工作”的证据，所以长时间只有这类信号时同事会变成“暂时无法确认”（灰色 `?`）。
5. **“等你”只在有证据时解除：** 你做了什么（新提示、批准、拒绝、回答、打断），或者会话明显往前走了（这一轮结束、会话结束、等待之后又开始了别的工具、又有了模型输出）。

## 1. 状态（列）

| 列 | 含义 | 注意力等级（画法，见 TRUST §2.6） |
|---|---|---|
| `working` | 工作中，有新鲜证据 | `working`：敲键盘 |
| `waiting` | 确定在等你（hook 通知、AskUserQuestion、弹出的授权框） | `waiting`：举手 `!` |
| `maybeWaiting` | 推测在等你授权（没有 hook，工具开始后转录安静了一段时间；或者收到了 `PermissionRequest`，但还没确认弹出了授权框） | `maybeWaiting`：小幅举手、琥珀色 `?` |
| `done` | 一轮刚结束，已交付 | `delivered`：桌上的文件 |
| `idle` | 空闲，没有刚交付的东西 | `calm` |
| `unconfirmed` | 按最后的证据还在工作，但已经几分钟没有新证据 | `unconfirmed`：静坐、灰色 `?` |
| `error` | 这一轮因错误结束 | `error`：红色 `×` |
| `ended` | 会话已结束（SessionEnd） | `offline`：离开办公室 |

## 2. 信号（行）

| 行 | 信号 | 来源 |
|---|---|---|
| `prompt.human` | 你输入的新提示 | 转录里人类的 user 记录；`UserPromptSubmit`（`source` 为 `user` / `sdk` / 缺省） |
| `prompt.other` | 不是你输入的提示 | 见 §4 的分类 |
| `assistant` | 模型输出（思考、文字） | 转录 |
| `tool.start` | 工具开始 | 转录 `tool_use`；`PreToolUse` |
| `tool.ask` | AskUserQuestion 开始 | 同上 |
| `tool.end` | 工具成功结束（正在等它的授权时，这就是“批准了”） | 转录 `tool_result`；`PostToolUse` |
| `tool.fail` | 工具执行了但失败 | `tool_result.is_error`；`PostToolUseFailure`（你打断正在运行的工具时，结果是 `[Request interrupted by user…]`，钩子带 `is_interrupt: true`：记为没有成功，但不计入出错数；先到的一方记了出错、后到的一方说明是打断时，出错数收回） |
| `tool.deny` | 拒绝：工具没有执行 | 拒绝文字的 `tool_result`；拒绝文字的 `PostToolUseFailure` |
| `permission` | 授权框弹出来了：确定在等你授权 | `Notification`（`permission_prompt`） |
| `permission.guess` | 需要一个授权决定：可能在等你授权 | `PermissionRequest`（精准模式只在命令方式下以异步命令安装它，只看不答，见 README）。别的 hook 或规则可能直接放行、根本不弹框，所以只是推测 |
| `interrupt` | 你打断了这一轮 | `[Request interrupted by user…]` |
| `stop` | 一轮正常结束 | `Stop`；`end_turn` 等 |
| `stop.error` | 一轮因错误结束 | `StopFailure`；`API Error` 合成消息 |
| `notify.idle` | 空闲提醒（“Claude is waiting for your input”） | `Notification`（`idle_prompt`） |
| `notify.other` | 类型不明的通知 | `Notification`（不认识的类型） |
| `session.end` | 会话结束 | `SessionEnd` |
| `alive` | 有动静但没有内容 | 转录增长了，但只是已知的无内容记录或非人类提示（来源认不出的提示除外）；hook 报告的非人类提示 |
| `progress` | 会话在往前走，但没有可显示的内容 | API 重试提示、上下文压缩、`PreCompact`、正在运行的工具写出的进度记录（钩子的进度记录除外：钩子可能在权限提示之前运行） |
| `unknown` | 看不懂的信号 | 无法解析的行、不认识的记录类型、不认识的 hook 事件、来源认不出的提示（见 §4） |
| `wait.long` | 一分钟过去，没有新信号：授权框弹出 1 分钟还没有结果，等的又是可能跑很久的调用（命令、浏览、交给帮手） | 计时（`COLLAB_TIMING.longRunMs`，从你可能在电脑前的那一刻算起） |

## 3. 决策表

每格写“下一个状态 · 显示的注意力等级”。`ended · offline` 表示保持已结束。

<!-- state-table:begin -->
| 信号 \ 当前 | working | waiting | maybeWaiting | done | idle | unconfirmed | error | ended |
|---|---|---|---|---|---|---|---|---|
| `prompt.human` | working · working | working · working | working · working | working · working | working · working | working · working | working · working | working · working |
| `prompt.other` | working · working | waiting · waiting | waiting · maybeWaiting | done · delivered | idle · calm | working · working | error · error | ended · offline |
| `assistant` | working · working | working · working | working · working | working · working | working · working | working · working | working · working | ended · offline |
| `tool.start` | working · working | working · working | working · working | working · working | working · working | working · working | working · working | ended · offline |
| `tool.ask` | waiting · waiting | waiting · waiting | waiting · waiting | waiting · waiting | waiting · waiting | waiting · waiting | waiting · waiting | ended · offline |
| `tool.end` | working · working | working · working | working · working | done · delivered | idle · calm | working · working | error · error | ended · offline |
| `tool.fail` | working · working | working · working | working · working | done · delivered | idle · calm | working · working | error · error | ended · offline |
| `tool.deny` | working · working | working · working | working · working | done · delivered | idle · calm | working · working | error · error | ended · offline |
| `permission` | waiting · waiting | waiting · waiting | waiting · waiting | waiting · waiting | waiting · waiting | waiting · waiting | waiting · waiting | ended · offline |
| `permission.guess` | waiting · maybeWaiting | waiting · waiting | waiting · maybeWaiting | waiting · maybeWaiting | waiting · maybeWaiting | waiting · maybeWaiting | waiting · maybeWaiting | ended · offline |
| `interrupt` | idle · calm | idle · calm | idle · calm | done · delivered | idle · calm | idle · calm | error · error | ended · offline |
| `stop` | done · delivered | done · delivered | done · delivered | done · delivered | idle · calm | done · delivered | error · error | ended · offline |
| `stop.error` | error · error | error · error | error · error | done · delivered | idle · calm | error · error | error · error | ended · offline |
| `notify.idle` | waiting · waiting | waiting · waiting | waiting · waiting | done · delivered | idle · calm | waiting · waiting | error · error | ended · offline |
| `notify.other` | waiting · maybeWaiting | waiting · waiting | waiting · maybeWaiting | done · delivered | idle · calm | waiting · maybeWaiting | error · error | ended · offline |
| `session.end` | ended · offline | ended · offline | ended · offline | ended · offline | ended · offline | ended · offline | ended · offline | ended · offline |
| `alive` | working · working | waiting · waiting | waiting · maybeWaiting | done · delivered | idle · calm | working · working | error · error | ended · offline |
| `progress` | working · working | waiting · waiting | working · working | done · delivered | idle · calm | working · working | error · error | ended · offline |
| `unknown` | working · working | waiting · waiting | waiting · maybeWaiting | done · delivered | idle · calm | working · unconfirmed | error · error | ended · offline |
| `wait.long` | waiting · maybeWaiting | working · unconfirmed | waiting · maybeWaiting | idle · delivered | idle · calm | working · unconfirmed | error · error | ended · offline |
<!-- state-table:end -->

补充说明（表里放不下的细节，测试同样覆盖）：

- `tool.end` / `tool.fail` / `tool.deny` 在一轮已经结束的列里，只把那次调用记成成功 / 失败 / 被拒绝，不重新打开这一轮。`tool.deny` 不计入出错数；`tool.fail` 计入。
- `permission` 和 `permission.guess` 在一轮已结束的列里会重新打开这一轮：授权请求本身就说明会话正在一轮里。
- `permission.guess` 画成“可能在等你”（琥珀色 `?`），不发系统通知；它在动态里只在一个乱序窗口后仍未被确认、也未被清掉时出现一次（也是推测的样子）。随后的 `permission`（`Notification` `permission_prompt`）把它变成确定的等待。它不会把一个确定的等待降成推测：`waiting` 列保持确定，晚到的 `PermissionRequest`（异步 hook 可能互相超车）也一样。它等的那个工具结束 / 失败 / 被拒绝（就是放行或拒绝了）随时清掉它；别的工具开始或结束、模型输出、进展和确定的等待一样，要在一个乱序窗口之后才清掉它（§5）；这一轮结束随时清掉它。`PermissionRequest` 到达时它说的那个工具已经在一个窗口内结束了（它的 `PostToolUse` 超车了），这个推测不出现。
- `notify.other` 的等待画成“可能在等你”；它不会把一个确定的等待降成推测。`notify.idle` 和 `notify.other` 在一轮已结束时都不算等待（scenario 11）。
- `wait.long`：授权框弹出、你也在电脑前（或不知道在不在）已经 1 分钟，等的那个调用是命令、浏览或交给帮手这类可能跑很久的调用：你可能已经点了允许、它正在跑。从这一刻起它在**所有**界面上都不再是“等你”，而是“可能已在运行”（`working`，注意力等级 `unconfirmed`，灰色 `?`，不是琥珀色），同事从你桌旁走回自己的位子，手里的文件带着 `?`（`docs/COLLAB.md` 的 `longRun`）。已经发过的“等你”通知不再重发；同一个授权框再报一次也不会变回“等你”。那个调用自己的结果（成功 / 失败 / 拒绝 / 打断）、这一轮结束、你的新提示、新的等待都会结束这个状态。你整段时间都不在电脑前（不可能是你批准的）、问你问题、或者写文件这类瞬间完成的调用：仍然是“等你”。其他列是同样一分钟安静本来的结果：没有 hook 的命令一分钟没动静就是推测的等待（`maybeWaiting`），一轮结束 20 秒后从 `done` 变成 `idle`（交付仍在桌上）。
- `interrupt` 和 `stop.error` 不产生交付、不发“完成”动态；`interrupt` 也不发“出错”动态。
- `prompt.other` 之后模型的输出照常让同事回到“工作中”（这是自动继续的一轮），但它不算你交代的任务：不计入轮数，不发“接到新任务”，不清掉桌上的交付。
- `ended` 列：结束以后只有你输入的新提示（晚于结束时刻至少一个乱序窗口）和会话重新开始（`SessionStart`）能让同事回来；其他迟到的信号只补记用量、工具结局和时间线。

## 4. 提示来源分类

`src/main/core/transcript/promptKind.ts` 的 `classifyPrompt` 是唯一的分类函数，转录解析和 hook 映射共用。只有 `human` 会成为 `user.prompt`。

一条用户记录里有多个文字块时，程序或 IDE 加在你输入的文字旁边的上下文块（`<ide_opened_file>`、`<ide_selection>` 等 `<ide_…>` 块，以及下表 `injected` 里列出的程序写入内容）不算提示的一部分；剩下的块合起来才拿去分类。只有上下文块的记录不是提示。

| 分类 | 怎么认出来 |
|---|---|
| `human` | 其余情况：人类在终端、IDE、桌面版、手机远程里输入的提示；转录 `origin.kind` / `turnOrigin` 为 `human`；hook `source` 为 `user`、`sdk` 或缺省；排队后送达的提示（`queued_command`，`commandMode` 为 `prompt` 或缺省） |
| `interrupt` | `[Request interrupted by user…]`：作为“打断”处理，不是提示 |
| `tool_result` | 和 `tool_result` 在同一条记录里的文字；带 `sourceToolUseID` 的记录 |
| `injected` | `isMeta`；`<system-reminder>`、`<local-command-…>`、`<user-memory-input>`、`Caveat:` 等由程序写入的内容；hook `source` 为 `system`；转录 `promptSource` 为 `system` |
| `command` | 斜杠命令（`<command-name>…`、hook 里以 `/命令` 开头的提示）和 `!` 命令模式（`<bash-…>`，排队命令里的 `commandMode` 为 `bash`）；命令展开出来的内容带 `isMeta`，归为 `injected` |
| `sidechain` | 子代理收到的任务（子代理文件，或 `isSidechain: true`）：只记作子代理的任务说明，不算提示 |
| `compaction` | 上下文压缩摘要（`isCompactSummary` / `isVisibleInTranscriptOnly`） |
| `automation` | 定时、循环、轮询唤醒（hook `source` 为 `loop_wakeup` / `schedule_wakeup` / `poll_event`）；后台任务通知（`<task-notification>`、`origin.kind` 为 `task-notification`）；其他会话发来的消息（`origin.kind` 为 `peer`）。排队命令只有 `commandMode` 是这些已知的自动来源之一时才算（`task-notification`、`loop_wakeup`、`schedule_wakeup`、`poll_event`、`peer` 等）；`prompt` 或缺省算 `human`，`bash` 算 `command`，其余算 `unknown` |
| `unknown` | 认不出的来源（不认识的 `origin.kind` / hook `source`，排队命令里不认识的模式）：按“看不懂的信号”处理（表里的 `unknown` 行），不算你交代的任务，也不算在工作的证据 |

## 5. 乱序、重复、时钟偏差

hook 事件的时间是**到达时刻**（每个事件是一个独立的异步进程，可能互相超车）；转录事件的时间是**记录时刻**，同一个文件里顺序可靠，但比 hook 晚 1–2.5 秒才被读到，而且记录时间可能和本机时钟有小的偏差。规则：

- **乱序窗口** `REGISTRY_TIMING.reorderWindowMs` = 2 秒。时间相差不到一个窗口、又来自 hook 或来自不同来源的两个信号，先后顺序不可信。
- **等待不被窗口内的信号解除。** 确定的等待（以及 `PermissionRequest` 的推测，它同样是一个带到达时刻的 hook 信号）开始后一个窗口内到达的工具开始 / 其他工具结束 / 模型输出 / 进展，可能本来就在等待之前：它们不解除等待；在等待还不知道是等哪个工具时，窗口内开始的那个工具就是它等的工具。等待的那个工具自己的结束（批准 / 拒绝）、你的新提示、这一轮结束、会话结束随时都能解除。
- **一轮结束不会关掉下一轮。** 一轮结束信号如果属于上一轮（转录还没读到新的提示，或者 hook 在新提示之后一个窗口内到达、而上一轮还没收到过 hook 的结束），它只结算上一轮（交付计数、出错计数、动态），不关掉现在这一轮；同一个 hook 结束被投递两次时，第二次什么也不做。上一轮迟到的回复文字、迟到的工具结局也记到上一轮：转录在读到新提示之前的行都属于上一轮（不看它们的时间戳，因为转录的时钟可能有偏差）。
- **已结束的一轮不被迟到的行重新打开。** 由另一个来源或 hook 结束的一轮，一个窗口内到达的模型输出 / 工具开始只补记（工具照样计数），不重新打开。
- **重复的信号只算一次**：同一个工具的开始 / 结束、同一条消息的用量、同一轮的结束；不同来源 3 秒内报告的两条提示是同一条提示（文字可能因为展开、粘贴占位而不同），同一来源 10 秒内文字相同的两条也是。
- **工具结局只升不降**：先到的“失败”可以被后到的“被拒绝”或“被你打断”更正（出错数随之减一），反过来不行。
- **已结束会话的信号**：见 §3 的 `ended` 列。会话结束时还开着的那一轮，如果它的结束信号或最后的回复在会话结束之后一个窗口内才到，照样结算那一轮（今日交付数、出错数、动态），同事不回来。

`tests/unit/trust/ordering.test.ts` 把一组真实形状的场景按上面的延迟模型随机打乱（hook 延迟 < 1 秒、转录延迟 < 2.5 秒、转录时钟偏差 ±0.9 秒、随机重复投递），在每个安静的检查点比较状态、等级、等待、计数、今日统计、交付和工具结局，要求和按顺序投递的结果完全一样。人的动作（批准、拒绝、回答、新提示）离它回应的请求不到一个窗口时，两种顺序都可能出现，这是已知的限制。

## 6. 所有界面读同一个派生状态

主窗口（列表、顶栏、详情）、挂件、托盘和看板都只通过 `src/shared/attention.ts` 的 `attentionOf` / `buildRoster` / `countAttention` 读状态，`tests/unit/trust/sharedSelector.test.ts` 检查这一点。

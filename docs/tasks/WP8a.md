# WP8a — 数据核心：实时思考、交付与已阅、不下班规则

先读 `docs/tasks/_WP8_common.md`。

## 你拥有
`src/main/core/**`、`src/main/linkage/sdkEvents.ts`（只为 thinking 文本）、`src/main/linkage/hooks/mapping.ts`（如果需要）、`src/shared/events.ts`（只能新增可选字段）、`tests/unit/core/**`、`tests/unit/linkage/sdkEvents.test.ts`、`fixtures/**`（只能新增合成数据）。

## 任务
1. **liveText**（WIDGET.md §1.2）：解析器从 `thinking` 块提取文本（`block.thinking`，为空或被隐藏时不产生文本），给 `assistant.thinking` 事件加可选的 `text`；`assistant.text` 已经有文本。Registry 维护 `AgentSnapshot.liveText`：本轮最新一段非空的 thinking 或 text，空白压缩成一行，最多 240 字；新一轮开始（用户 prompt）时清空。SDK 流里的 thinking 也要接上（`sdkEvents.ts`）。historical 重放同样会重建它（只保留最后一段）。
2. **delivery**（§1.1）：
   - 产生：`turn.end`，`reason` 为正常结束（不是用户打断，不是 error）→ `delivery = { at, durationSec, summary（最后一条 assistant 文本的前几行，空白压缩，≤200 字）, edits, commands（本轮计数）, files（本轮 Edit/Write/MultiEdit/NotebookEdit 的文件 basename，去重，最新的在前，≤5） }`。
   - 清除：`acknowledge(id)`、`acknowledge('all')`、新的用户 prompt 开始新一轮。同事下线时一并丢弃。
   - 子代理：子代理结束不产生 delivery（它的报告属于主管的这一轮）。
   - 用 IPC `agents:acknowledge` 注册（与其他数据类 IPC 放在同一个地方），产生 upsert。
3. **已阅持久化**：userData 下的 `acks.json`：`{ version:1, firstRunAt, acks: { [sessionId]: ackAt } }`，原子写入，防抖，48 小时后清理。启动重放时：轮次结束时间在 `DELIVERY_KEEP_HOURS` 以内、并且晚于 ackAt 的，恢复为 delivery；**文件不存在（首次运行）** 时，把 firstRunAt 设为现在，所有结束时间早于 firstRunAt 的轮次都视为已阅。historical 事件照旧不发 Feed 和通知。
4. **不下班规则**：有 delivery 的同事在 `delivery.at + DELIVERY_KEEP_HOURS` 之前不变成 offline（可以变成 resting）。确定在等的同事维持现有规则（FOLLOWUPS 第 6 项）。超过期限后正常下线，delivery 随之丢弃。
5. **今日交付计数**：给 `OfficeStats.today` 新增可选字段 `deliveries?: number`（今天产生的 delivery 数，不受已阅影响），写进报告。
6. **演示模式**（`model/demo.ts`）：演示同事也要有真实感的 liveText（中英文都有合理的思考短句，比如“先看看 parser 的错误分支怎么处理…”）和交付（摘要、文件），演示里至少有一人处于“拿着文件”的状态、一人举手、一人出错，这样第一次打开就能看到全部状态。挂件在演示模式下也要好看。
7. **测试**：以上每一条都要有单元测试：thinking 为空时的退化、liveText 的截断和换轮清空、delivery 的产生（正常/打断/出错/子代理）、files 去重与上限、acknowledge 的单个和全部、新 prompt 清除、acks 持久化（首次运行 / 重启恢复 / 过期清理 / 损坏文件不崩溃）、不下班规则的边界、今日交付计数。使用合成 fixture。

## 不要做
挂件 UI、引擎、窗口、托盘、`powerMonitor`（这些属于 WP8b / WP8c）。

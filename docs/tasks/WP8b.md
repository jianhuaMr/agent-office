# WP8b — 引擎：姿势小人、按优先级入座、实时气泡、字幕条、专注模式

先读 `docs/tasks/_WP8_common.md`。

## 你拥有
`src/renderer/src/engine/**`、`src/renderer/src/playground.ts`、`src/renderer/playground.html`、`scripts/shot-playground.mjs`、`tests/unit/renderer/engine/**`。

数据字段（`liveText`、`delivery`、`stats.today.deliveries`）由 WP8a 同时在主进程实现。你在 playground 里自己构造带这些字段的快照，不需要等它。

## 任务
1. **`renderFigure` / `FIGURE_SIZE`**（`api.ts` 契约；替换 `index.ts` 里的占位实现）：坐在小桌前的半身像，7 种姿势 `work / think / raiseHand / holdFile / error / idle / sleep`，以及对应的头顶标记（`!`、`?`、`×`、文件、`zZ`）。动画由 `t` 驱动；`still` 时冻结在静止帧，但 `raiseHand` 例外，仍然动。与办公室使用同一套角色美术和外观。需要缓存，供 DOM 侧以 4–6fps 绘制 20 个小人也不卡。在 playground 里提供 `preset=figures` 页面，展示所有姿势和若干外观。
2. **挂件小岛升级**（WIDGET.md §2.1）：
   - 原生尺寸改成 **210×124**：小岛下方增加 14px 的字幕条（字幕在屏幕空间用系统字体绘制）。主进程的 `WIDGET_NATIVE` 由 WP8c 同步修改。
   - **按优先级入座**：使用 `buildRoster`（`src/shared/attention.ts`）。需要我的员工一定有工位；被挤下来的人去沙发或休息区（不要消失）。换座有迟滞：等级至少差一档，并且距离上次换座超过 10 秒。“+N”标签：如果被折叠的人里有需要我的，标签染成琥珀色。
   - 姿势与等级一致：delivered → 坐在工位上**拿着文件**，在被看过之前不去闲逛；maybeWaiting → 小幅举手加 `?`；error → 冒汗加 `×`；完成时的庆祝只做一次（约 1.5 秒）。
   - 气泡：显示 `liveText` 的短句（中文约 14 个字，英文约 24 个字符，截断加 `…`），没有 liveText 时显示活动短语加耗时（例如“运行 npm test · 42 秒”），**不要用“…”气泡代替思考**。同一时刻最多 2 个文字气泡（优先给需要我的员工，其次是 liveText 最近更新的员工），其他人只显示图标。
   - 字幕条：每 5 秒轮换一位工作中员工（`名字：liveText`）；有人需要我时固定显示最急的那一个（`阿蓝 等你授权：Bash npm publish`，用 `waiting.message` 或 `currentTool.summary`）。文字过长时截断，不跑马灯。
   - 右上角徽章：等我的人数（琥珀）和交付数（青绿），为 0 时隐藏。
   - 今日交付计数：小岛上放一个小物件（例如桌上的文件盒或小黑板），显示 `stats.today.deliveries`（字段可选，没有就不画）。
3. **动作预算与专注模式**（§3）：只有需要我的员工保持持续动作；等待超过 2 分钟时加一层很淡的外圈脉冲；闲人的生活动作每人每 40–90 秒最多一次，同一时刻全挂件最多 1 个。`focusMode`：停止闲逛、生活动作和庆祝，打字放慢，需要我的员工照常动。`reducedMotion` 照旧生效。
4. **大办公室同步**（保持一致，成本低）：办公室场景里 delivered 的员工同样拿着文件、留在工位；maybeWaiting、error 的姿势一致；气泡同样显示 liveText 短句（办公室可以放宽到约 20 个字）。
5. **playground 预设**：在 `?scene=widget` 下加 `preset=w1 / w5 / w20`（1、5、20 人；包含 1 个 waiting、1 个 maybeWaiting、1 个 error、2 个 delivered，其余工作中，并且有中文 liveText），以及 `&focus=1`。
6. **截图**（`artifacts/screenshots/wp8/engine-*.png`，透明背景，scale 2）：`widget-w1/w5/w20` 白天（10:30），`widget-w5-night`（22:00），`figures`，`office-showcase`（检查办公室同步）。把每张图缩小到 25% 再看一遍：举手的员工和数量是否依然能看出来（“抬头两秒”）。至少迭代 3 轮，在报告里写每轮改了什么。
7. **测试**：入座优先级和迟滞（纯逻辑）、气泡选择（最多 2 个、优先级）、字幕轮换和固定、截断（中英文宽度）、`focusMode` 下没有闲逛、`renderFigure` 不抛错（node 环境里用守卫）。

## 不要做
React 组件、窗口、主进程（属于 WP8c / WP8a）。

# WP8c — 外壳与挂件界面：三种形态、交互、摆放、回来摘要

先读 `docs/tasks/_WP8_common.md`。

## 你拥有
`src/main/shell/**`、`src/main/ipc.ts`（如需要）、`src/main/index.ts`（只做接线）、`src/renderer/src/ui/widget/**`、`src/renderer/widget.html`、`src/renderer/src/mock/**`、`src/renderer/src/i18n/**`、`src/renderer/src/ui/components/SettingsDialog.tsx`（只改挂件部分）、`src/renderer/src/store/**` 和 `src/renderer/src/ui/App.tsx`（只为“在办公室选中同事即视为已阅”）、`tests/unit/shell/**`、`tests/unit/renderer/ui/**`、`tests/e2e/**`。

依赖：WP8a 正在实现 `agents:acknowledge` 主进程处理和数据字段；WP8b 正在把 `renderFigure` 的占位实现换成带姿势的真实现，并把小岛改成 210×124。你只能调用契约里的接口，不要改它们的文件。在 mock（`src/renderer/src/mock/**`）里自己生成 liveText、delivery、acknowledge，这样在浏览器里就能完整截图。

## 任务
1. **形态切换与窗口**（WIDGET.md §2、§8）：
   - `widget.form` 三种形态共用同一个挂件窗口；`office` 形态继续使用引擎的 widget 场景，`roster` 和 `pill` 是 DOM 加 `<canvas>` 画 `renderFigure`（4–6fps，窗口隐藏时停止）。
   - 窗口大小：office = 原生 210×124 × scale（同步修改 `WIDGET_NATIVE`）；roster 和 pill 按内容通过 `shell:widgetResize` 调整，以锚定的角为准增长，限制在工作区内，忽略没有变化的尺寸。快捷卡片、悬停卡片和回来摘要卡片需要额外空间时，窗口临时变大（透明区域照样点击穿透）。
   - `placement` 用显示器 id、锚定的角和偏移记录；从旧的 `bounds` 迁移；拖动结束（`shell:widgetDragEnd`）时吸附到边缘或角（12px），并重新判定锚定的角；把 `widget:anchor` 推送给渲染进程，让卡片朝屏幕内侧展开。副屏消失时移到主屏的同一个角；副屏回来时恢复。这些逻辑写成纯函数放在 `windowState.ts`，并且要有单测。
   - 首次启用（`placed=false`）时：多屏 → 副屏右下角、`office` 形态；单屏 → 主屏右下角、`roster` 形态。
2. **同事横排与极简状态条**（§2.2、§2.3）：严格按文档实现。使用 `buildRoster` / `countAttention`。卡片的颜色语义与 §1 一致，不靠闪烁；pill 在有人需要我时轻微呼吸，单击展开需要我的列表，鼠标离开 2 秒后收起。20 人时，roster 显示“+N”汇总卡（其中有需要我的人时染成琥珀色）。
3. **交互**（§5，三种形态一致）：悬停卡片（300ms 延迟；实时思考 3 行；等待原因；交付摘要）；单击同事 → 快捷卡片（打开详情 / 标记已阅 / 在终端继续；派活同事的审批加批准和拒绝，调用 `respondApproval`），点开有交付的同事就调用 `acknowledge`；双击同事 → `showMainWindow(id)`；双击空白处 → 切换到下一种形态；右键 → `showWidgetMenu(agentId?)`。原生菜单：同事菜单项（打开详情 / 标记已阅 / 复制恢复命令 / 在终端继续）+ 形态 ▸ + 全部已阅 + 打开办公室 + 专注 ▸（30 分钟 / 1 小时 / 到今天结束 / 关闭，写入 `focusUntil`，到期自动恢复）+ 大小 ▸ + 置顶 + 点击穿透 + 隐藏挂件 + 退出。专注状态传给引擎的 `focusMode`，roster 和 pill 在专注时也冻结非紧急的动画。
4. **回来摘要**（§7）：主进程用 `powerMonitor.getSystemIdleTime()` 每 15 秒检查一次，空闲 ≥ 5 分钟后回来时发送 `ui:returned`（判定逻辑写成纯函数并单测；E2E 下提供一个触发的办法）。挂件显示摘要卡片（10 秒或者到鼠标移开），可以点击各项；`awayDigest=false` 时不显示。
5. **托盘**：菜单里的同事按 `buildRoster` 排序，需要我的同事排在最前，并带上等级标记；tooltip 写“N 人等你 · M 份交付”。
6. **大办公室**：选中一个有 delivery 的同事（列表或画布）时调用 `acknowledge`。设置页的挂件部分新增形态、横排的最大张数、回来摘要的开关。
7. **i18n**：全部新文案都要有中英文。
8. **截图**（`artifacts/screenshots/wp8/ui-*.png`，透明背景，scale 2；用 mock 页面 `widget.html?mock=…` 或者 E2E 下的真实挂件窗口都可以）：三种形态 × 1、5、20 人（同 WIDGET.md §9 的人员构成），悬停卡片、快捷卡片、回来摘要、pill 展开、浅色和深色壁纸背景各合成一张（检查在任何壁纸上都看得清）。每张图缩小到 25% 再看一遍，检查“抬头两秒”。至少迭代两轮。
9. **测试**：placement、吸附、resize 夹紧和锚定、显示器消失与恢复、空闲回来的判定、菜单结构（形态、专注），以及 roster 和 pill 的排序与“+N”逻辑（组件的纯逻辑部分）。E2E：切换形态后窗口尺寸正确、锚定的角不变；右键菜单里有形态切换；点击同事后 acknowledge 生效（E2E 模式下的 demo 或回放）。

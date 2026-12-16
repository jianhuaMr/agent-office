# v0.2.0 数据线：交付核验 + 员工与部门（WP10 数据、WP12 数据）

先读 `docs/tasks/_v020_common.md`：分工、提交、隐私、安全、质量门槛、报告格式都在那里。然后读 `docs/OFFICE.md` §1、§2、§3.4、§6，以及 `docs/TRUST.md` §2.1–2.3。

你拥有：`src/main/**`（`shell/windows.ts`、`shell/widgetMenu.ts` 除外）、`src/preload/**` 和主进程测试。界面线和空间线同时在开发，先基于 mock 和契约。

## 任务

### 1. 交付核验（WP10，OFFICE §2.4）
- 在 registry 现有的 `deliver()` 上扩展，填 `Delivery.kind`、`items`、`text`：
  - `text`：本轮最后一条回复的全文，最多 4000 字。
  - `kind`：用 `primaryKind(items)`，没有文件时是 `note`。只有本轮既没写成功文件、也没有文字回答时，才不产生交付，与现有规则一致。
- **候选路径**只有三个来源（§2.4）：
  1. 成功结束的写入类工具的目标路径。
  2. 成功结束的 Bash 命令里，带文档类扩展名的路径片段。解析要保守：
     - 支持引号、`>`/`>>` 重定向、`--out x.xlsx`、位置参数；
     - 不展开变量、不跟踪 `cd`；
     - 只接受 `deliveryKindOf ≠ 'code'` 的扩展名。
  3. 最后一条回复里带文档类扩展名的路径：反引号、Markdown 链接、裸路径。
- 核验：
  - 路径相对于会话 cwd 解析成绝对路径；
  - 轮次结束时用 `fs.promises.stat` 异步核验：普通文件，`mtimeMs ≥ turnStartedAt − 2000`；
  - 每轮最多 50 个候选、最多保留 20 个 item；按优先级、再按时间排序。
- 核验是异步的：
  - 交付在核验完成（或 1 秒超时）后一次性发布，不要先发一个空的再改；
  - 历史重放时同样核验，文件现在不在了就不算；
  - 演示 agent 不核验。
- 现有的 `files`（基名列表）保留，用来兼容。
- **测试**（合成临时目录）：
  - Write 成功 → `doc`；
  - Write 被拒绝或失败 → 不算；
  - Bash `python gen.py --out 报表.xlsx` 且文件存在、mtime 新 → `sheet`；
  - 回复里提到旧文件（mtime 早于本轮）→ 不算；
  - 只有文字 → `note`；
  - 混合类型时取主物件；
  - 超时。

### 2. `delivery:open`（WP10，OFFICE §2.5 安全）
- 主进程重新校验：路径必须在这个 agent 当前交付的 `items` 里，或者在这个员工 `recent` 记录的 `items` 里。渲染进程给的路径一律不信。
- `action === 'open'` 时还要满足 `canOpenWithDefaultApp(path)`，否则拒绝。打开前再 `stat` 一次，不在了就抛出可识别的错误码（例如 `ENOENT`），界面据此提示“文件已不在原处”。
- `reveal` 用 `shell.showItemInFolder`。
- `demo://` 路径和演示员工一律拒绝。
- 测试覆盖：伪造路径、越权 staffId、不允许打开的类型、文件已删除。

### 3. 员工与部门（WP12，OFFICE §1.2–1.3、§3.4）
新建 `src/main/core/staff/`，模块划分自己定，但纯逻辑和 I/O 必须分开：纯逻辑做成纯函数并有单测，I/O 只在一个 store 类里。

- **持久化**：
  - `staff.json` 放在用户数据目录（E2E 下是临时目录）；
  - 带 `version` 字段；
  - 原子写（先写临时文件再 rename），防抖 1 秒，退出时 flush；
  - 读到损坏的文件时备份为 `staff.json.bad-<时间>`，然后重新开始，不能崩溃。
- **部门键**：
  - 从 cwd 往上找最近的含 `.git` 的祖先，不越过主目录、也不包括主目录本身；
  - 结果按 cwd 缓存，异步；
  - 临时类目录（主目录本身，桌面、下载、系统临时目录及其子目录）→ `temporary: true`，永远在临时项目组（area 4）。
- **绑定**（§1.2）：
  - 会话 → 员工的绑定持久化；
  - 选最小的、没被其他在场会话占用的席位，没有就招聘；
  - 绑定在会话生命周期内不变；
  - 结果写进 `AgentSnapshot.staffId`、`departmentId`，并且 `displayName` = 员工名字、`avatarSeed` = 员工 seed。
- **实习生**：
  - 按（部门、`subagent_type`、并发序号）绑定，并发序号取同部门同类型在场实习生里最小的空闲号；
  - 外观和名字固定；
  - 档案里的 `tasksDone` 记为交回报告的次数（子代理正常结束）；
  - 实习生不产生交付，与现有规则一致。
- **派活员工**（office origin）同样按 cwd 绑定。
- **名字**：
  - 招聘时同时生成 zh 和 en 两个名字，存在内部；
  - `StaffInfo.name` 输出当前语言的名字，切换语言时推送更新；
  - 用户改过的名字（`customName`）两种语言都用同一个；
  - 全体员工（包括不在场的）名字互不重复：用 `names.ts` 的名单和 `uniqueDisplayName`。
- **头衔**：用 `autoTitle`，`titleSource: 'user'` 时保持不变。
- **统计**（§1.3，口径必须诚实）：
  - `workDays`：有活动的不同本地日期数；
  - `tasksDone`：正常结束的轮次数。每个会话记“已计数到的回合结束时间”去重，重放不会重复计数；
  - `kindCounts`、`recent`（最多 10 条，带核验过的 items）、`lastWorkedAt`；
  - **只统计 `at ≥ recordingSince` 的事件**，不回填。
- **主题**：
  - `themeSource: 'auto'` 时用 `autoTheme(部门名, 部门内所有员工的 kindCounts 之和)`；
  - 只在部门名或 kindCounts 变化时重算；
  - 部门名默认是文件夹名。
- **区分配**（§3.4）：
  - 第一次有活动时分配第一个空闲的常驻区（0–3），并持久化；
  - 满了进 4；
  - 14 天没活动、且没固定的部门，它的区可以让给新部门（只在需要的时候才让）；
  - `departments:edit` 改 `area` 时如果目标被占，就和对方交换。
- **迁移**（第一次运行 v0.2.0，`staff.json` 不存在时）：
  - 历史重放完成后，只为**当前不是 offline 的主会话**招聘；
  - 每个部门内按 `createdAt` 排序，依次占席位 0、1、2…；
  - 名字取会话当前的 `displayName`，seed 取 `avatarSeed`；
  - `settings.nicknames` 中对应的昵称写成 `customName`。迁移后昵称不再从 settings 读取，但 settings 里的数据保留不删。
  - `recordingSince` = 迁移时刻。
- **`agents:rename`**：改为写这个 agent 所绑定员工的名字（等同于 `staff:edit` 的 name）。

### 4. IPC（OFFICE §6.2；契约和 preload 的骨架架构师已经写好，你来实现主进程这一侧）
- `staff:get`、`InitialState.staff`。
- `staff:update` 在目录变化时推送，节流 ≤ 2Hz。
- `staff:edit`、`departments:edit`、`staff:preview(cwd)`：派活对话框用，不产生任何持久化副作用。
- 所有入参在主进程里校验：长度、枚举值、外观索引的范围（以 `APPEARANCE_LIMITS` 为准）。
- **演示模式**：
  - 目录由 `buildDemoDirectory(demoAgents, now, locale)`（`src/shared/demoStaff.ts`）生成，只放内存，不持久化；
  - 演示 agent 带上对应的 `staffId` 和 `departmentId`；
  - 编辑只在内存里生效。

### 5. 测试
- 纯逻辑单测：部门键、绑定（第一个会话永远是同一个人，并发第二个是下一个人，第二天还是同一个人）、实习生、名字唯一和双语、统计去重和 `recordingSince`、区分配和让区、交换、迁移。
- store 测试：原子写、损坏文件、防抖、flush。
- registry 集成：合成 transcript 重放，得到稳定的 `staffId`，交付里有核验过的 items。
- 一条 E2E 冒烟（如果需要动 `tests/e2e/**`，先发消息给 `main` 协调，因为 e2e 归界面线）：
  - 应用启动后 `staff:get` 返回目录；
  - 重启后同一会话仍然是同一个员工。

## 报告里额外写
- `staff.json` 的结构示例（合成数据）。
- 迁移的行为说明。
- 候选路径解析会漏掉、会误报的情况，以及为什么可以接受。

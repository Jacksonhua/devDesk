# Activity 重构概念稿 — 审查笔记与设计说明

- 日期：2026-12-21
- 状态：**概念稿，仅文档与静态设计资产；未改 Activity 产品实现。**
- 概念源文件：[activity-graphite-ledger.html](activity-graphite-ledger.html) / [activity-graphite-ledger.css](activity-graphite-ledger.css)
- 截图：[Daylight 宽屏](activity-graphite-ledger-light.png) · [Graphite 宽屏](activity-graphite-ledger-dark.png) · [详情抽屉](activity-graphite-ledger-drawer.png) · [窄屏](activity-graphite-ledger-narrow.png)

## 1. 现有实现审查

### 1.1 页面与共享 UI

- `apps/desktop/src/pages/ActivityPage.tsx` 目前由 `PageHeader` + 大号「时间范围」面板 + 每事件一张 `activity-card` 组成。`ActivityCard` 直接展示标题、徽标、详情、描述、来源、项目、事件类型、发生/确认时间、时间来源、来源对象 ID，导致每条记录都像审计条目。
- 范围切换仍是 4 个独立按钮（今天 / 昨天 / 本周 / 自定义）并附带很长的范围与时区说明；列表中出现重复的 `activity-card` 解释句。
- 共享设计已于 0041/0042 统一为 Graphite Ledger / Daylight Paper：`apps/desktop/src/design-tokens.css` 提供 `--ds-*` 语义色；`ThemeToggleButton` 已位于 Header 右侧操作区（34×34 图标按钮）；`ui.tsx` 的 `PageHeader` 已统一为 34px 级别页面标题节奏。Activity 仍在使用旧的 `activity-*` 样式和旧卡片结构。
- 右侧抽屉可复用现有 Tasks 详情抽屉的交互形态（约 468px 宽、从右滑入/出现、遮罩、关闭按钮、Escape 关闭、焦点进入并保留），但 Activity 抽屉是**只读**的，不提供修改操作。现有 Task 抽屉在 `TasksPage.tsx` / `styles.css` 中；本概念不修改它。

### 1.2 Activity 数据模型（不改）

`DesktopApi.listActivityEvents()` 返回 `ActivityEvent`（`api.ts` 与 Rust `domain.rs`）：

| 字段 | 含义 / 概念稿的处理 |
|---|---|
| `id` | 内部事件 ID；不在时间线行内展示，完整值在抽屉「Event ID」 |
| `projectId` | 关联 Project；行内只显示项目名，抽屉显示完整归属 |
| `sourceType` | 原始来源类型（`TASK` / `GIT` / `GITHUB` / 未来其他字符串）；行内只用语义图标与项目，原始值在抽屉显示 |
| `sourceId` | Source Object ID；只出现在抽屉「Source Object ID」 |
| `eventType` | 原始事件类型字符串；行内以中文事件标题/图标呈现，完整 raw 值在抽屉显示 |
| `title` | 来源标题或 Task 标题快照；抽屉「原始标题」保留 raw |
| `description` | 来源描述，可能为 null；时间线不重复长篇文案，原始内容进抽屉 |
| `payloadJson` | 受控原始 JSON 文本；若是 Task 状态事件，仍只校验已知状态；抽屉以只读 JSON block 展示原文（null 如实显示） |
| `occurredAt` | **事件实际发生时间**（UTC ms，可为 null）；决定日期分组与行内时间；null 时绝不使用 `collectedAt` 代替 |
| `collectedAt` | **DevDesk 记录/确认时间**（UTC ms）；抽屉明确标注「DevDesk 记录于」；行内已知事件仅在抽屉看，未知事件只显示检测时间。模型中没有单独的 `recordedAt` 字段，本概念不臆造该字段，展示时可把 `collectedAt` 作为「记录时间」 |
| `timeSource` | 发生时间的证据来源，例如 `git_committer`、`github_pr_merged_at`、`github_issue_closed_at`、`user_operation`；只进抽屉「时间来源」 |
| `isBackfilled` | 历史回填标记；行内在项目列下显示「历史回填」，抽屉显示「发生时间来自来源历史记录，不代表 DevDesk 刚刚观察到它」 |
| `dedupeKey` | 去重键；只进抽屉「Dedupe Key」 |

**必须保留的模型规则**（来自 `activityModel.ts` / ADR-0008 / ADR-0021 / ADR-0030）：

- 范围由 `resolveActivityRange` 计算本机日历窗口（今天：本地 00:00–次日 00:00；昨天；本周：周一 00:00–下周一 00:00；自定义：含起止日的本地日历日）。
- `buildActivityView(events, range)`：只有 `occurredAt` 是有限数字且在 `[startMs, endMs)` 的记录进入 `buckets`；桶按本地日期倒序，桶内按 0009 既有比较器（`occurredAt DESC` → `collectedAt DESC` → `id ASC`）排序。
- `occurredAt === null` / 异常值的记录进入 `unknown`，**不受范围影响始终返回**，按 `collectedAt DESC → id ASC` 排序；不进入任何日期桶，不计入 `knownCount`。概念稿保留这一分区并明确「不计入上方日期范围」。
- 搜索 / 类型 / 项目筛选只是展示层过滤；不应回写模型、不改变范围语义。概念稿把筛选同时应用于已知与未知列表：未知记录仍不属于日期范围，只被搜索/类型/项目收窄显示。
- 时间真实性文案必须靠 `occurredAt` / `collectedAt` / `isBackfilled` 与 `timeSource` 判断，不根据 `collectedAt` 推测发生时间。

### 1.3 事件类型与图标映射

当前 Rust 生产者明确的类型（以当前代码为准）：

- Git：`GIT_COMMIT_CREATED`（历史回填可置 `isBackfilled`）、`GIT_CHECKOUT_CHANGED`（occurredAt 未知）、`GIT_WORKTREE_CHANGED`（occurredAt 未知）。
- Task：`TASK_CREATED`、`TASK_STATUS_CHANGED`、`TASK_COMPLETED`、`TASK_DELETED`、`TASK_RESTORED`。
- GitHub：`GITHUB_PR_OPENED`、`GITHUB_PR_UPDATED`、`GITHUB_PR_MERGED`、`GITHUB_ISSUE_UPDATED`（仅带对应 closed_at 的纯关闭变化可有已知 occurredAt；其余未知）。
- 当前没有 `AGENT_*` / `PROJECT_*` 的生产者；Agent 数据尚未接入。图标映射为未来/未知类型保留中性 fallback，概念稿不伪造 Agent/Project 事件行。

概念稿的克制语义图标映射（形状区分类型，色调只表达大类）：

| 类型 | 图标（Lucide 语义） | 色调 |
|---|---|---|
| `GIT_COMMIT_CREATED` | git-commit | 低饱和 Indigo 底/图标 |
| `GIT_CHECKOUT_CHANGED` | git-branch | Indigo；仅检测到时间时用 Amber 提示该边界 |
| `GIT_WORKTREE_CHANGED` | folder-git（或 git-compare） | Indigo / 中性；沿检测时间用 Amber |
| `TASK_CREATED` | circle-plus | Sage 底 |
| `TASK_STATUS_CHANGED` | circle-dot | Sage 底 |
| `TASK_COMPLETED` | check-circle | Sage 底 |
| `TASK_DELETED` / `TASK_RESTORED` | delete / rotate-ccw 一类（后续实现补充） | Sage / 中性 |
| `GITHUB_PR_*` | git-pull-request（merged 用合并/完成形状） | 中性或 Sage（已合并） |
| `GITHUB_ISSUE_UPDATED` | circle-check / issue | 中性 |
| 未知/未来原始类型 | circle-help 一类 | 中性（保留 raw 标题与类型，不硬造语义） |

图标采用 28px 克制色块底，不使用大量彩色 Badge；Amber 只用于时间未知/历史回填等真实提醒语义，不用作装饰。

### 1.4 本机真实数据抽查（只读，不进入截图）

用只读 SQLite 连接抽查当前本机 `activity_events`：共 131 条；`GIT_COMMIT_CREATED` 91 条（均 `is_backfilled`）、`TASK_STATUS_CHANGED` 32 条、`TASK_CREATED` 5 条、`TASK_COMPLETED` 3 条；没有当前 Agent/Project 类型记录。该数字只用于理解真实分布，概念图行是**标注「示例数据」的静态样例**：6 条今天 + 3 条昨天 + 2 条更早 + 2 条未知检测时间，共 13 行，不是把本机真实记录截进概念稿。

## 2. 概念稿设计决策

### 2.1 Header 与工具栏

- Header 与 Overview/Projects 统一：34px「Activity」、短中文描述「查看项目、任务与代码库最近发生的变化。」，右侧 34×34 主题图标按钮 + 刷新按钮。
- 移除 `PageHeader` 的英文 eyebrow（`WORKSPACE / ACTIVITY`）和长说明。替换为单行工具栏：
  - 分段按钮：今天 / 昨天 / 本周 / 自定义（选中态为低饱和 Indigo soft，不使用重色实心按钮）。
  - 搜索输入框（在标题、变化、项目名、原始标题、事件类型中搜索）。
  - 事件类型下拉：全部类型 / Git / Task / GitHub（未来 Agent/Project 类型可同样继承）。
  - 项目下拉：全部项目 / devdesk / todo / 未关联项目（概念样本）。
- 自定义范围在下方出现紧凑起止日期行；选择后仍按本机日历日筛选。原范围摘要压缩成一行：`本周 · 12月21日 – 12月27日` + `11 条活动`（无冗长时区/解释段落）；未知数量在未知分区标题中说明。
- 快捷筛选只影响展示，不改模型、不改范围算法。

### 2.2 时间线主体

- 一条记录从「大卡片」变为台账行：**发生时间列 + 28px 语义图标 + 标题/关键变化 + 右侧项目列**；无逐事件边框、圆角外卡片或阴影，只有极轻行分隔线与日期标题线。
- 日期分组用「今天 / 昨天 / 更早日期」；组头为日期标题 + 横线 + 精确条数。
- 标题始终最高优先级；关键变化（如 `待评审 → 已完成`、`待办 → 进行中`、`main → feature/activity-timeline`）作为第二行，箭头弱化，目标状态加重。
- 项目名放右侧列，Git commit 额外显示短 hash（保留短 hash 业务价值，但不展示完整 40/64 位 OID，也不重复显示「提交哈希」标签）。`isBackfilled` 在项目列下以 Amber 小字「历史回填」提示；日期仍按真实 `occurredAt` 归组。
- 列表不展示事件 UUID、来源 raw 值、raw eventType、时间来源、Source Object ID、dedupeKey、payload JSON 等；这些全部进入详情抽屉。
- 未知发生时间的记录单独放在底部「发生时间未知」区，带一行的范围说明；行内左侧显示「检测 HH:mm」而不是发生时间，图标/时间用 Amber 与已知事件区分；它们不计入所选日期范围，与既有逻辑一致。

### 2.3 详情抽屉

- 点击任意行打开右侧只读抽屉（遮罩、右上关闭按钮；实际实现沿用 Tasks 抽屉：`role=dialog`、`aria-modal`、焦点进入、Tab trap、Escape 关闭、触发点焦点恢复）。桌面宽 468px，窄屏占满可用宽度且内部滚动。
- 顶部：语义图标 + `Git · 提交` 类标签 + 关闭按钮。
- 主体：与时间线一致的标题 → 项目/类型/历史回填上下文 →（回填/未知说明）→ 时间区：
  - 发生于：本地完整时间 + 原始 `occurredAt` UTC ISO；未知时明确显示「发生时间未知」及 `occurredAt = null`。
  - DevDesk 记录于：本地完整时间 + 原始 `collectedAt` UTC ISO。
  - 这两行把 `occurredAt` / `collectedAt` 明确分开；模型没有 `recordedAt` 字段，概念以「DevDesk 记录于（collectedAt）」对应记录/确认时间。
- 「事件信息」保留：事件来源（中文 + raw `sourceType`）、项目、事件类型（中文 + raw`eventType`）、时间来源（raw `timeSource` 或 null）、Source Object ID、Event ID、Dedupe Key。
- 「原始事件信息」保留：原始标题、原始描述（null 显示「无（null）」）、原始 `payload_json` 只读 JSON block（null 显示「无（null）」）；若 Task 事件有 `fromStatus`/`toStatus` 等原始 payload 也原样呈现，不隐藏。
- 底部无需 footer 操作按钮，强调只读。

### 2.4 主题、宽度与无障碍

- 概念稿使用与产品一致的 `--ds-*` 语义名（Daylight Paper 与 Graphite Ledger 两套），Header 主题按钮图标可切换；不需要第二套 CSS 变量或新颜色体系。
- 宽桌面（1440×1360）：左侧侧栏 236px；内容最多 1440px；单行工具栏、单行事件行，标题/变化双行。
- 窄窗口（760px）：顶部品牌 + 换行导航；工具栏分两行（范围 / 搜索，类型 + 项目两列）；事件行变为时间 + 图标 + 标题/变化/项目三行；有完整横向无溢出布局。
- 可访问交互：所有行是原生 `button`（行动目标可键盘 Tab/Enter），用 `aria-label` 说明标题、项目、发生或未知时间；图标有 `aria-hidden`；选中分段 `aria-pressed`；搜索为真实 input；下拉为原生 select；未知图标/时间不只有颜色，附文字「检测」与「发生时间未知」。

## 3. 验收映射（待实施阶段验证）

1. 32+ 活动不形成大卡片 → 平面台账行，无逐条卡片外壳。
2. 日期分组清晰 → 今天 / 昨天 / 更早日期标题 + 数量 + 日期分隔线。
3. 类型易区分 → 表格中的图标/色彩映射 + 来源文字；未知 fallback。
4. 关键变化一眼可见 → 第二行变化状态（before → after）。
5. 完整元数据在抽屉 → 设计见 2.3；含 payload/raw/事件与来源 ID。
6. 时间真实性不变 → 行只以 occurredAt 分桶/显示发生时间；unknown 独立；抽屉明确两个时间与来源；回填标记保留。
7. 与其他页面一致 → Header 高度/字号/操作组、主题按钮、语义 tokens 与抽屉节奏对齐 0041/0042/0050。
8. 多宽度正常 → 1440 宽屏、760 窄屏概念均已渲染并检查；实现阶段再用真实数据验证。

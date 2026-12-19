# Task 逻辑删除、恢复与历史保留（0008）

0008 在 0006／0007 的 Task 看板上交付可撤销的逻辑删除：Task 从默认看板与计数隐藏，仍保留在 SQLite 中；用户可从「已删除 Task…」面板找回并恢复原 Task（同一 UUID、原状态、归属、优先级、日期、完成时间与排序位置）。删除／恢复各自与一条内部 `TASK_DELETED`／`TASK_RESTORED` 事件在同一事务提交；原有 Activity 历史不被修改，默认 Activity 读取在 Task 删除期间隐藏其全部 `TASK_*` 事件，恢复后原样可见。依据为 [PRD Tasks / Activity](../../DevDesk_Documentation/product/PRD.md)、[DATA_MODEL §2.6 / §2.9 / §5](../../DevDesk_Documentation/architecture/DATA_MODEL.md)、[ADR-0017](../../DevDesk_Documentation/adr/0017-task-lifecycle-and-atomic-activity.md)、[ADR-0008](../../DevDesk_Documentation/adr/0008-evidence-backed-activity.md)、[ADR-0020](../../DevDesk_Documentation/adr/0020-task-due-date-is-calendar-date.md) 与 [0009（只读边界）](../../issues/0009-task-activity-timeline.md)。

> 0009 后记：本文件记录 0008 当时“只有 Activity 读取边界、尚无 Activity UI／IPC”的状态。0009 已交付只读 `/activity` 页面与 `list_activity_events` 命令，直接复用 §5 的 `list_visible_activity_events`（未复制／放宽可见性谓词）；当前时间线、范围与未知发生时间行为见 [task-activity-timeline-0009.md](task-activity-timeline-0009.md)。

## 1. 范围与非目标

交付：

- Task 逻辑删除命令与确认 UI；删除不改变 `status` / `completed_at`，不物理移除行，不改写历史事件。
- 独立、按需读取的已删除 Task 列表与恢复入口（Tasks 页头部按钮，不新增导航项）；恢复同一 Task 行并回到原状态列与排序位置。
- 幂等、明确的删除／恢复结果（`changed` 标志）；未知 ID 返回结构化 `task-not-found`；其他 live-only 写入不能悄悄复活已删除 Task。
- `TASK_DELETED` / `TASK_RESTORED` 事件与 Task 变更原子提交（含双向失败注入回滚测试）。
- 可复用的 Activity 读取边界 `activity::list_visible_activity_events`：默认只返回可见事件等；非 `TASK` 来源不因 Task join 被误隐藏；供 0009 及后续页面复用。

明确不做（后续切片）：

- Activity 页面／时间线 UI、日期范围、Today／This Week 分桶、聚合、IPC 命令（0009 拥有；本切片只有 Rust service / repository 读取边界）。
- Overview、待办计数页面或 Needs Attention 的实现（0012／0013）；本切片只定义它们必须遵守的 active-only 读约定。
- TaskLink 表／端点／目标类型（本身也尚未存在）；不创建占位表。未来的 TaskLink 查询必须复用同一隐藏／恢复语义。
- 任何 Task／ActivityEvent 物理删除、清空历史、自动保留期、撤销删除以外的 Undo、通知、后台任务或网络调用。
- 不修改 migration、PRD、ADR；不触碰 `issues/`、`board.html`、任务状态。

## 2. Schema 与 migration 决策

**没有新增 migration，也没有修改任何已发布 migration。** 0006 的 `apps/desktop/src-tauri/migrations/0007_tasks.sql`（SQLx version 7）已创建 `tasks.deleted_at INTEGER`（可空，CHECK `deleted_at IS NULL OR deleted_at >= 0`），并已有 `idx_tasks_status`／`idx_tasks_project` 的部分索引 `WHERE deleted_at IS NULL`。本切片直接使用该列；当前最新 schema 仍是 0026 的 version 9（`0009_github_repos.sql`）。

没有新增表、列、索引或触发器（测试中的失败注入触发器只在临时 SQLite 测试库创建并删除，不是 migration）。没有 TaskLink、通知、AgentSession 等占位表。已删除列表规模在本切片中无分页，按 `deleted_at DESC, id ASC` 走主表；不为此新增索引。

`tasks` 的完整字段（`id, title, description, status, priority, due_date, project_id, created_at, updated_at, completed_at, deleted_at`）与 CHECK 约束保持原样：

- `deleted_at` 为 UTC Unix 毫秒；`NULL` 表示 live。逻辑删除只写 `deleted_at` 与 `updated_at`，不触碰 `status` 或 `completed_at`，因此 DONE 任务仍带原 `completed_at`，CANCELLED 仍无 `completed_at`，删除既不是完成也不是取消。
- `Task` DTO 新增可空 `deletedAt`（Rust `deleted_at: Option<i64>` → camelCase JSON `deletedAt`）。live Task 的读取结果恒为 `null`；只有 `list_deleted_tasks` 与幂等删除／恢复结果可能带时间戳。`Task` 其余字段与 0007 契约不变。

## 3. 生命周期、时间戳与幂等结果

状态只有 `deleted_at IS NULL`（live）与 `deleted_at IS NOT NULL`（已删除逻辑删除）两种；`status` 六状态与删除状态正交。

| 操作 | 条件 | `deleted_at` | `updated_at` | 其他列 | ActivityEvent | 结果 |
|---|---|---|---|---|---|---|
| `delete_task(taskId)` | live | 写 `now` | 写 `now` | 全部保留（含 `status` / `completed_at` / `priority` / `due_date` / `project_id` / `created_at` / 标题／描述） | 恰好一条 `TASK_DELETED` | `changed: true` |
| `delete_task(taskId)` | 已删除 | 不变 | 不变 | 不变 | 无 | `changed: false`（幂等 no-op） |
| `restore_task(taskId)` | 已删除 | 清 `NULL` | 写 `now` | 全部保留；同一 UUID／同一行 | 恰好一条 `TASK_RESTORED` | `changed: true` |
| `restore_task(taskId)` | live | 不变 | 不变 | 不变 | 无 | `changed: false`（幂等 no-op） |
| 任何生命周期命令 | 不存在／空白 ID | — | — | 不写任何行 | 无 | `TaskError { code: "task-not-found" }` |

决策：**实际的删除／恢复都会更新 `updated_at = now`**（Task 行确实发生变化）；重复的幂等调用不写库、不改任何时间戳、不追加事件。实际删除写 `deleted_at = now` 与事件的 `occurred_at = collected_at = now` 使用同一个调用方注入的 `now`；实际恢复同理。没有乐观锁版本列；`BEGIN IMMEDIATE` 串行化并发调用：重复并发删除／恢复中只有第一个 `changed: true`，其余观察到已提交状态后为 `changed: false`（见测试）。

恢复后再删除是同一 Task 行的**新实际操作**：写入新的 `deleted_at`／`updated_at`，追加新的 `TASK_DELETED`（新事件 UUID、新 dedupe key），不会重复创建 Task。Test-only `RAISE(ABORT)` 触发器让事件插入失败时，Task 的 `deleted_at`／`updated_at`（及原状态字段）与事件一起回滚，Task 行数不变；去掉触发器重试成功（删除与恢复两个方向都覆盖）。

### 3.1 读可见性与一致性约定

| 读取 | 返回 | 排序 |
|---|---|---|
| `list_tasks` | 仅 `deleted_at IS NULL` 的 live Task（0007 排序不变） | 优先级权重 DESC（URGENT > HIGH > MEDIUM > LOW > 未设置）→ `due_date` ASC NULL 最后 → `created_at` ASC → `id` ASC |
| `list_deleted_tasks` | 仅 `deleted_at IS NOT NULL` 的 Task（与上者不交） | `deleted_at DESC`（最近删除在前）→ `id` ASC（确定性） |
| `list_visible_activity_events` | 默认可见 ActivityEvent 全集（§5） | 见 §5 |

- 默认看板的六列、列计数、`共 N 个 Task · 已完成 M` 都只从 `list_tasks` 的结果计算；用户删除成功后该 Task 直接从本地 live 列表移除，恢复成功后用返回的 Task 按共享 `sortTasks` 重排。前端 `loadBoard` 与恢复写回都防御性丢弃／不加入 `deletedAt !== null` 的项；即使 `listTasks` 意外混入已删除行，看板与计数也不会包含它。恢复不会重新拉取或创建 Task，仍是同一 UUID，回到原状态列与原优先级／日期／创建时间排序位置。
- `list_tasks`／`update_task`／`set_task_status` 的 live-only 读取（`fetch_task`）都带 `deleted_at IS NULL`：对已删除 Task 调用 `update_task` 或 `set_task_status` 返回 `task-not-found` 且不写任何行，不会悄悄复活或复活成另一状态。
- **供后续页面复用的约定：** Overview 统计、待办计数、Needs Attention 的逾期 Task 查询及未来 TaskLink 列表，都必须使用与 `list_tasks` 相同的 `deleted_at IS NULL` 过滤（或直接复用 active-only 读取）；不得只按 `status` 统计。本切片没有实现这些页面／查询，也不创建 TaskLink；此约定写入文档与 `task_repository.rs` 注释。已删除 Task 的 `TaskLink` 若未来存在应保留并随 Task 隐藏，恢复后重新可见。

## 4. 删除／恢复事件映射与原子性

`delete_task`／`restore_task` 在 `TaskRepository` 的单个 `BEGIN IMMEDIATE` 事务中：读取完整行（含 `deleted_at`，只用于判断幂等）→ 对 live-only 状态写 UPDATE → `insert_task_event`（同一连接）→ `COMMIT`。事件插入失败时任何写都不会提交；不存在事务外事件、fire-and-forget 或扫描推导。

| 实际操作 | 事件类型 | `payload_json` | `dedupe_key` |
|---|---|---|---|
| 实际删除 | `TASK_DELETED` | `{"status":"<当前 status 枚举>"}` | `TASK_DELETED:<taskId>:<eventId>` |
| 实际恢复 | `TASK_RESTORED` | `{"status":"<当前 status 枚举>"}` | `TASK_RESTORED:<taskId>:<eventId>` |
| 重复删除／重复恢复（no-op） | 无事件 | — | — |

`payload` 只包含受控的六状态枚举；删除／恢复不改变状态，所以不写 `fromStatus`／`toStatus`。事件信封沿用既有 Task 事件：

- `id`：新 UUID（`TASK_CREATED` 为自然键 `task:<taskId>:created`；其他每个实际操作事件用自己的 UUID 组成唯一 dedupe key，因此同一毫秒或恢复后再次删除也不会冲突）。
- `source_type = 'TASK'`，`source_id = Task UUID`，`description = NULL`。
- `title`：操作当时的 Task 标题快照；`project_id`：操作当时的 Project 归属（可空）。后续标题／归属编辑或恢复不改写旧行；后续新事件使用新快照。
- `occurred_at = collected_at = now`（分别存储；DevDesk 用户操作同步确认）；`time_source = 'user_operation'`，`is_backfilled = 0`。
- 0006／0007 的创建、状态流转、完成事件类型与 payload 完全不变；编辑标题／描述／Project／优先级／日期仍不产生事件。没有从状态表反推或回填。

隐私：Task 标题／描述只存在于 SQLite 与本切片返回给 UI 的数据中，不写日志；Task IPC／service 不调用 logger。错误仍为固定中文 `TaskError { code, message }`，没有新增错误码，不回显原始 SQL；未知／空白 ID 与 live-only 操作命中已删除 Task 返回既有的 `task-not-found`。

## 5. 默认可见 Activity 读取契约（供 0009 复用）

新增通用 Rust 读取边界（无 IPC、无 UI）：

- `src-tauri/src/activity_repository.rs`：`ActivityRepository::list_visible_events() -> Result<Vec<ActivityEvent>, sqlx::Error>`；
- `src-tauri/src/activity.rs`：`list_visible_activity_events(&Database) -> Result<Vec<ActivityEvent>, TaskError>`（`TaskError` 的 `From<sqlx::Error>` 提供固定 `database-error`）；0009 可据此添加 typed IPC／详情与日期过滤，不影响本切片。
- `domain::ActivityEvent`（serde camelCase）字段：`id, projectId, sourceType, sourceId, eventType, title, description, payloadJson, occurredAt, collectedAt, timeSource, isBackfilled, dedupeKey`。`payloadJson` 是原样受控 JSON 文本；`isBackfilled` 为布尔（库中 0/1）。

**可见性规则（默认读取）：**

```sql
WHERE e.source_type <> 'TASK'
   OR EXISTS (SELECT 1 FROM tasks t WHERE t.id = e.source_id AND t.deleted_at IS NULL)
```

- `source_type = 'TASK'` 的事件仅在其 Task 行存在且 `deleted_at IS NULL` 时可见。逻辑删除期间该 Task 的全部 `TASK_*` 历史（创建、流转、完成、删除／恢复事件）都隐藏；恢复同一 Task 后同一批行原样重新可见，不修改 `id / title / payload_json / occurred_at / collected_at / 来源归属`。V1 无物理删除，因此「Task 行不存在的孤儿 TASK 事件」只可能来自绕过应用的数据；默认读取也隐藏它们，避免把无法归属的 Task 历史当作有效时间线。本切片不修改、不迁移这些行。
- 其他来源（`AGENT / GIT / GITHUB / SYSTEM` 以及未来来源）**始终可见**，即使其 `source_id` 文本恰好等于某个已删除 Task 的 UUID；过滤按 `source_type` 判断，不做裸 ID join，不误伤非 TASK 来源。没有针对 GitHub／Agent 的特判。
- 排序（确定性，新操作在前）：已知 `occurred_at` 在前、`occurred_at IS NULL` 的未知发生时间观察在最后；已知按 `occurred_at DESC`，再按 `collected_at DESC`，再按 `id ASC`。0009 仍负责按本地日期分桶及把未知发生时间单独表达；该排序不改变 ADR-0008 的语义：未知 `occurred_at` 保持 `NULL`，绝不用 `collected_at` 填充。
- 纯读：不写、不改写、不删除、不合成 ActivityEvent；原始行在 Task 删除／恢复前后保持完全相同（测试逐字段比较）。
- **未来 TaskLink：** 若后续实现 TaskLink 读取，Task 侧关联必须同样以 Task 的 `deleted_at IS NULL` 为默认过滤条件，并在恢复后重新出现；关联行本身不删除。本切片不建 TaskLink 表、不新增占位目标类型。

## 6. IPC / typed API

| Tauri command | `DesktopApi`（`src/api.ts`） | 结果 |
|---|---|---|
| `list_deleted_tasks` | `listDeletedTasks(): Promise<Task[]>` | 仅已删除 Task，按 §3.1 排序；纯读，无事件 |
| `delete_task(taskId)` | `deleteTask(taskId): Promise<TaskLifecycleResult>` | 实际删除：`{ task, changed: true }`；已删除：`{ task, changed: false }` |
| `restore_task(taskId)` | `restoreTask(taskId): Promise<TaskLifecycleResult>` | 实际恢复：`{ task, changed: true }`；已 live：`{ task, changed: false }` |

`TaskLifecycleResult` 的 JSON 为 `{"task": Task, "changed": boolean}`；`task` 始终是请求状态下的持久化 Task（自身带 camelCase `deletedAt`）。`Task` 既有字段不变并新增 `deletedAt: number | null`。0007 的 `list_tasks / create_task / update_task / set_task_status` 签名与排序不变。`TaskError` 现有 code 集合不变（`task-not-found` 覆盖未知／空白 ID 与已删除 Task 上的 live-only 操作），没有新增错误码。

## 7. UI 流程与可访问性

入口仍在唯一 AppShell 的 `/tasks`；没有修改 `navigation.ts`、`App.tsx` 或新增导航项。`TasksPage` 复用共享 `Modal`、`Button`、`StatePanel`、`StatusBadge` 与既有 tokens；仅新增布局 CSS（`.task-lifecycle-*`、`.task-deleted-*`），没有新色值／设计系统／远程资源。

- **删除入口：** 每张 live Task 卡片操作区在「编辑」旁新增 ghost 按钮「删除」（可访问名称 `删除 Task「<标题>」`）。点击后打开共享 `Modal`（标题「删除 Task？」）。确认文案显示 Task 标题，说明它将从看板、列计数与待办统计隐藏；状态、完成时间、内容、Project 归属与原有 Activity 历史都会保留；这是可恢复的逻辑删除，可随时在「已删除 Task…」中恢复；不提供物理删除或历史清理入口。弹窗只有「取消」与「删除 Task」按钮，不调用 `set_task_status`，不与 `CANCELLED` 混淆。
- **删除确认状态：** 未确认时 `deleteTask` 不被调用；取消／Escape／遮罩关闭不产生写入。确认后所有按钮禁用、确认按钮文字变「正在删除…」并显示 pending status；pending 中遮罩／Escape 不关闭。失败时弹窗保持打开、显示 `role="alert"` 的真实错误、卡片与计数保持原样，同一「删除 Task」按钮可重试；成功（含 `changed: false`）后卡片从 live 列表移除，列计数与「共 N 个 Task · 已完成 M」同步更新，显示 `role="status"` 的「已删除 Task…」提示。
- **恢复入口：** Tasks 页头部操作区添加 quiet 按钮「已删除 Task…」（不新增导航项；加载中／未就绪时禁用）。点击打开共享 `Modal`（标题「已删除 Task」，`wide`），每次打开都调用 `listDeletedTasks()` 读取独立列表（不复用 live 列表、不保留过期列表）。
- **已删除面板状态：** 加载中显示 `StatePanel kind="loading"`（「正在读取已删除的 Task…」）；读取失败显示 `StatePanel kind="error"`（「无法读取已删除的 Task」+ 真实错误 + 「重试」），不会把失败当空；成功为空显示「没有已删除的 Task」并说明记录与历史仍保留；非空按 `deletedAt DESC, id ASC` 列出。面板顶部说明逻辑删除、可恢复、历史保留，且没有物理删除或历史清理入口。关闭后重新打开会重新加载；旧的迟到响应不会覆盖更新一次加载的结果（请求序号）。
- **已删除行：** 每条显示标题、原状态 `StatusBadge`（`<raw> · <中文标签>`）、描述（如有）、优先级、截止日期（`<time dateTime=YYYY-MM-DD>`）、Project（归档标注「（已归档）」，未知显示「未知 Project」，无归属显示「未关联」）、`删除于 <本地时间>` 的 `<time dateTime=UTC ISO>`，以及每行 `aria-label="恢复 Task「<标题>」"` 的「恢复」按钮。没有每行删除按钮、没有批量选择。
- **恢复状态：** 点击恢复按钮后该行 `aria-busy`，按钮可访问名称改为 `正在恢复 Task「<标题>」`、文字「正在恢复…」且禁用，所有恢复按钮暂时禁用；pending 中 Escape／遮罩不关闭面板。失败时该项仍留在已删除列表，显示 `role="alert"` 的「恢复失败：…」，错误清除后同一按钮可重试。成功（含 `changed: false`）后该项从已删除列表消失（最后一项恢复后显示空态），同一 Task 以原 UUID 回到原状态列并按现有四级排序回到原位，live 计数更新，显示 `role="status"` 的「已恢复 Task…」提示。恢复不调用 `createTask` / `setTaskStatus`。
- **键盘／焦点／响应式：** 复用共享 `Modal` 的 `role=dialog`、`aria-modal`、`aria-labelledby`、初始聚焦、Tab 焦点陷阱、Escape 与焦点归还；按钮是原生 `button`，`aria-label` 含 Task 标题；共享可见焦点环沿用。`ui-page-actions` 可换行；≤560px 时头部操作按钮纵向铺满、已删除项恢复按钮全宽；长标题／描述／日期 `min-width:0` 与 `overflow-wrap:anywhere`，不撑破 500px 布局（CSS 规则审查与 jsdom 结构测试；真实窗口走查仍由控制器合并后执行）。

## 8. 测试与 TDD 证据

### Rust（真实临时 SQLite）

`apps/desktop/src-tauri/tests/tasks.rs` 由 27 个增至 **38 个**集成测试，新增 11 个 0008 测试：

1. `soft_delete_keeps_the_same_row_and_fields_hides_it_and_survives_reopen`：删除后原始行仍在、`deleted_at` 写入、标题／描述／状态／优先级／日期／Project／`created_at`／`completed_at` 全保留；live 列表为空、deleted 列表含同一 Task；`update_task`／`set_task_status` 对已删除返回 `task-not-found` 且零写入；事件信封／payload／dedupe；`TaskLifecycleResult` JSON；关库重开后状态、列表、事件与隐藏行为保持。
2. `soft_delete_and_restore_keep_cancelled_status_without_completion`：CANCELLED 删除／恢复后仍 CANCELLED、`completed_at` 恒空、无 `TASK_COMPLETED`；事件 payload 为 `{"status":"CANCELLED"}`。
3. `soft_delete_and_restore_keep_done_completion_without_a_new_completion_event`：DONE 删除／恢复保留原 `completed_at`，只有原一条 `TASK_COMPLETED`，恢复不重新完成。
4. `restore_preserves_identity_fields_project_priority_due_date_and_sort_position`：恢复同一 UUID、标题／描述／Project／优先级／日期／`created_at`，原四级排序位置完全恢复，Task 总行数不增。
5. `deleted_task_list_is_separate_and_ordered_by_deleted_at_desc_then_id_asc`：live 与 deleted 列表不交；deleted 排序 `deleted_at DESC, id ASC`（同时间按 id）；重复删除 no-op 不改变 `deleted_at`／顺序／事件数；恢复移除列表项；再次删除按新时间重排。
6. `repeated_delete_and_restore_are_idempotent_and_redelete_is_a_new_operation`：重复删除／恢复 `changed:false`、Task 结果与原行完全一致、无新事件；恢复后再删除 `changed:true`、新 `deleted_at`／事件 UUID／dedupe、同 Task 行数 1；再次恢复同样新事件；未知／空白 ID 为 `task-not-found` 零写入；最终 5 条事件 dedupe 唯一。
7. `delete_and_restore_events_snapshot_operation_time_title_and_project_with_controlled_payloads`：先编辑标题／Project 后删除，`TASK_DELETED`／`TASK_RESTORED` 使用操作时快照与归属、payload／dedupe 正确；原 `TASK_CREATED` 的标题／Project 快照不被改写；后续编辑不改写旧事件。
8. `delete_and_restore_roll_back_with_their_event_when_activity_insert_fails_and_retry_succeeds`：临时 `BEFORE INSERT ON activity_events` 触发器下，删除与恢复分别使事件插入失败 → Task 行（`deleted_at`／`updated_at`／状态／`completed_at`）与事件同时回滚、可见性不变；移除触发器后分别重试成功。
9. `visible_activity_hides_deleted_task_history_and_restore_brings_back_the_same_rows`：3 条历史删除前可见 → 删除后可见列表为空、原始 4 行完整 → 恢复后原 3 条 `ActivityEvent` 逐字段等于删除前（id／title／payload／occurred_at／collected_at），并多出删除／恢复两条；再次删除全部再次隐藏，原始历史只增加新事件。
10. `visible_activity_read_keeps_non_task_sources_and_orders_known_times_before_unknown`：GIT／GITHUB／AGENT／SYSTEM 始终可见（含 `source_id` 与已删除 Task UUID 相同的 GIT 事件）；已删除 Task 的 TASK 事件与孤儿 TASK 事件隐藏；已知 `occurred_at DESC` → `collected_at DESC` → `id ASC`、未知 `occurred_at` 最后；`ActivityEvent` camelCase JSON 契约（`payloadJson` 原样、`isBackfilled: false` 等）。
11. `concurrent_duplicate_deletes_and_restores_emit_exactly_one_event_each`：8 个并发删除只有 1 个 `changed:true`、一条 `TASK_DELETED`、全部返回同一 deleted Task；8 个并发恢复只有 1 个 `changed:true`、一条 `TASK_RESTORED`、Task 行数仍 1；期间可见 Activity 同步隐藏／恢复为 3 条。

既有测试的必要更新：DTO 契约测试改为断言 `deletedAt` 存在且 live 为 null；所有 `makeTask` 夹具补 `deletedAt: null`；其余 0006／0007 的状态、优先级／日期、排序、schema、迁移升级测试全部保持原断言并通过（无新 migration，schema 测试仍断言精确表集合与无 TaskLink 等边界；最新 migration 版本 9 的既有断言未改）。

### 前端（Vitest + jsdom）

`apps/desktop/src/Tasks.test.tsx` 由 19 增至 **25 个**测试，新增 6 个：

- 删除确认（可恢复／历史保留文案、取消不调用 API、确认后卡片移除、TODO 列清空、总数与 DONE 计数同步、未调用 `setTaskStatus`／`updateTask`／`createTask`、无物理删除／清空按钮、独立已删除列表中的恢复入口）。
- 删除 pending：按钮禁用／文案「正在删除…」、Escape／遮罩不关闭；失败保留卡片、计数与真实错误，重试成功移除。
- 已删除面板：入口不新增导航（h1 仍 Tasks）、按需读取、loading → 空态、空态说明恢复与历史、无删除控件。
- 已删除面板读取失败：`role=alert`、不当作空、不污染看板；重试显示标题／原状态徽标／优先级／截止日期／Project／`删除于` 时间与恢复按钮；关闭后重新打开会重新读取；`loadBoard` 对混入的 deleted 行防御性过滤，看板与计数只含 live Task。
- 删除后从已删除面板恢复：pending 成功后条目消失与空态；同一 `data-task-id` 回到 BACKLOG 原排序位置、描述／日期保留、计数恢复为 4、未新增 Task；卸载重挂载读取 live 列表仍正确、deleted 列表为空。
- 恢复 pending：按钮可访问名称改「正在恢复 Task「…」」并禁用、Escape／遮罩不关闭、条目保留；失败显示错误且条目仍在、看板不出现、计数不变；重试成功回到 REVIEW 列、计数更新、已删除列表空、错误清除。

共享 mock 更新：`App.navigation.test.tsx`、`App.test.tsx`、`Projects.test.tsx`、`StartupRecovery.test.tsx` 的 `DesktopApi` mock 增加 `listDeletedTasks` / `deleteTask` / `restoreTask`；`Tasks.test.tsx` 的 `makeTask` / `makeApi` / `makeStatefulApi` 更新并模拟幂等 deleted 状态。没有删除旧断言。

### 验证命令与结果（本 worktree）

环境：`CARGO_TARGET_DIR=C:\Users\asd11\AppData\Local\Temp\devdesk-sdd-0002\cargo-target-0002`，`CARGO_PROFILE_DEV_DEBUG=0`。

| 命令 | 结果 |
|---|---|
| `pnpm --dir apps/desktop test` | **11 文件、142 个测试通过**（既有 136 + 新增 6） |
| `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` | **167 个 Rust 测试通过**（lib 17 + 集成 150；tasks 集成 38） |
| `pnpm --dir apps/desktop build`（`tsc --noEmit && vite build`） | 通过（2266 modules，`dist/assets/index-*.js` 390.72 kB / gzip 117.45 kB） |
| `cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml -- --check` | 通过 |
| `cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings` | 通过 |

### TDD 红 → 绿

- Rust 先写测试与 helper（并更新 DTO 断言）后运行 `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --test tasks`：**EXIT=101**，`unresolved import devdesk_lib::activity`、`no ActivityEvent in domain`、`no TaskLifecycleResult in domain`、`no delete_task/restore_task/list_deleted_tasks in tasks`（新测试尚未编译）。实现 domain／repository／activity／service／commands 后同命令 **38 passed**。中途两次失败是测试期望的顺序写反（可见 Activity 为 `occurred_at DESC`，创建事件 T0 晚于手工 raw 事件的 350ms），修正期望后通过；不是产品缺陷。
- 前端先写 6 个新测试及 mocks 后运行 `pnpm --dir apps/desktop exec vitest run src/Tasks.test.tsx`：**EXIT=1，6 failed / 19 passed**，失败均为缺少新入口／按钮（如 `Unable to find role="button" name="已删除 Task…"`、`删除 Task「Todo task」`）。实现 typed API、`TasksPage` 两个弹窗与样式后 **25 passed**，全套件 **142 passed**。

## 9. 文件变更与自审要点

新增：`apps/desktop/src-tauri/src/activity.rs`、`activity_repository.rs`、本设计文档；`apps/desktop/src-tauri/tests/tasks.rs` 内新增上述 0008 测试。

修改：`src-tauri/src/domain.rs`（`deletedAt`、`TaskLifecycleResult`、`ActivityEvent`）、`task_repository.rs`（`deleted_at` 读取／列表／删除／恢复、事件）、`tasks.rs`（生命周期 service）、`commands.rs`／`lib.rs`（3 个新命令并注册）、`tests/tasks.rs`；`src/api.ts`（`Task.deletedAt`、`TaskLifecycleResult`、3 个 typed 方法）、`src/pages/TasksPage.tsx`、`src/styles.css`、`src/Tasks.test.tsx` 及四个共享 mock 测试文件；`docs/design/task-soft-delete-0008.md`、`docs/design/task-kanban-0006.md`、`docs/design/task-priority-due-date-0007.md`、`docs/design/ui-foundation.md`、`apps/desktop/README.md`。

自审：所有 Task 读／改路径统一过滤 `deleted_at`（除了显式 `list_deleted_tasks` 与幂等 delete/restore 的 row fetch）；恢复保留同一行；`updated_at` 只在真实操作写；事件插入与 Task 更新同连接同事务；非 TASK 来源不被 join 误隐藏；UI 的 live 列表／计数只来自 active 列表并防御性过滤；没有新增 migration／表／TaskLink／通知；没有硬删除、清空、自动保留期、网络调用或真实 AppData 使用。

## 10. 已知限制与后续

- 没有 Activity 时间线 UI、日期范围／分桶、IPC 命令、Overview 计数或 Needs Attention 逾期查询；本切片只交付可复用读取边界与必须遵守的 active-only 过滤约定。
- 没有 TaskLink 表／目标类型；未来 TaskLink 的隐藏／恢复须复用 §3.1 语义。
- 已删除列表未分页／搜索／排序切换；固定 `deleted_at DESC, id ASC`。`deleted_at` 没有新增部分索引。
- 没有恢复冲突处理（例如 Task 原 Project 被归档仍合法保留归属；Project 不硬删除）。没有跨窗口实时同步／乐观锁；同一窗口通过 pending 禁用避免重复提交，跨窗口重复请求由后端幂等与 `changed` 处理。
- 响应式与键盘行为通过共享 `Modal` 既有实现、CSS 规则和 jsdom 测试覆盖；按约束**未启动真实 Tauri／WebView2 窗口**（控制器合并后走查）。未修改 PRD／ADR；未触碰 `issues/`、`board.html` 或任务状态。

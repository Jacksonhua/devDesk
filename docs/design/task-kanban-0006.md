# Task 看板与原子活动写入（0006）

0006 在唯一 AppShell 内把 `/tasks` 的诚实占位页替换为真实的个人 Task 看板：创建、编辑标题／描述／Project 归属，并在固定六列间自由移动；每次真实创建、流转、完成都在同一个 SQLite 事务里写入对应内部 `TASK_*` ActivityEvent。依据为 [PRD Tasks](../../DevDesk_Documentation/product/PRD.md)、[DATA_MODEL §2.6 / §2.9](../../DevDesk_Documentation/architecture/DATA_MODEL.md)、[ADR-0017](../../DevDesk_Documentation/adr/0017-task-lifecycle-and-atomic-activity.md) 与 [ADR-0020](../../DevDesk_Documentation/adr/0020-task-due-date-is-calendar-date.md)。

> 0007 后记：本文件保留 0006 当时切片的范围、schema 与验收记录。其中「优先级／截止日期恒为 NULL、不可编辑、按 created_at/id 排序、无日期校验」等限制已由 0007 扩展；当前行为、API 签名、严格日期校验与排序 tie-breaker 见 [task-priority-due-date-0007.md](task-priority-due-date-0007.md)。0006 的六状态语义、`completed_at`、原子 `TASK_*` 事件与 Project 归属规则仍然有效。

> 0008 后记：本文件保留 0006 当时的范围与「deleted_at 仅预留、无删除／恢复」限制。0008 已实现可恢复的逻辑删除与恢复，`Task` DTO 新增可空 `deletedAt`；实际删除／恢复各原子写一条 `TASK_DELETED`／`TASK_RESTORED` 事件，默认 Activity 读取在删除期间隐藏该 Task 的全部 `TASK_*` 事件、恢复后原样可见。当前行为、读取约定与测试见 [task-soft-delete-0008.md](task-soft-delete-0008.md)。

> 0009 后记：本文件关于「无 Activity 历史查询 API／Activity 页面」的限制已由 0009 解除：`/activity` 是只读时间线，`list_activity_events` 复用 0008 的可见性读取边界；事件生产者仍只有 0006–0008 的 Task 原子写入，没有新增扫描或补造。范围、未知发生时间与映射见 [task-activity-timeline-0009.md](task-activity-timeline-0009.md)。

## 1. 范围

本切片交付：Task 的 SQLite 持久化、Tauri IPC、`/tasks` 看板、创建与编辑弹窗、六状态任意流转、`completed_at` 语义、内部 `TASK_CREATED` / `TASK_STATUS_CHANGED` / `TASK_COMPLETED` 事件的原子写入，以及真实临时 SQLite 与前端交互测试。不接入任何外部 Agent、GitHub 或网络数据；页面没有 Project 时也可用。

明确不做（归属后续切片）：优先级／截止日期的编辑、排序（0007）；逻辑删除与恢复（0008）；TaskLink 与任何关联对象（0020 起）；Activity 页面／时间线／事件查询 API；通知或 Needs Attention；搜索、筛选、分页、拖拽；Project 合并／拆分；任何 Task 或 ActivityEvent 的物理删除或历史清空入口。

## 2. 数据模型与 Migration

新增且由本任务只新增一个 migration：`apps/desktop/src-tauri/migrations/0007_tasks.sql`（SQLx version 7）。合并期间 0024 已占用 version 6（`0006_github_auth.sql`），因此 Task 迁移在合并时重编号为 0007；0001–0006 未修改，本迁移只建两张新表与索引，不改写任何既有表、列或行。v5 旧库升级到最新 v7 时保留 `persistence_checks`、`projects`、`project_paths`、`project_path_git_snapshots`、`project_repos`、`sources`、`source_sync_records`、`source_sync_coverage` 的全部既有行（见 §7）；0024 的 GitHub 连接表与 0006 Task 表共存。

### 2.1 `tasks`

列顺序：`id, title, description, status, priority, due_date, project_id, created_at, updated_at, completed_at, deleted_at`。

| 列 | 约束与语义 |
|---|---|
| `id` | TEXT 主键，内部 UUID。 |
| `title` | TEXT NOT NULL；trim 后 1–200 个字符（应用层与 DB CHECK 都校验，按字符不按字节）。应用层写入的是 trim 后的标题。 |
| `description` | 可空 TEXT；非空时最多 10000 个字符；省略或纯空白规范化为 SQL NULL；非空白文本保留用户原文。 |
| `status` | TEXT NOT NULL DEFAULT `'BACKLOG'`，CHECK 六值 `BACKLOG / TODO / IN_PROGRESS / REVIEW / DONE / CANCELLED`。 |
| `priority` | 可空 TEXT，CHECK 只允许 `LOW / MEDIUM / HIGH / URGENT`；`NULL` 表示未设置（不是 LOW）。0006 从不写入非 NULL，编辑／排序归 0007。 |
| `due_date` | 可空 TEXT，本机日历日期（ADR-0020，不是 UTC 时间戳）。0006 从不写入，也未发明日期校验；归 0007。 |
| `project_id` | 可空 TEXT，`REFERENCES projects(id) ON DELETE RESTRICT`。最多直接归属一个 Project；NULL 合法。Project 仅由用户归档，应用没有硬删除入口，RESTRICT 是最终完整性防线。 |
| `created_at` / `updated_at` | INTEGER NOT NULL，UTC Unix 毫秒。 |
| `completed_at` | 可空 INTEGER。表级 CHECK `(status = 'DONE') = (completed_at IS NOT NULL)`：DONE 必须有完成时间，其他状态（含 CANCELLED）绝不能有。 |
| `deleted_at` | 可空 INTEGER，仅为 0008 逻辑删除预留；0006 从不写入、不暴露端点或 UI，但所有读取都防御性过滤 `deleted_at IS NULL`。 |

索引：`idx_tasks_status(status) WHERE deleted_at IS NULL`、`idx_tasks_project(project_id) WHERE deleted_at IS NULL`。Task 当前状态表是事实源；不存在 `task_events` 等派生表。

已定决策：归档（ARCHIVED）的 Project 仍可被选为 Task 归属，并在选择器与卡片上标注「（已归档）」。归档表达用户对 Project 的分组意图，不代表 Project 不存在或被删除；Task 与它的关联保留。选择器从不猜测或自动分配 Project；表单始终包含显式的「未关联」。

### 2.2 `activity_events`

按 DATA_MODEL §2.9 建最小通用表，0006 只写 `TASK_*` 事件，没有周期扫描、没有从 Task 表补造历史：

`id, project_id, source_type, source_id, event_type, title, description, payload_json, occurred_at, collected_at, time_source, is_backfilled, dedupe_key`。

- `id` 为 UUID 主键；`project_id` 可空，`REFERENCES projects(id) ON DELETE RESTRICT`。
- `source_type` CHECK `AGENT / GIT / GITHUB / TASK / SYSTEM`；Task 事件恒为 `TASK`。
- `source_id` 非空（Task 事件为 Task UUID）；`event_type` / `title` 非空 TEXT；`description` / `payload_json` 可空 TEXT。
- `occurred_at` 可空 INTEGER（其他来源的发生时间可能未知；检测／确认时间不能填进去）；`collected_at` INTEGER NOT NULL。
- `time_source` 可空 TEXT；`is_backfilled` INTEGER NOT NULL DEFAULT 0 CHECK 0/1；`dedupe_key` 可空 TEXT。
- 索引：`idx_activity_events_dedupe_key` 为 `UNIQUE(dedupe_key)`（SQLite 语义下多个 NULL 允许）；`idx_activity_events_project_occurred(project_id, occurred_at)`；`idx_activity_events_source_occurred(source_type, occurred_at)`。

没有创建 TaskLink、通知／通知规则、AgentSession、GitHubRepo、GitHub PR/Issue 等表。

## 3. Task 生命周期与 `completed_at`

六个状态固定按 `BACKLOG → TODO → IN_PROGRESS → REVIEW → DONE → CANCELLED` 展示；顺序只是建议，不是状态机。服务接受任意 `(from, to)`，包括 `DONE ↔ CANCELLED`、`REVIEW → BACKLOG` 等任意跳转（19 个 Rust 集成测试中的 30 个有序不同状态对逐一验证）。

| 动作 | `status` | `completed_at` | `updated_at` |
|---|---|---|---|
| 创建 | 恒为 `BACKLOG` | NULL | 操作时间 `now` |
| 目标为 `DONE`（来自任意非 DONE 状态，含 CANCELLED） | `DONE` | `now`（每次重新进入都写新的完成时间） | `now` |
| 离开 `DONE` 去任意非 DONE 状态（含 CANCELLED） | 目标状态 | NULL | `now` |
| 非 DONE → 另一个非 DONE（含进入 CANCELLED） | 目标状态 | NULL | `now` |
| 目标等于当前状态（任意状态，含重复 DONE / CANCELLED） | 不变 | 不变 | 不变（完全不写库） |
| 编辑标题／描述／Project | 不变 | 不变（DONE 任务保留原完成时间） | 有实际变化时 `now`；无变化时不写 |
| 0006 的创建／编辑从不写 `priority` / `due_date` | — | — | 数据库为 NULL |

`CANCELLED` 从不被视为完成，也绝不携带 `completed_at`（服务层显式写 NULL，DB CHECK 二次保证）。`list_tasks` 按 `created_at ASC, id ASC` 返回稳定顺序。

## 4. ActivityEvent 映射、时间字段与原子性

Task 服务（`tasks.rs` 做输入校验与编排，`task_repository.rs` 持久化）对每次**实际**的 Task 操作在同一个 `BEGIN IMMEDIATE` 事务中写 Task 行与一条事件；不存在事务外事件、fire-and-forget 或后台反推。

| 操作 | 结果状态 | 事件（恰好一条） | `payload_json` |
|---|---|---|---|
| 创建 Task | `BACKLOG` | `TASK_CREATED` | `{"status":"BACKLOG"}` |
| 任一非 DONE 状态 → `DONE` | `DONE` | `TASK_COMPLETED` | `{"fromStatus":"<from>","toStatus":"DONE"}` |
| 任一实际状态变化，目标不是 `DONE`（含离开 DONE、任意跳到 CANCELLED） | 目标状态 | `TASK_STATUS_CHANGED` | `{"fromStatus":"<from>","toStatus":"<target>"}` |
| 同状态重复移动 | 不变 | **无事件** | — |
| 编辑标题／描述／Project、无变化保存 | 不变 | **无事件** | — |

因此每个实际状态变化对应且只对应一条事件：进入 DONE 只有 `TASK_COMPLETED`（不再重复写 `TASK_STATUS_CHANGED`）；其他流转（包括离开 DONE）是 `TASK_STATUS_CHANGED`。没有删除／恢复事件（由 0008 实现）。事件不会被 0006 的任何 API 更新或删除。

事件字段（Task 服务恒为）：

- `id`：新 UUID；`source_type = 'TASK'`；`source_id = Task UUID`；`event_type` 见上表。
- `title`：操作当时的 Task 标题快照（用户撰写内容，仅存在于数据库；不写日志）；`description = NULL`；`payload_json` 只含受控的状态字符串。
- `project_id`：操作当时 Task 的 Project 归属（可空）。之后编辑 Task 的 Project 或标题**不会**改写历史事件；后续新事件使用新的归属与标题快照。
- `occurred_at = now`、`collected_at = now`，分别存于不同列。Task 操作由 DevDesk 在用户操作时同步确认，所以操作时间与确认时间是同一个调用方注入的 `now`（UTC Unix 毫秒）；`time_source = 'user_operation'`，`is_backfilled = 0`。`now` 同时用于 Task 的 `created_at` / `updated_at` / `completed_at`。
- `dedupe_key`：`TASK_CREATED` 为 `task:<taskId>:created`；实际状态变化为 `<EVENT_TYPE>:<taskId>:<eventId>`（事件 UUID）。同一 Task 每次真实流转都有独立事件 UUID，即使两次流转落在同一毫秒或反复回到同一状态也不会冲突；重复的同状态请求在读取 Task 行后即返回，不会到达插入。`id` 与 `dedupe_key` 均唯一。

### 原子性与并发

- `create_task`：`BEGIN IMMEDIATE` → 若 `project_id` 非空，在同一事务内 `SELECT COUNT(*) FROM projects WHERE id = ?`（不存在的 ID 返回 `project-not-found` 且不写任何行；归档 Project 合法）→ 插入 Task → 插入 `TASK_CREATED` → `COMMIT`。任一 SQL 写入失败（含事件插入）时事务回滚，Task 行、`updated_at` 与事件一起消失。
- `update_task`：`BEGIN IMMEDIATE` → 读有效 Task（不存在 `task-not-found`）→ 校验非空 Project 存在 → 无变化直接返回不写库 → 只更新 `title/description/project_id/updated_at`（绝不触碰 `status` / `completed_at`，也不写事件）→ `COMMIT`。非法项目 ID、空／超长标题等使既有行保持不变。
- `set_task_status`：`BEGIN IMMEDIATE` → 读有效 Task → 同状态直接返回（不执行 UPDATE）→ 更新 `status/completed_at/updated_at` → 插入映射事件 → `COMMIT`。事件插入失败时 UPDATE 与事件一并回滚。
- 并发：两个 `BEGIN IMMEDIATE` 写事务由 SQLite 串行化。多个并发重复移动到同一目标时，第一个执行流转并写一条事件，其余读取已提交的新状态后变为同状态 no-op；重复 8 并发移动的测试只产生一个事件。两个不同的并发目标会按获得写锁的顺序各形成一次真实变化与各自事件（UI 在移动期间禁用状态选择，后端无需乐观锁字段）。
- 参数化 SQL：所有值（UUID、标题、描述、Project ID、状态、时间、payload）都通过绑定参数传递；无字符串拼接 SQL 值。
- 测试用 `BEFORE INSERT ON activity_events` 的临时 SQLite `RAISE(ABORT, ...)` 触发器在 Task 写入之后、事件插入时注入失败；没有生产 failpoint 或生产环境行为。测试覆盖创建、普通状态流转、进入 DONE、离开 DONE 四类回滚：Task 行与事件均无单边提交，失败后去掉触发器重试成功。

### 隐私与日志

Task 标题与描述是允许保存的用户撰写 Task 内容，只进入 `tasks` 与事件标题快照，不进入日志。0006 的 Task 命令不调用 logger，也不修改 `logging.rs` 的脱敏规则、数据库 schema 或其他日志调用方；不存在包含 Task 标题／描述或原始 SQL 错误的日志字段。`TaskError` 仅返回固定文案（`invalid-input` / `task-not-found` / `project-not-found` / `database-error` / `database-unavailable`），不回显原始 SQL 错误。

## 5. IPC 与 DTO

前端唯一入口是 `apps/desktop/src/api.ts`；页面不直接访问数据库。

| Tauri command | `DesktopApi` | 说明 |
|---|---|---|
| `list_tasks` | `listTasks(): Promise<Task[]>` | 返回全部未删除 Task，`created_at ASC, id ASC`。 |
| `create_task(title, description, projectId)` | `createTask(title, description, projectId)` | 创建 `BACKLOG` Task + `TASK_CREATED`；`description` / `projectId` 为 `null` 表示未设置／未关联。 |
| `update_task(taskId, title, description, projectId)` | `updateTask(...)` | 仅编辑标题／描述／Project；可把 Project 或描述清为 `null`。 |
| `set_task_status(taskId, status)` | `setTaskStatus(taskId, status)` | 任意状态流转；同状态 no-op。 |

`Task` DTO（camelCase）字段：`id, title, description, status, priority, dueDate, projectId, createdAt, updatedAt, completedAt`。`status` 为原始六值字符串；`priority` / `dueDate` 现在总为 `null`（0007 才会写入）。`deletedAt` 不在读模型中，因为 0006 从不返回已删除 Task。命令的 `status` 参数反序列化为受限枚举；未知状态被 IPC 层拒绝。时间戳全部为 UTC Unix 毫秒（`application::unix_time_ms()`）；`dueDate` 若将来有值是本地日历日期 TEXT，不是时间戳。

## 6. UI 流程与布局

- **路由：** `App.tsx` 的 `tasks` 路由渲染 `pages/TasksPage.tsx`，`PLACEHOLDER_KEYS` 只剩 `overview / activity / agents / github` 四页；`navigation.ts` 与 `AppShell.tsx` 未改，仍只有一个 Tasks 导航入口且 `/tasks` 标记 `aria-current="page"`。其余四个未接入页面仍诚实显示 unavailable。
- **加载／空／错误：** 挂载时并行读取 `listTasks()` 与 `listProjects()`。读取中显示共享 `StatePanel kind="loading"`（「正在读取 Task 看板…」），此时「新建 Task」禁用；任一读取失败显示 `StatePanel kind="error"`（真实错误文案 + 「重试」），不会把失败当空，也不会在 Project 未读到时静默隐藏归属。成功后若没有 Task，显示共享 `StatePanel kind="empty"`（「还没有 Task」）并仍渲染全部六列；Project 列表为空时表单与看板照常可用。
- **看板：** `.task-board` 为六列网格，列顺序固定 `BACKLOG / TODO / IN_PROGRESS / REVIEW / DONE / CANCELLED`，列头同时显示原始状态和中文标签（待整理／待办／进行中／待评审／已完成／已取消）与真实计数。每列是 `section` + 真实 `h2`；卡片是带可访问名称的 `article`（`aria-labelledby` 指向标题 `h3`）。卡片显示标题、完整描述文本（CSS 行数截断，编辑弹窗可看全文）、`Project` 名称或「未关联」、`StatusBadge` 的 `<raw> · <中文标签>`；DONE 卡片显示「完成于 <本地时间>」的 `<time dateTime=UTC ISO>`，CANCELLED 卡片不显示完成时间。
- **状态移动：** 每张卡片上的 `SelectField`（标签 `移动 Task「<标题>」`，确保可访问名称含 Task 标题）列出全部六个状态，`onChange` 显式调用 `setTaskStatus`——不依赖拖拽或颜色，键盘可操作，任何状态到任何状态都可用。没有乐观更新：等待期间该卡片 `aria-busy`、显示「正在保存状态…」、全部状态选择与编辑按钮禁用；成功后以服务端返回的 Task 替换本地行并显示 `role="status"` 的「状态已更新：…」；失败保持原列与原状态，卡片内 `role="alert"` 显示「移动失败：…」，可重新选择重试。选中当前状态不调用 API。
- **创建／编辑弹窗：** 复用共享 `Modal`（`role=dialog`、`aria-modal`、焦点陷阱、Escape／遮罩关闭与焦点归还）、`TextField`、`TextAreaField`、`SelectField`、`Button`。打开时焦点在标题输入框。创建弹窗字段：标题（必填，maxLength 200）、描述（可选，maxLength 10000）、Project（可选：`未关联` + 所有 Project，归档项显示「名称（已归档）」）；Project 为空时显示「还没有已确认的 Project；Task 可以先保持未关联。」。编辑弹窗预填当前值，标题和 Project 可修改，选「未关联」即清空归属。标题空白时前端提示「请输入 Task 标题。」且不调用 API；提交中所有字段与动作按钮禁用，取消／Escape 不关闭；成功后关闭弹窗并显示 `role="status"` 的「已创建 Task。」／「已保存 Task。」；服务端失败时弹窗保持打开、保留全部用户输入并显示 `role="alert"` 的错误，按钮恢复可重试。取消／Escape 关闭时丢弃未提交草稿且不调用 API；重新打开编辑弹窗显示已持久化值。若当前关联的 Project 不在已读列表，弹窗保留一个「未知 Project（保留当前关联）」选项，不会静默清空归属。
- **响应式与视觉：** 仅复用 `styles.css` / `ui.css` 既有 tokens 与共享控件，无新设计系统、无远程资源、无新色值体系。1280 桌面宽度为 6 列；≤1180px 变 3 列、≤860px 变 2 列、≤560px 变 1 列（500px 可用，不产生横向文档滚动；`minmax(0,1fr)`、`min-width:0` 与 `overflow-wrap:anywhere` 防止长标题／描述撑宽）。页内所有主要控件沿用共享可见焦点环。响应式与 500px 走查为 CSS 规则审查与 jsdom 结构测试；按工作流，真实 Tauri/WebView2 窗口走查由控制器合并后执行。
- **成功反馈与数据一致性：** 创建／编辑成功用服务端返回的 Task 更新本地列表，不重新拉取；页面重新挂载（刷新／重启）时重新调用真实 `listTasks()` 读取 SQLite 持久化结果。读操作不产生事件。

## 7. 测试与验证

Rust 集成测试 `apps/desktop/src-tauri/tests/tasks.rs` 新增 19 个真实临时 SQLite 测试（无真实 AppData、无 Git、无网络）：

1. 创建默认 `BACKLOG`、`priority/dueDate/completedAt` 为 NULL、description 空白→NULL、标题 trim；仅一条 `TASK_CREATED`，事件字段信封与 payload 正确；多次读看板不新增事件。
2. 带描述与归档 Project 创建成功，Task 与事件的 Project 归因都是当前归档 Project。
3. 空白／超长标题（含 200/201 个多字节字符边界）与超长描述被拒且不写任何行；恰达上限可用。
4. 不存在 Project 创建失败，无 Task、无事件。
5. 编辑标题／描述／Project、清空描述与 Project、相同值 no-op 不改 `updated_at`，均不新增事件。
6. 更新不存在 Task、空标题、超长字段、不存在 Project 被拒且既有行与事件保持不变。
7. DONE 后编辑标题／描述／Project（含清空 Project）不改变 `completed_at`，不新增事件。
8. 全部 30 个有序不同状态对逐一验证可流转、`completed_at` 规则、每条真实流转恰好一条事件与 payload／事件信封。
9. 同状态重复移动（BACKLOG→BACKLOG、TODO→TODO、DONE→DONE、CANCELLED→CANCELLED）完全 no-op，无时间戳变化、无事件；不存在 Task 报 `task-not-found`。
10. DONE 写入、离开 DONE 清空、CANCELLED 为空、重进 DONE 得到新完成时间（两次不同 `now`）、再次取消／进入；完整事件类型序列与 payload 链。
11. 标题与 Project 编辑不改写历史事件；后续事件使用新的标题／Project 归属快照；清空 Project 不产生事件也不重写历史。
12. 创建时注入活动插入失败 → Task 与事件均回滚；去掉触发器后成功。
13. 普通流转、进入 DONE、离开 DONE 时注入活动插入失败 → 状态／`completed_at` / `updated_at` 与事件一起回滚；之后成功重试。
14. `Database::close` 后重新 `initialize_database`，Task 字段、状态、完成时间与两条事件仍在。
15. `list_tasks` 的 `(created_at, id)` 排序与只读性（不写事件）。
16. 8 个并发重复移动到 DONE 与 8 个并发重复移动到 CANCELLED：全部成功、仅一次真实变化／事件、`completed_at` 与 `updated_at` 只被首个提交写入，dedupe key 唯一。
17. 新 schema 的精确表集合（无 TaskLink／通知／AgentSession／GitHub 表）、两表列顺序、RESTRICT 外键、五个索引；用原生 INSERT 验证状态／优先级 CHECK、DONE↔`completed_at` 双向 CHECK、CANCELLED 无完成时间、`dedupe_key` 唯一且多个 NULL 可共存、`is_backfilled` / `source_type` CHECK。
18. Task DTO 的 camelCase 契约、`status` 原始值、可空字段为 null、无 `deletedAt`；`TaskError` 序列化。
19. version 5 旧库（只跑到 v5 的 Migrator，预置 probes、Project、归档 ProjectPath、Git 快照、ProjectRepo、Source、SyncRecord、Coverage）升级到最新 v7（依次应用 0024 的 v6 `github_auth` 与 0006 的 v7 `tasks`）：health 版本 7 / 七条 migration 成功；所有既有行数与关键字段保留；旧归档 Project 可创建 Task 并写事件；关闭重开后数据仍在。

既有测试的必要更新：`tests/database.rs`、`diagnostics.rs`、`projects.rs`、`project_path_lifecycle.rs`、`project_repo_associations.rs` 的版本／迁移数断言更新到 6，表集合断言加入 `tasks`、`activity_events`，并保留「没有 GitHubRepo／AgentSession／TaskLink／通知等」的边界断言；`projects.rs` 中「扫描／确认不创建 Task 或事件」改为断言新增两表行数为 0（原为断言表不存在）；`sources.rs` 中「scanner 不产生 ActivityEvent」改为断言 `activity_events` 行数为 0，并把原有常量断言改为 `const { assert!(...) }` 以通过新版 clippy（无行为变化）。没有删除有意义的旧断言。

前端 `apps/desktop/src/Tasks.test.tsx` 新增 12 个测试：加载→六列固定顺序与空态、Task 读取错误与重试、Project 读取错误与重试、每状态列归属／DONE 完成文字／非 DONE 无完成文字、创建（标题 trim、描述、Project、pending 禁止关闭、成功反馈与新卡片）、前端必填校验＋服务端失败保留草稿并重试＋无 Project 提示、取消／Escape 不调用 API 且不保留草稿、编辑标题／描述／清空 Project＋pending 禁止关闭、编辑失败保留草稿／取消丢弃草稿／重试成功、通过可访问 select 依次移动 `DONE→CANCELLED→REVIEW→BACKLOG→TODO→IN_PROGRESS`（含同状态不调用、完成视觉、卸载重挂载后读取已持久化状态）、状态移动 pending／错误保持持久化列／重试成功、归档 Project 在卡片与选择器中的标签及仍可关联。`App.navigation.test.tsx` 把 Tasks 从占位数组中移除并新增真实 `/tasks` 路由断言（`listTasks` / `listProjects` 调用、无占位标题、Tasks 为当前项），占位导航测试改从 `/overview` 进入；`App.test.tsx`、`Projects.test.tsx`、`StartupRecovery.test.tsx` 的 `DesktopApi` mock 增加四个 Task 方法。没有新增通知／Agent 假数据。

TDD 过程：

- Rust：先写 `tests/tasks.rs` 并运行 `cargo test --test tasks`，红灯为 `unresolved imports devdesk_lib::domain::{Task, TaskError, TaskStatus}` 与 `could not find tasks in devdesk_lib`（19 个测试尚未编译）；实现 migration、domain、repository、service、commands 后 19 个测试全绿。
- 前端：先写 `Tasks.test.tsx` 并运行 `vitest run src/Tasks.test.tsx`，红灯为 `Failed to resolve import "./pages/TasksPage"`（0 test）；实现 `TasksPage`、类型化 API、路由与样式后 12 个测试全绿。

验证命令（本 worktree，`CARGO_TARGET_DIR=C:\Users\asd11\AppData\Local\Temp\devdesk-sdd-0002\cargo-target-0002`、`CARGO_PROFILE_DEV_DEBUG=0`）：

- `pnpm --dir apps/desktop test` → 8 个测试文件、93 个测试全部通过（原 81 + 新 12）。
- `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` → 105 个 Rust 测试全部通过（lib 12 + database 6 + diagnostics 6 + dialog_permission 1 + installer_config 3 + logging 10 + project_path_lifecycle 12 + project_repo_associations 12 + projects 14 + sources 10 + tasks 19）。
- `pnpm --dir apps/desktop build`（`tsc --noEmit && vite build`）→ 通过。
- `cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml -- --check` → 通过。
- `cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings` → 通过。

未执行真实 Tauri 应用／WebView2 启动（按控制器约束，仅控制器合并后实机走查）。

## 8. 已知限制与后续

- 优先级／截止日期字段在 schema 与 DTO 中存在但恒为 NULL；不能编辑、排序或过滤，等 0007。没有为 `due_date` 添加格式／值校验（按工单不提前发明）。
- `deleted_at` 仅预留；无删除／恢复 API 或 UI，等 0008。0006 的读取已过滤逻辑删除行。
- 无 TaskLink、无 Agent／GitHub 联动、无自动完成、无通知、无 Needs Attention；无活动历史查询 API／Activity 页面；历史事件只在 SQLite 中原子追加，没有对外编辑或删除入口。
- 无搜索、筛选、分页或拖拽增强；个人看板一次读取全部未删除 Task。排序固定 `created_at, id`。
- 两个不同的并发状态目标会按写锁顺序形成两次真实流转和两条事件（没有 `expectedStatus` 乐观锁／版本列）；重复的同目标并发点击是幂等的。UI 通过移动中的禁用状态避免快速重复提交。
- 相对响应式布局由 CSS 规则与 jsdom 交互测试覆盖，未在本切片启动真实窗口做像素级走查；合并后由控制器在 1280／500 宽度走查。
- 未改变 PRD／ADR；无真实产品数据、账号、凭据或外部路径写入测试。

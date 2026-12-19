# Task 优先级、本机日历截止日期与确定性排序（0007）

0007 在 0006 的真实 Task 看板上加入可空优先级、可空本机日历截止日期、创建／编辑／清空、确定性排序与服务端严格校验。依据为 [PRD Tasks §5.4](../../DevDesk_Documentation/product/PRD.md)、[DATA_MODEL §2.6](../../DevDesk_Documentation/architecture/DATA_MODEL.md)、[ADR-0020](../../DevDesk_Documentation/adr/0020-task-due-date-is-calendar-date.md) 与 [ADR-0017](../../DevDesk_Documentation/adr/0017-task-lifecycle-and-atomic-activity.md)。0006 的看板、状态流转、原子 `TASK_*` 事件与 Project 归属语义保持不变。

> 0008 后记：本文件保留 0007 当时的范围与「无逻辑删除／恢复」限制。0008 已加入可恢复的逻辑删除：`Task` DTO 新增可空 `deletedAt`；`list_tasks` 仍是默认 active-only 列表且排序规则不变，已删除 Task 由独立的 `list_deleted_tasks`（`deleted_at DESC, id ASC`）返回，恢复后按本文件的四级排序回到原位置。删除／恢复不改优先级、日期或完成时间，当前行为见 [task-soft-delete-0008.md](task-soft-delete-0008.md)。

## 1. 范围与边界

交付：

- 创建／编辑弹窗可设置**和清空**优先级与本机日历截止日期；卡片和表单诚实显示「未设置」。
- 优先级只允许 `LOW`、`MEDIUM`、`HIGH`、`URGENT` 或 `NULL`；新建默认 `NULL`（未设置，不是 LOW），没有自定义优先级。
- `due_date` 是独立的本地日历日期 TEXT（`YYYY-MM-DD`）；不使用 `due_at`，不把日期转成 UTC 午夜，不通过网络／时间戳换算。
- 服务端严格校验优先级与公历日期；任何字段不合法都整体拒绝、不产生部分更新。
- `list_tasks` 和前端看板使用同一套确定性排序；编辑优先级／日期不新增 ActivityEvent，也不改写历史或 `status` / `completed_at`。

明确不做（归属后续切片）：

- 通知、提醒、截止时间型规则、临近截止警示、逾期徽章、Needs Attention 或后台任务（逾期查询由 0013 实现）。本切片只显示日期数据本身。
- 自定义优先级、具体时刻／时区／结束边界、`due_at` 字段。
- 逻辑删除与恢复（0008）、TaskLink、Activity 查询页面／时间线、搜索／筛选／分页／拖拽、远程或 GitHub 调用。
- 不修改已发布 migration 或 PRD／ADR。

## 2. Schema 与 migration 决策

**没有新增 migration。** 0006 已由 `apps/desktop/src-tauri/migrations/0007_tasks.sql`（SQLx version 7）创建 `tasks.priority`（可空 TEXT，DB CHECK 只允许 `LOW / MEDIUM / HIGH / URGENT` 或 NULL）与 `tasks.due_date`（可空 TEXT）。0007 只使用这两列；没有修改 `0001`–`0008` 中任何迁移，最新 schema 仍为 version 8。

- `priority` 的非法值由 service 先拒绝（结构化错误 `invalid-priority`），DB CHECK 是第二道防线；直接写库的非法值会被 SQLite 拒绝（已有 raw INSERT 测试覆盖四个合法值、NULL、非法大小写／空串／带空格值）。
- `due_date` 没有新增 DB CHECK：SQLite 原生日期约束不能严格表达本项目的公历范围与规范文本规则，因此在**所有写入入口**（创建与更新的应用服务）严格校验；存储层保持 TEXT，按写入值原样保存。NULL 表示未设置。
- DTO 仍为 `Task` 的 camelCase 字段：`priority`、`dueDate`（来自 `due_date`）。没有 `due_at` / `dueAt` 字段；Rust DTO 测试断言 JSON 中不存在 `dueAt`、`due_date` 等键。

## 3. 优先级规则

| 值 | 权重 `rank` | 卡片／选择器显示 |
|---|---|---|
| `URGENT` | 4 | `URGENT · 紧急` |
| `HIGH` | 3 | `HIGH · 高` |
| `MEDIUM` | 2 | `MEDIUM · 中` |
| `LOW` | 1 | `LOW · 低` |
| `NULL`（未设置） | 0 | `未设置` |

- 仅接受精确大写的四个字符串；`null` 在创建／更新中表示未设置。空字符串、大小写变体、带空白、`CRITICAL` 等其他值一律返回 `TaskError { code: "invalid-priority", message }`，不静默映射成 LOW 或 NULL。
- 新建省略或传 `null` → SQL NULL；UI 选择「未设置」发送 `null`。更新时 `null` 清空；项目、标题等字段也一样，**更新是完整可编辑字段集合的替换**，省略可选字段等价于置空。
- 前端选择器与卡片都显示原始枚举值和中文标签；当前没有自定义优先级输入。

## 4. 本机日历日期规则

`due_date` 是 ADR-0020 的本地日历日期：

- 接受形式严格为 `YYYY-MM-DD` 的 10 个 ASCII 字符：4 位年份、`-`、2 位月份、`-`、2 位日期。年份范围 **0001–9999**（`0000` 与 5 位年份拒绝）；月份 1–12；日期必须在当月范围内。
- 公历闰年规则：能被 4 整除且不能被 100 整除，或能被 400 整除。`2024-02-29`、`2000-02-29`、`2400-02-29` 有效；`2025-02-29`、`2023-02-29`、`1900-02-29`、`2100-02-29` 无效；`2024-04-31` 等 30 天月份的 31 日无效。`0001-01-01` 与 `9999-12-31` 是允许的边界。
- `null` 与**精确空字符串** `""` 规范化为 SQL NULL。**不做 trim**：纯空白、前后有空白的字符串拒绝；纯日期之后的任何时间部分（`T00:00:00Z`、空格加时刻）、`Z`、斜杠格式、非补零月日、8 位数字、非 ASCII 数字与其他格式一律返回 `TaskError { code: "invalid-due-date", message }`。前端在日期清空时发送 `null`。
- 值按原字符串保存（TEXT），不做时区转换或 `new Date('YYYY-MM-DD')`。卡片用 `<time dateTime="YYYY-MM-DD">YYYY-MM-DD</time>` 原样显示同一日历日期，不带时刻、时区或剩余天数；日期早于今天也不显示逾期／提醒（那是 0013 的被动查询范围，本切片不实现）。
- 语义与 UTC 时间戳字段分开：`created_at` / `updated_at` / `completed_at` / ActivityEvent 的 `occurred_at` / `collected_at` 仍是 UTC Unix 毫秒；只有 `due_date` 是本机日历日期 TEXT。

## 5. 确定性排序

规范顺序（`list_tasks`、API 返回值与前端列内顺序一致）：

1. **优先级权重降序**：`URGENT(4) > HIGH(3) > MEDIUM(2) > LOW(1) > 未设置(0)`。优先级是主键，优先级更高的 Task 即使截止日期更晚或创建更晚也排在前面。
2. **截止日期升序，未设置最后**：合法的 `YYYY-MM-DD` 字符串按字典序即时间顺序（0001-01-01 最早，9999-12-31 最晚）；SQL 用 `CASE WHEN due_date IS NULL THEN 1 ELSE 0 END ASC, due_date ASC`，前端用纯字符串比较且 `null` 排最后。
3. **`created_at` 升序**（UTC Unix 毫秒，早创建在前）。
4. **`id` 升序**（UUID 文本，ASCII 字典序；SQLite 默认 BINARY 排序，前端 `<` / `>` 字符串比较）。

服务端 SQL 在 `TaskRepository::list_tasks` 中执行同样的四级排序，不依赖插入顺序；前端 `sortTasks` 在加载、创建、编辑、状态移动后用同一比较器重排，因此 live 看板与重新挂载／重启后的列表一致。固定六列 `BACKLOG / TODO / IN_PROGRESS / REVIEW / DONE / CANCELLED` 只是按 `status` 分组；`DONE` 与 `CANCELLED` 不获得额外的优先级／日期排序特例，也不改变状态或完成时间语义。

## 6. API / IPC 变更

| Tauri command | `DesktopApi`（`apps/desktop/src/api.ts`） | 说明 |
|---|---|---|
| `list_tasks` | `listTasks(): Promise<Task[]>` | 返回未删除 Task，按第 5 节排序；纯读，无事件。 |
| `create_task(title, description, projectId, priority, dueDate)` | `createTask(title, description, projectId, priority, dueDate)` | 优先级／日期均可空；创建 `BACKLOG` + 一条 `TASK_CREATED`。 |
| `update_task(taskId, title, description, projectId, priority, dueDate)` | `updateTask(taskId, title, description, projectId, priority, dueDate)` | 完整替换可编辑字段；可把优先级／日期清为 null；同值 no-op。 |
| `set_task_status(taskId, status)` | `setTaskStatus(taskId, status)` | 不变；保留优先级／日期，按既有事件规则原子写。 |

- Rust command 把 `priority` / `due_date` 接收为 `Option<String>` 并交给应用服务校验，因此非法字符串得到结构化 `TaskError`，而不是只靠 IPC 反序列化报错。`TaskError` 新增固定错误码 `invalid-priority` 与 `invalid-due-date`（原 `invalid-input` / `task-not-found` / `project-not-found` / `database-error` / `database-unavailable` 不变）。错误消息是固定中文文案，不回显用户输入或 SQL 原文，不写日志；Task 标题／描述仍只存 SQLite。
- `Task` DTO 原有字段与类型不变；`priority` 现在可为四个值或 null，`dueDate` 现在可为 `YYYY-MM-DD` 或 null。`TASK_CREATED` 的 `payload_json` 保持 `{"status":"BACKLOG"}`（未扩展），所有状态事件类型与 payload 保持 0006 语义。
- 更新时间：任一真实字段变化（标题、描述、Project、优先级、截止日期）在同一事务更新 `updated_at = now`；所有可编辑字段相等时完全不写库，`updated_at` 不变。编辑优先级／日期**不产生 ActivityEvent**，不触碰 `status` / `completed_at`，不改写历史事件的标题／Project 快照或归因。

## 7. 前端流程与显示

- 创建／编辑弹窗复用共享 `Modal`、`TextField`、`TextAreaField`、`SelectField`、`Button`；在 Project 之后新增两个真实字段：
  - `优先级` 原生 `<select>`（label 关联）：`未设置`（值 `""`）、`LOW · 低`、`MEDIUM · 中`、`HIGH · 高`、`URGENT · 紧急`。选择「未设置」即清空并发送 `null`。
  - `截止日期` 原生 `<input type="date">`（label 关联，`YYYY-MM-DD` 值原样进入 state / API，不经过 `Date`）；旁边有「清空日期」按钮，空值时禁用，点击即置空并发送 `null`。输入框提示 0001–9999 与不含时刻。
  - 两个字段在 pending 时禁用；创建／编辑失败时弹窗保持打开并保留标题、描述、Project、优先级、日期全部草稿，`role="alert"` 显示服务端固定错误，重试可用。成功用返回的 Task 直接更新本地列表并按同一排序重排，不重新拉取。
- 卡片新增两行元数据：`优先级`（`URGENT · 紧急` 等或「未设置」）与 `截止日期`（`<time dateTime="YYYY-MM-DD">YYYY-MM-DD</time>` 或「未设置」）。Project 行行为不变；`完成于` 仍是 DONE 的本地时间显示，与日历截止日期分开。
- 视觉只用既有 tokens／共享控件；新增 `.task-card-meta-row` / `.task-card-meta-value` / `.task-card-due-date` 与 `.task-form-optional-grid` / `.task-form-date` 布局规则。窄屏（≤560px）字段纵向堆叠；`min-width: 0` 防止日期长值撑宽。日期控件以 `color-scheme: dark` 跟随深色表面；焦点沿用共享 `:focus-visible`。无新设计系统、新色值体系或远程资源。
- 没有通知、提醒、临近截止／逾期警示、剩余天数或后台规则；卡片对过去日期也只显示日期本身。新增文案在表单说明中明确「不含时刻、不做时区换算，也不会发送提醒」。

## 8. 测试与 TDD 证据

### Rust（真实临时 SQLite）

`apps/desktop/src-tauri/tests/tasks.rs` 从 19 个增加到 **27 个**测试，并新增 `tasks.rs` 内 **5 个**解析器／权重单元测试（lib 单元测试 12 → 17）：

- `create_task_accepts_every_priority_and_valid_calendar_due_date`：四种优先级、闰日（2024／2000／2400）、0001-01-01／9999-12-31、月边界、空 due date→NULL；逐项校验数据库原样存储、DTO、单条 `TASK_CREATED` 原 payload 与事件信封。
- `create_task_rejects_invalid_priority_and_due_date_without_writing_anything`：非法优先级（大小写、空白、`CRITICAL`、空串等）与 30+ 非法日期（平年 2 月 29、世纪年、30 天月 31 日、13 月、时间戳／带时刻、前后空白、0000／5 位年、非 ASCII 数字等）均返回结构化错误且 Task／事件零行。
- `update_task_sets_and_clears_priority_and_due_date_without_events`：四种优先级逐个设置、分别清空优先级／日期、两者都清空、只设日期、同值 later-clock no-op；`updated_at` 只在真实变化更新；无新增事件，原创建事件快照不变。
- `update_task_rejects_invalid_priority_or_due_date_without_partial_writes`：其它字段都改动且有效时，非法优先级／日期／缺 Project／空标题均保持整行、`updated_at` 与事件不变；仅全部有效的一次更新才落库（无部分更新）。
- `priority_and_due_date_edits_preserve_done_completion_and_event_history`：DONE 后编辑标题／Project／优先级／日期保留 `completed_at`、无新事件、历史快照不变；离开 DONE 清空完成时间，CANCELLED 不带完成时间，重进 DONE 写新完成时间；后续状态事件使用新标题／Project，历史行保持；优先级／日期在流转中保留。
- `list_tasks_sorts_by_priority_then_due_date_then_created_at_then_id`：21 个受控 id／created_at 的 Task 覆盖全部优先级、多个 NULL 优先级与 NULL 日期、同优先级同日期的 created_at 与 id tie、0001／9999 边界、尽力打乱插入顺序；断言完整顺序、纯读无事件、关库重开顺序一致。
- `list_tasks_sorting_stays_consistent_after_edits_and_status_moves`：创建顺序与优先级矛盾、DONE／CANCELLED 移动后保留属性且不特殊排序、编辑优先级／日期后全局与列内顺序更新、CANCELLED 列仅按状态分组、事件总数仅来自创建与真实流转。
- `priority_and_due_date_survive_closing_and_reopening_the_database`：优先级／日期创建、编辑、进入 DONE、关闭重开后仍在且顺序一致；清空后再次重开为 NULL；事件数不变。
- 原有 schema 测试新增 raw INSERT：四个合法优先级与 NULL 可存，非法大小写／空串／带空格被 CHECK 拒绝。DTO 契约测试新增 `priority` / `dueDate` 原值、确认无 `dueAt` / `due_date` / `dueDateMs`，以及 `invalid-priority` / `invalid-due-date` 的 `{code,message}` JSON。
- `tasks.rs` 新增 5 个单元测试：闰年／历法合法日期、非法格式与历法日期、空值 vs 空白／带时刻、优先级精确值与权重顺序。

### 前端（Vitest + jsdom）

`apps/desktop/src/Tasks.test.tsx` 从 12 个增加到 **19 个**测试：

- 卡片「未设置」状态、选择器五个选项与「清空日期」初始禁用、原生控件 label 与可聚焦性。
- 创建带 `URGENT` 与 `2024-02-29`：断言 `createTask(..., 'URGENT', '2024-02-29')`、pending 禁用新字段、成功后卡片显示 `URGENT · 紧急` 与 `<time dateTime="2024-02-29">`，不含时间／时区／剩余／逾期文字。
- 编辑弹窗预填并设置／清空优先级和日期、清空后重新打开为未设置、再次设置并断言 `updateTask` 参数（空值发送 null）。
- 服务端 `invalid-due-date` 结构化错误：`role=alert` 显示固定消息，标题／优先级／日期草稿全部保留，Task 仍在原列，重试成功。
- 大型排序测试：每个状态列内全部优先级、多个 NULL、日期有无、created_at 与 id tie、0001／9999 边界，重新挂载后顺序一致；过去日期无逾期／提醒／剩余天数文字。
- 保持排序的 live 流程：状态机 mock 后端（创建 → 编辑提升优先级 → 移入 BACKLOG → 移入 TODO → 解挂重载），每次重排后列内顺序正确且不重新拉取；重载后顺序仍正确。
- 时区健壮性：在 `Pacific/Kiritimati`、`America/Los_Angeles`、`UTC` 下渲染同一 `2024-02-29`，均显示相同 `<time dateTime="2024-02-29">2024-02-29</time>`，不含时刻／时区／前一天／后一天。
- 既有 0006 测试全部保留并更新 `createTask` / `updateTask` 的五个／六个参数预期；`DesktopApi` mock 的新签名随之更新，没有删除断言。

### 验证命令与结果（本 worktree）

环境：`CARGO_TARGET_DIR=C:\Users\asd11\AppData\Local\Temp\devdesk-sdd-0002\cargo-target-0002`，`CARGO_PROFILE_DEV_DEBUG=0`。

| 命令 | 结果 |
|---|---|
| `pnpm --dir apps/desktop test` | 10 个文件、**118** 个测试通过（原 111 + 新 7） |
| `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` | **138** 个 Rust 测试通过（lib 17 + 集成 121；tasks 集成 27） |
| `pnpm --dir apps/desktop build`（`tsc --noEmit && vite build`） | 通过 |
| `cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml -- --check` | 通过 |
| `cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings` | 通过 |

### TDD 证据

- Rust：先更新既有调用到新参数并新增上述测试，尚未实现时运行 `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --test tasks` 得到 **EXIT=101、68 个编译错误**（`this function takes 6 arguments but 8 arguments were supplied` 等，因新参数尚不存在）；实现 domain／service／repository／commands 后同一命令 **27 passed**，全部 Rust 套件 **138 passed**。
- 前端：先更新 mocks／既有断言并写新测试，尚未实现 UI 时运行 `pnpm --dir apps/desktop exec vitest run src/Tasks.test.tsx` 得到 **EXIT=1、11 个失败**（新字段／排序／时区断言失败，旧调用参数仍缺优先级与日期）；实现 API／`TasksPage`／样式后 **19 passed**，全套件 **118 passed**。
- 说明：本次红→绿主要在公开签名扩展后以编译错误（Rust）与断言失败（前端）呈现，没有为排序单独制造一次「已实现后回退」的变异验证。

## 9. 已知限制与后续

- 没有通知、提醒、临近截止警示、逾期徽章或 Needs Attention；逾期查询归 0013，本切片只显示日期数据。
- 没有 `due_at`、截止时刻、时区、当天结束边界或自定义优先级；这些如需引入须另行决策（ADR-0020）。
- 日期格式在应用服务写入时校验；未新增 DB CHECK，绕过应用直接写 SQLite 的无效 `due_date` 文本不被本切片的 schema 阻止（应用不提供该入口，Task 内容只通过 TaskService 写入）。`priority` 另有既有 DB CHECK。
- 更新是完整可编辑字段替换：调用方省略可选字段（反序列化为 `None`）等同于清空；UI 始终发送当前完整草稿。没有 PATCH 语义。
- 未启动真实 Tauri／WebView2 窗口（控制器合并后走查）；响应式与原生日期控件深色外观仅通过 CSS 规则、jsdom 结构测试和构建验证，未做真实像素级或系统日期选择器测试。
- 不实现 0008 逻辑删除／恢复、TaskLink、Activity 时间线／查询 UI、Overview 聚合、搜索／筛选／分页／拖拽或任何远程调用；不修改 PRD／ADR；不触碰 issues、board 或任务状态。

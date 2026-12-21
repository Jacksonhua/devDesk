# Task 活动时间线：只读 Activity 与本地日期范围（0009）

> **0052 后记：** 0041 Graphite Ledger / 0042 Daylight Paper 之后，Activity 已按 [activity-graphite-ledger-0052.md](activity-graphite-ledger-0052.md) 重排视觉与交互：逐事件卡片改为日期分组平面时间线，Header 工具栏加入搜索/类型/项目展示层筛选，完整事件信息移入右侧只读详情抽屉。本文的只读边界、本地日历范围、`occurredAt`/`collectedAt` 语义、未知发生时间独立分区与排序规则保持不变；实现仍复用 `activityModel.ts` 与 `activityFormat.ts`。

0009 在唯一 AppShell 内把 `/activity` 的诚实占位页替换为**只读** Activity 时间线：通过一个新的类型化 Tauri 命令读取 SQLite 中现有 `activity_events` 行，复用 0008 的可见性读取边界，按用户本机日历聚合展示发生时间已知的事件，并把发生时间未知的观察放在独立的“检测到”分区。依据为 [PRD Activity](../../DevDesk_Documentation/product/PRD.md)、[UI_UX_SPEC Activity](../../DevDesk_Documentation/design/UI_UX_SPEC.md)、[ADR-0008](../../DevDesk_Documentation/adr/0008-evidence-backed-activity.md) 与 [ADR-0017](../../DevDesk_Documentation/adr/0017-task-lifecycle-and-atomic-activity.md)。

> 0008 后记：本文档描述的 `ActivityPage`、日期范围分桶与 `list_activity_events` IPC 由 0009 交付；0008 的 `activity::list_visible_activity_events` 查询仍是唯一的可见性／排序规则，未复制、未放宽。

> **0010 后记：** 0009 的只读页面、范围语义、未知时间分区与可见性查询未变。0010 现在由真实 Git Source 采集产生 `GIT_COMMIT_CREATED`（`source_type=GIT`、完整 OID 为 `source_id`、`time_source=git_committer`、回填 `is_backfilled=true`）；`activityFormat.ts` 对 `GIT + GIT_COMMIT_CREATED` 增加聚焦映射，headline 为 `提交「<存储主题>」`，detail 为校验后完整 OID 的前 8 位 `提交哈希 <short>`（非法 OID 不显示短哈希），其余非 `TASK` 来源／事件类型仍按本文通用规则降级。卡片继续分别显示 `occurredAt`（committer 时间）与 `collectedAt`（导入／确认时间），`is_backfilled` 显示“历史回填”徽标及说明，并按 `occurredAt` 本机日历日期分桶；新提交 `is_backfilled=false` 不显示历史徽标。没有新增 Activity 写入口、IPC、字段或 migration 对 0009 行为的改写；完整 0010 设计与限制见 [git-commit-history-0010.md](git-commit-history-0010.md)。本文中“没有 Git 事件生产者／Git 事件仅通用降级”等句子是 0009 当时边界。

## 1. 范围与边界

交付：

- `/activity`（`src/pages/ActivityPage.tsx`）真实只读时间线；`App.tsx` 的 `PLACEHOLDER_KEYS` 从 `overview / activity / agents` 缩减为 `overview / agents`，`navigation.ts` 的 `PlaceholderKey` 同步移除 `activity`；路由仍渲染在同一 `AppShell`／既有 Activity 导航项内，未新增导航入口或第二套壳。
- 新 Tauri 命令 `list_activity_events()`（无参数）与 `DesktopApi.listActivityEvents(): Promise<ActivityEvent[]>`。后端仅调用 0008 的 `activity::list_visible_activity_events` → `ActivityRepository::list_visible_events`。
- 本地日历范围 **今天／昨天／本周／自定义范围**、按本地日期分组、逐日新→旧、确定性排序；发生时间未知的事件单独分区且不计入范围确认计数。
- 受控的 `TASK_*` 事件可读映射；任意未来来源／未知事件类型只用存储的标题、来源、原始类型与描述如实显示。
- 前端加载／空／错误＋重试、刷新、错误提示；不写数据库、不生成事件、不联网、无通知或提醒。

明确不做／不改变：

- **没有 migration**：`activity_events` 与 `tasks` 是 0006 已有的表；当前最新 schema 仍为 0026 的 version 9（`0009_github_repos.sql`）。未修改任何已发布 migration。
- 不增加 ActivityEvent 生产者：Task 服务（0006–0008）的原子事件完全不变；Project 扫描／确认／归档／关联、Source 刷新、Git 观察仍不会写 `activity_events`。没有为新页面创建“首次 Project 确认／未变化扫描／首次导入”事件。
- 不提供任何 ActivityEvent 写／改／删／清空入口、归档、保留期、通知、Needs Attention、AI 摘要、评分、优先级预测或分页／搜索。
- 不实现 Overview、Agents、TaskLink 等其它切片；不修改 PRD／ADR。

## 2. 本地日历范围语义

前端持有一次读取到的完整可见事件快照，范围切换、日期分组都在本地内存中完成；Rust 不做日期过滤。这样“今天”等边界始终按运行窗口的用户本机时区与本地日历决定，而不是按 UTC 日期或数据库所在时区。

所有范围都表示为**半开区间** `[startMs, endMs)`（UTC Unix 毫秒），计算使用本地 `Date` 构造器与本地日历字段（`getFullYear`／`getMonth`／`getDate` 与 `new Date(y, m, d ± n)`），**不**用 `new Date('YYYY-MM-DD')`、`Date.UTC` 或 `toISOString().slice(0, 10)` 决定日期归属。`toISOString()` 只用于 `<time dateTime>` 的机器可读 UTC 值；界面文本用本地时间格式化。

| 范围 | 起始（含） | 结束（不含） | 界面显示 |
|---|---|---|---|
| 今天 Today（**默认**） | 今天本地 00:00 | 明天本地 00:00 | `今天 · YYYY-MM-DD` |
| 昨天 Yesterday | 昨天本地 00:00 | 今天本地 00:00 | `昨天 · YYYY-MM-DD` |
| 本周 This Week | 本周一本地 00:00 | 下周一本地 00:00 | `本周 · 周一开始日期（周一）至 周日结束日期（周日）…至下周一 00:00 结束` |
| 自定义范围 Custom Range | `from` 本地 00:00 | `to` 次日本地 00:00 | `自定义 · from 至 to（含起止日期，按本地日历）` |

- **周一为一周起点**（`(getDay() + 6) % 7` 计算与周一的距离）；“本周”是整个当前本地日历周，包含今天与本周尚未到来的日期（例如周三查看时周日的事件也会按各自日期出现）。跨年周（2026-12-28 周一至 2027-01-03 周日）按本地日历处理。
- **Today** 是完整本地日历日，不是“从当前时刻往前 24 小时”；本周同样不是“最近 7×24 小时”。今日稍晚的事件仍属于今天。
- **Custom Range** 的 `from`、`to` 是仅日期输入（原生 `<input type="date">` 的 `YYYY-MM-DD` 值），两边都包含；不使用 UTC 解析，不涉及时刻。输入经严格解析（正则形状 + 本地日历实际日期校验，例如拒绝 2026-02-30）后构造本地零点。空值提示“请选择开始日期和结束日期。”；格式无效提示“日期格式无效，请使用 YYYY-MM-DD 格式的本地日历日期。”；`from > to` 提示“开始日期不能晚于结束日期。”。**范围无效时不渲染任何日期分组、空态或未知时间分区**，只显示 `role="alert"` 的错误，避免误导为“范围内没有记录”。
- 切换 Custom 时默认开始／结束都是今天；改日期即时生效。切换回 Today／Yesterday／This Week 时保留自定义输入，但只使用所选范围。
- 日期辅助函数用本地日历日加减（`setFullYear(y, m, d + n)` 后置于本地零点），所以夏令时切换日（23/25 小时）的边界仍是本地 00:00；`activityModel.test.ts` 含 2026-03-08（美国春季拨快）本地日／周边界测试，并在 `TZ=America/New_York` 下单独跑过（见 §9）。范围与“今天／昨天”标签在每次渲染（范围切换、刷新）时用当前 `Date.now()` 重新计算；**没有**午夜自动刷新的定时器（已知限制）。
- 当前范围通过按钮 `aria-pressed`、可见的“当前范围：…”文本、local timezone 名称（`Intl.DateTimeFormat().resolvedOptions().timeZone`）与范围语义说明一起表达；四个范围按钮是 `role="group"` 内的原生 `button`，键盘可操作。

## 3. 未知发生时间（`occurredAt === null`）

ADR-0008 要求未知发生时间保持未知，`collectedAt` 只能表达“检测到／确认于”。

- 后端 DTO 原样返回 `occurredAt: null` 与独立的 `collectedAt`；查询排序把未知发生时间放在最后。前端**从不**把 `collectedAt` 写进 `occurredAt`，也不修改事件对象。
- `buildActivityView` 只把 `occurredAt` 是有限数字且构成有效 `Date`、并位于 `[startMs, endMs)` 的事件放进日期分组；`occurredAt === null`（或异常非有限值）一律进入独立的 `unknown` 列表。未知列表**不按范围过滤**：对所有有效范围（今天／昨天／本周／有效的自定义范围）都显示，因为它们是可见观察，不能在切换范围后消失。
- 未知分区标题固定为 **“发生时间未知 · 仅检测到”**，位于全部已确认日期分组之后；说明写明它们没有可确认的发生时间、这里只显示 DevDesk 检测到／确认的时间（`collectedAt`）并按它排序、不属于所选范围、也不代表发生在今天。每条卡片：
  - `发生时间` 行只显示“发生时间未知”，**没有 `<time>` 元素**（`data-time-field="occurred"` 可定位）；绝不显示 `collectedAt` 的日期。
  - `检测到（DevDesk 确认时间）` 行用 `<time>` 显示 `collectedAt` 的本地日期与时间。
  - 顶部有文字徽标“发生时间未知 · 仅检测到”，文章 `aria-label` 也说明“发生时间未知，仅检测到”。
- 计数：`所选范围已确认发生 N 条` 只统计范围内 `occurredAt` 已知的事件；未知事件单独显示“另有 M 条发生时间未知，仅检测到，不计入范围”，不进入任何日期分组计数或“今天已确认”叙事。`活动 day` 分组的 `已确认发生 N 条` 也只含该本地日期内的已知事件。
- 若所选范围内没有已知事件：显示共享 `StatePanel kind="empty"`，标题“所选范围内没有已确认发生时间的记录”，说明“在「所选范围」内没有符合的证据记录。这不代表没有发生；…”。当存在未知观察时，文案明确提示“下方另有 M 条发生时间未知、仅检测到的观察，它们不计入本范围”，未知分区照常渲染。

## 4. 排序、分组与确定性

- **已知发生时间**：`occurredAt` 降序 → `collectedAt` 降序 → `id` 升序（与 0008 的 SQL `ORDER BY (occurred_at IS NULL) ASC, occurred_at DESC, collected_at DESC, id ASC` 一致；前端 `compareKnownActivityEvents` 再做一次防御性稳定排序，即使后端快照顺序异常也能得到同一顺序）。
- **未知发生时间**：`collectedAt` 降序 → `id` 升序（`compareUnknownActivityEvents`）。
- 分组键是该事件的**本地日期** `YYYY-MM-DD`（`localDateKey(occurredAt)`，本地字段格式化，`padStart` 保持 `YYYY-MM-DD`）。日期组按日期键降序（最新日期在前）；组内保持上述事件顺序。读完一次快照后只做过滤／分组，不改变后端返回的行数；范围外的已知事件被排除在已确认分组之外，未知列表独立于范围。
- 日期组标题：若该日期是本地“今天” → `今天 · YYYY-MM-DD`；是本地“昨天” → `昨天 · YYYY-MM-DD`；否则 `YYYY-MM-DD · 周X`（周X 由本地日期对象计算）。因此“本周”中会出现今天／昨天／周X 混合标签，而“今天”范围不会出现“昨天”标签。
- 每个日期分组是一个 `section`，带 `data-date`；标题是 `h2`，数量是文本；事件是 `article`（`data-event-id`、`data-event-type`），`aria-label` 含动作、Task 标题快照、来源、发生时间（或“发生时间未知，仅检测到”），所以同一 Task 标题的多条事件仍有可区分的可访问名称；React `key` 用事件 `id`（后端 UUID 主键唯一）。列表项在 `<ol>` 中。
- **重复与计数**：页面只替换整份快照，不向已有列表追加。范围切换、重渲染不重新请求；刷新／重试重新读取并用新快照整体替换，同一后端结果不会出现重复行；计数由当前快照的数组长度计算。`Activity.test.tsx` 用多次范围切换 + 3 次刷新断言 `data-event-id` 序列稳定且数量等于后端快照（含唯一性）。

## 5. 事件映射与显示

### 5.1 来源与 Project 上下文

- 每条卡片显示：`来源 <本地化标签> <raw sourceType>`（`TASK`→`Task`、`GIT`→`Git`、`GITHUB`→`GitHub`、`AGENT`→`Agent`、`SYSTEM`→`System`；未知原始值原样显示）、`Project`、`事件类型 <raw eventType>`、`来源对象 <sourceId>`、`发生时间`、`DevDesk 确认时间`（未知发生时间时标签为“检测到（DevDesk 确认时间）”）、可选 `时间来源 <raw timeSource>`。
- **Project 名称来自真实 `listProjects()` 结果**（与事件读取并行；`Promise.all`）：解析到则显示 `name`，`status === 'archived'` 时追加“（已归档）”；`projectId === null` 显示“未关联 Project”；非空但列表中找不到显示“未知 Project（未在 Project 列表中找到）”。**不隐藏事件、不伪造名称**。若 `listProjects()` 或 `listActivityEvents()` 任一读取失败，整页显示真实错误（`StatePanel kind="error"` + 原始错误信息 + “重试”），不会渲染缺少 Project 归因的事件；重试同时重读两者。事件 `description` 非空时按纯文本显示（React 转义）；`payloadJson` 从不原样显示。
- `isBackfilled === true` 显示 `StatusBadge` “历史回填”及说明：发生时间来自来源历史记录，不代表 DevDesk 刚刚观察到它；仍分别显示发生时间与确认时间。`timeSource` 非空时显示原始值，`user_operation` 追加“（用户操作）”。不会把回填事件标成实时观察。

### 5.2 Task `TASK_*` 事件（`sourceType === 'TASK'` 且类型受控）

`activityFormat.ts::describeActivityEvent` 只解析受控 payload；`payload_json` 经 `JSON.parse` 安全检查（必须是普通对象）且只读取已知状态字段。状态只接受六个枚举值，输出 `原值 · 中文标签`：`BACKLOG · 待整理`、`TODO · 待办`、`IN_PROGRESS · 进行中`、`REVIEW · 待评审`、`DONE · 已完成`、`CANCELLED · 已取消`。

| eventType | payload | 标题（headline） | 说明（detail） |
|---|---|---|---|
| `TASK_CREATED` | `{"status":"BACKLOG"}` | `创建 Task「<title>」` | `初始状态：BACKLOG · 待整理` |
| `TASK_STATUS_CHANGED` | `{"fromStatus":"TODO","toStatus":"REVIEW"}` | `状态变更「<title>」` | `TODO · 待办 → REVIEW · 待评审`（离开 DONE／跳至 CANCELLED 同为普通状态变更） |
| `TASK_COMPLETED` | `{"fromStatus":"REVIEW","toStatus":"DONE"}` | `完成 Task「<title>」` | `REVIEW · 待评审 → DONE · 已完成` |
| `TASK_DELETED` | `{"status":"IN_PROGRESS"}` | `删除 Task「<title>」（可恢复）` | `删除时状态：IN_PROGRESS · 进行中` |
| `TASK_RESTORED` | `{"status":"DONE"}` | `恢复 Task「<title>」` | `恢复时状态：DONE · 已完成` |

- `title` 是事件存储的 Task 标题快照（不是当前 Task 标题）；`DONE` 在 `TASK_COMPLETED` 中按“完成”呈现。
- **缺失／损坏／类型不符的 payload**：不崩溃、不显示原始 JSON、不编造状态。例如 `TASK_CREATED` 无 `status` → headline 仍由标题快照＋已知事件类型构成，detail 为“初始状态未知（事件数据不完整）。”；`TASK_STATUS_CHANGED` 只有一侧有效时显示有效侧（如 `TODO · 待办 → 变更后状态未知`）并标“状态数据不完整”；两侧都无效时显示“变更前后的状态未知（事件数据不完整）。”；`TASK_COMPLETED` 使用同一转换规则；删除／恢复 payload 无效时显示“删除时状态未知（事件数据不完整）。”／“恢复时状态未知（事件数据不完整）。”。任何非六值状态字符串（例如 `NOPE`、`ARCHIVED`、数字、数组）都不会作为状态显示。
- **未知／未来 `TASK_*` 类型**（如 `TASK_ARCHIVED`）：不用 payload 猜测含义，headline 只用存储的 `title`，detail 为空；仍显示来源 Task、原始 `eventType`、Project 与时间。空标题显示“（无标题）”。

### 5.3 未来／非 Task 来源

`sourceType !== 'TASK'` 的事件（当前数据库允许的 `GIT`／`GITHUB`／`AGENT`／`SYSTEM`，以及未来原始来源）**不做 Task 解释**：headline 恰为存储的 `title`，即使 payload 里碰巧有 `fromStatus`／`toStatus`／`status` 也不读取；detail 为空。卡片仍显示本地化来源与 raw `sourceType`、raw `eventType`、`description`（如有）、Project、发生／确认时间、`timeSource`、回填标记。没有当前 UI 生产者的 GIT/GITHUB 等测试夹具只存在于测试中，未写入任何生产数据，也未假造真实事件。没有 AI 摘要、评分、优先级推断或对未知事件类型的语义猜测。

## 6. API、查询与只读保证

| 层 | 0009 变更 |
|---|---|
| Tauri command | `commands::list_activity_events(state) -> Result<Vec<ActivityEvent>, TaskError>`，无参数；`state.database()` 未就绪返回 `TaskError { code: "database-unavailable", message: "本地数据库尚未就绪，无法读取 Activity。" }`；成功时调用 0008 的 `activity::list_visible_activity_events(&database)`。已在 `lib.rs` 的 `generate_handler!` 注册。 |
| Activity service | `activity::list_visible_activity_events` 保留 0008 签名；仅把数据库错误映射为固定的 Activity 文案（`database-error`），不改查询。 |
| Repository | **未改** `activity_repository.rs`：唯一查询仍是 `WHERE e.source_type <> 'TASK' OR EXISTS (SELECT 1 FROM tasks t WHERE t.id = e.source_id AND t.deleted_at IS NULL) ORDER BY (e.occurred_at IS NULL) ASC, e.occurred_at DESC, e.collected_at DESC, e.id ASC`。未新增/复制可见性谓词。 |
| DTO | 复用 `domain::ActivityEvent`（serde camelCase：`id, projectId, sourceType, sourceId, eventType, title, description, payloadJson, occurredAt, collectedAt, timeSource, isBackfilled, dedupeKey`）；没有新增字段或 migration。 |
| typed API | `src/api.ts` 新增 `ActivityEvent` 接口与 `DesktopApi.listActivityEvents(): Promise<ActivityEvent[]>`；`tauriApi.listActivityEvents` 调用 `invoke<ActivityEvent[]>('list_activity_events')`。所有完整 `DesktopApi` 测试 mock 已补该方法。 |
| UI | `ActivityPage` 只调用 `api.listActivityEvents()` 与 `api.listProjects()`；没有其他 API（无 Task 写方法、无 mutation）。前端不访问 SQLite。范围切换纯粹本地状态计算。 |

**可见性与历史**：所有 `TASK_*` 事件仅在其 Task 存在且 `deleted_at IS NULL` 时可见；逻辑删除期间该 Task 的全部历史（含删除／恢复事件）隐藏；恢复同一 Task 后原始行逐字段不变地重新可见。非 `TASK` 来源不受 Task 删除影响（即使 `source_id` 等于被删除 Task 的 UUID）；孤儿 TASK 行隐藏。0008 的 `visible_activity_*` 集成测试继续覆盖这些情况；0009 新增的 Rust 测试进一步验证重复读取不改 `activity_events` 行数、未知发生时间保持 `NULL`、删除隐藏后恢复原行。

**只读证明**：查询只有 `SELECT`；服务无写入；命令无参数；前端无写按钮／无写 API 调用。`Activity.test.tsx` 在整轮范围切换 + 3 次刷新后断言除 `listActivityEvents` 与 `listProjects` 外没有任何 mock API 被调用，且没有 `button` 出现在时间线卡片/列表内（只有页头刷新、范围切换、重试这些只读控件）。Rust 新测试断言三次读取前后 `activity_events` 的 `COUNT(*)` 不变，DTO 序列完全一致。没有新增事件生产者，Project／Source／Git 流程零改动。

## 7. UI 状态、可访问性与响应式

- 路由 `/activity` 渲染 `ActivityPage`；`PLACEHOLDER_KEYS = ['overview', 'agents']`，`PlaceholderKey` 类型同步收窄；Activity 导航项 `aria-current="page"`，页面唯一 `h1` 为 `Activity`（`PageHeader` eyebrow `WORKSPACE / ACTIVITY`）。不新增导航／壳／设计 token。
- **加载**：`StatePanel kind="loading"`（“正在读取 Activity…”），页头“刷新 Activity”按钮禁用。**错误**：`StatePanel kind="error"`（“无法读取 Activity” + `errorMessage` 原文 + “重试”），不显示范围控件／空态。**空**：`StatePanel kind="empty"` 说明“所选范围内没有已确认发生时间的记录”以及“这不代表没有发生”；不宣称“没有发生”。**成功**：范围面板 + 计数 + 时间线。
- 范围面板复用 `.panel` 与 `Button`（选中 `variant="primary"` + `aria-pressed="true"`，其它 `ghost` + `aria-pressed="false"`）；日期用共享 `TextField type="date"`（可见 label 与 hint）；错误用共享 `.form-message.is-error` + `role="alert"`。加载／错误／空复用共享 `StatePanel`。没有新色值体系：新增 `.activity-*` 规则只做布局，颜色／表面／徽标／字体均取既有 tokens 与共享 `ui.css`（未知发生时间行沿用既有 attention 文字色 `#e6b889`，且同时有文字徽标，不靠颜色）。
- **视觉**：`linear.app` 深色紧凑卡片时间线——范围面板、计数行、按本地日期分组（`h2` 标题 + “已确认发生 N 条”）、竖向卡片流；每卡 `h3` 动作标题、可选说明徽标、状态转换句、元数据（来源／Project／事件类型）、时间（发生与确认分开）、来源对象。没有装饰性渐变、远程字体、图片、CDN 或新依赖。
- **可访问性**：原生按钮／日期输入可键盘操作；字段有可见 label 关联（`htmlFor`／`aria-describedby`）；范围组有 `role="group"` + `aria-label`；范围摘要 `aria-live="polite"`；计数 `role="status"`；错误 `role="alert"`；标题层级 `h1`（页）→`h2`（范围面板、日期组、未知区、StatePanel）→`h3`（事件卡）。事件卡 `article` 的可访问名称含动作、Task 标题／标题、来源与发生时间，标题为真实 `h3`。颜色从不单独承载状态（回填／未知／错误均有文字）。
- **500px 窄窗**（CSS 规则 + jsdom 结构测试审查，真实窗口走查由控制器合并后执行）：`.activity-card`／`.activity-card-head h3`／`.activity-card-meta dt/dd` 等全部 `min-width: 0`，长标题、UUID 与状态值 `overflow-wrap: anywhere`；元数据与时间 `flex-wrap: wrap`；范围按钮 `flex-wrap: wrap`，≤760px 占满宽、≤560px 以 `flex-basis: 40%` 两列换行；`.activity-custom-range` 两列在 ≤560px 变单列；卡片标题 ≤560px 占满一行；≤760px 卡片内边距 12px；`.page-frame` 既有 18px 窄屏内边距。无固定宽度元素或横向滚动容器。`Activity.test.tsx` 有 CSS 断言守卫这些规则，不依赖真实布局测量。

## 8. 测试与验证

### 8.1 新增／更新的自动化测试

| 文件 | 测试内容 |
|---|---|
| `src/activityModel.test.ts`（16） | 本地字段 vs UTC 日期（含跨日边界，按运行区条件断言 UTC 日期真的不同）；严格 `YYYY-MM-DD` 解析与闰年／非法日期；`isKnownOccurrenceTime`（null／NaN／Infinity／超界）；今天／昨天／本周／自定义的半开边界与跨年周；空／畸形／反向自定义范围错误；2026-03-08 本地日／周 DST 边界；本地日期分桶、范围外排除；`occurredAt` 降序→`collectedAt` 降序→`id` 升序与日期组倒序；未知发生时间不进入任何桶、不被填充、始终返回、`collectedAt` 降序→`id` 升序；不修改输入；今天／昨天／周X 标题与范围说明（含周一为起点）。 |
| `src/activityFormat.test.ts`（9） | 六状态中英标签与拒绝非受控值；五种 `TASK_*` 事件的可读映射（创建初始状态、状态变更双向、完成 from→DONE、删除可恢复／删除时状态、恢复／恢复时状态）；null／空／非 JSON／数组／标量／缺字段／错误类型／未知状态字符串的优雅降级且不出现伪造状态；未知／未来 `TASK_*` 类型不猜测含义；任意非 TASK 来源只呈现存储标题、不套用 Task payload 语义；空标题安全占位与原文保留。 |
| `src/Activity.test.tsx`（14，Vitest + jsdom） | 加载→默认 Today（`aria-pressed`、范围摘要、加载禁用刷新、只调用两个读 API、卡片无按钮）；发生／确认时间分别显示（`<time dateTime>` UTC ISO + 本地文本、不同值）；只显示所选范围；环境为空／范围无记录的诚实空态且切换昨天后出现记录；Activity 读取错误可重试；Project 读取失败不当空、不显示无归因事件、重试两者；今天／昨天本地零点边界（含 00:30 本地／前一日 UTC 日期）；本周周一边界、整周、跨日分组与“今天／昨天／周X”标签；自定义起止含两端、反向／空值错误且无结果、修正后恢复；确定性排序（`occurredAt`／`collectedAt`／`id`）、日期组倒序、未知排序与计数；未知区在四种有效范围中始终独立显示、未知卡片没有 occurred `<time>`、检测到时间来自 `collectedAt`、不计入确认计数与空态说明；五种 Task 事件 + 同标题不同可访问名称 + 不出现原始 JSON；畸形／未知 Task payload 与未知 Task 类型降级；GIT／GITHUB／AGENT／SYSTEM 未来事件的标题／来源／raw 类型／描述／回填标记；Project 归档／缺失／null；重复范围切换 + 3 次刷新不重复、不调用任何写 API；键盘原生控件与 CSS 窄屏守卫。 |
| `src/App.navigation.test.tsx` | 占位 `it.each` 移除 Activity（仍覆盖 Overview、Agents，并断言未调用 `listActivityEvents`）；新增真实 `/activity` 路由测试：`h1 Activity`、导航 `aria-current="page"`、无占位标题／文案、真实空态、新 API 被调用一次、无健康／探针调用、无 Task 写 API 调用。其余 8 项断言保留。 |
| 其他 mock | `App.test.tsx`、`Projects.test.tsx`、`StartupRecovery.test.tsx`、`Tasks.test.tsx` 的 `DesktopApi` 工厂补 `listActivityEvents: vi.fn().mockResolvedValue([])`；GitHub/Sources 测试使用局部 `as unknown as DesktopApi`，无需改。没有删除或弱化既有断言。 |
| `src-tauri/tests/tasks.rs`（38→39） | 新增 `visible_activity_read_is_repeatable_pure_and_hides_then_restores_original_history`：真实临时 SQLite，经 Task 服务创建→进行中→完成（3 条事件）＋一条 raw SYSTEM 未知发生时间事件；引用 `commands::list_activity_events` 以保证命令存在（编译期）；连续三次 `list_visible_activity_events` 结果逐字段相同且事件总数仍为 4；断言已知 `occurredAt` 降序 + 未知最后与 `occurred_at: None`／原 `collected_at`；删除后只剩非 TASK 1 条、总数 5；恢复后原始 4 条逐字段仍在 + 2 条新生命周期事件（总数 6），再三读取结果相同。原有 0008 可见性／排序／非 TASK 测试全部保持。 |

### 8.2 命令与结果（本 worktree，`2026-12-19`）

环境：`CARGO_TARGET_DIR=C:\Users\asd11\AppData\Local\Temp\devdesk-sdd-0002\cargo-target-0002`，`CARGO_PROFILE_DEV_DEBUG=0`；Node 24.17.0、pnpm 10.34.9；本机时区 Asia/Shanghai（UTC+8）。

| 命令 | 结果 |
|---|---|
| `pnpm --dir apps/desktop test` | **14 个文件、181 个测试通过**（142 个既有 + `activityModel` 16 + `activityFormat` 9 + `Activity` 14；`App.navigation` 仍为 9，占位用例替换为真实 Activity 用例） |
| `TZ=America/New_York` 只跑三个 Activity 前端文件 | **39 个测试通过**（DST 观察区下本地日／周边界、标题与 UI 夹具保持通过） |
| `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` | **168 个 Rust 测试通过**（lib 17 + 集成 151；`tests/tasks.rs` 39） |
| `pnpm --dir apps/desktop build`（`tsc --noEmit && vite build`） | 通过（2269 modules；`dist/assets/index-B4WlGrYD.js` 403.75 kB / gzip 121.20 kB；`index-C0n5Suck.css` 62.00 kB / gzip 10.03 kB） |
| `cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml -- --check` | 通过 |
| `cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings` | 通过 |

未启动真实 Tauri／WebView2（按控制器约束，真窗口与 1280／500 宽度走查由控制器合并后执行）。未使用真实 AppData／网络。

### 8.3 TDD 红 → 绿

- 前端纯模型：先写 `activityModel.test.ts`（16）与 `activityFormat.test.ts`（9），运行 `pnpm --dir apps/desktop exec vitest run src/activityModel.test.ts src/activityFormat.test.ts` → **2 failed files / no tests**：`Failed to resolve import "./pages/activityModel"` 与 `"./pages/activityFormat"`。实现两个模块后 25 passed；其中一次失败是我的测试期望把同 `collectedAt` 的 id 次序写错（实际按 id 升序 `unknown-b` 在 `unknown-tie-a` 前），修正测试期望后通过——排序实现未改。
- 前端页面：随后写 `Activity.test.tsx`（14）并运行 → **failed：`Failed to resolve import "./pages/ActivityPage"`**。实现 typed API、页面、路由、样式后首轮 8 passed / 6 failed，均为测试本身问题：仓库未安装 `@testing-library/jest-dom`（改用原生 `disabled` 属性断言）、“当前范围”文本被 `<span>` 拆开导致 `getByText` 不匹配（把整句放入同一 span）、计数在时间线 region 之外（改在 `screen` 查询）、以及一个期望用了错误的降级文案（实现输出“事件数据不完整”）。修正后 14 passed / 全套件 181 passed。没有删除、放宽既有断言或为通过测试而改产品行为。
- Rust：`list_visible_activity_events` 是 0008 已交付且已被 2 个集成测试覆盖的读取边界；新命令是薄包装。本次新增的 0009 集成测试先写后跑，首跑仅因测试里 enum 变体大小写写成 `IN_PROGRESS`／`DONE`（应为 `InProgress`／`Done`）编译失败，改正后 39 个 `tasks` 测试通过。**未观察到新 Rust 断言的独立“产品红灯”**（它验证的查询逻辑已在 0008 绿；命令存在性由编译期引用保证）。前端为新行为的红→绿来源。

## 9. 文件变更

新增：

- `apps/desktop/src/pages/activityModel.ts`：本地日历范围解析、日期键、排序比较器、分桶（纯函数）。
- `apps/desktop/src/pages/activityFormat.ts`：受控 `TASK_*` payload → 文案映射与降级。
- `apps/desktop/src/pages/ActivityPage.tsx`：只读时间线页面。
- `apps/desktop/src/activityModel.test.ts`、`activityFormat.test.ts`、`Activity.test.tsx`。
- `docs/design/task-activity-timeline-0009.md`（本文档）。

修改：

- `apps/desktop/src-tauri/src/commands.rs`：`list_activity_events` 命令与 Activity 数据库不可用错误。
- `apps/desktop/src-tauri/src/lib.rs`：注册命令。
- `apps/desktop/src-tauri/src/activity.rs`：模块注释更新，数据库错误文案为 Activity 专用（查询与签名不变）。
- `apps/desktop/src-tauri/tests/tasks.rs`：新增 0009 读取边界测试（+ 导入已有 `list_visible_activity_events` 不变）。
- `apps/desktop/src/api.ts`：`ActivityEvent` 类型、`listActivityEvents` 方法与 `tauriApi` 包装。
- `apps/desktop/src/App.tsx`：`/activity` 真实路由，`PLACEHOLDER_KEYS` 缩减。
- `apps/desktop/src/navigation.ts`：`PlaceholderKey` 移除 `activity`。
- `apps/desktop/src/styles.css`：`.activity-*` 布局与 ≤760／≤560px 规则（复用 tokens）。
- `apps/desktop/src/App.navigation.test.tsx`：占位列表更新 + 真实 `/activity` 路由测试；`App.test.tsx`、`Projects.test.tsx`、`StartupRecovery.test.tsx`、`Tasks.test.tsx`：mock 新增 `listActivityEvents`。
- `docs/design/ui-foundation.md`、`docs/design/task-soft-delete-0008.md`、`apps/desktop/README.md`：当前状态、路由表、API／分层／测试数字与 0009 交叉引用。

**未修改**：任何 migration、`activity_repository.rs` 查询、Task 服务／事件生产者、PRD、ADR、`issues/`、`board.html`、任务状态、依赖清单／lockfile。

## 10. 自审与已知限制

自审：

- 可见性谓词只有 0008 一处，命令与页面都不复制；`TASK` 与非 `TASK` 的区分按 `source_type`，删除隐藏／恢复重现由既有测试 + 新测试双重确认。
- 页面唯一的写入可能是 React 本地状态；无 invoke 写调用、无直接 SQL、无网络请求、无日志调用；刷新不产生事件；Task 标题／描述不写日志。
- 所有未知发生时间路径：后端保持 NULL；DTO 类型 `number | null`；`isKnownOccurrenceTime` 防御非有限值；前端不替换字段；未知卡片无 occurred `<time>`；计数排除；范围无效时整体不渲染以避免误导。
- 回填事件不被标成实时；`timeSource` 原样可见；不把 `collectedAt` 用作发生时间。
- 所有 `TASK_*` 映射的未受控值不会被拼进 UI 状态文案；`payloadJson` 从不原样渲染；未知来源与未知类型只用存储字段。
- 全部旧前端断言保留（仅把 Activity 从占位断言移到新真实断言）；旧后端断言未改；migration 未动。

已知限制／后续：

- 没有自动午夜刷新定时器：页面打开跨过本地零点后，需一次重渲染（切换范围或刷新）才会重算“今天／本周”和当前时间标签。无后台任务。
- 一次读取全部可见事件并在前端分组；V1 无分页／虚拟滚动／搜索／筛选；事件量很大时首屏与内存需未来优化（可能新增后端范围／分页查询，但必须保持本地时区与可见性规则）。
- `listProjects()` 读取失败会让整页进入错误状态（不显示无 Project 上下文的半成品）；没有逐事件的“Project 暂不可用”局部标签。
- 页面没有事件详情弹层；`description`、来源对象 ID、`timeSource` 直接显示在卡片上。`dedupeKey` 不显示。
- “本周”包含本周未来日期的已存储事件（按完整本地日历周定义）；没有“隐藏未来事件”的选项。
- 真实 Tauri/WebView2 启动、像素级 1280／500px 走查与 WebView 原生日期选择器的外观由控制器合并后执行；本切片只做了 jsdom 交互测试与 CSS 规则审查。
- 未实现未来的 Git/GitHub/Agent 事件生产者或更丰富的来源动作映射；它们现在会以通用标题＋来源＋原始类型呈现，直到后续切片显式定义映射。无 TaskLink、通知、Needs Attention、AI 摘要或保留期／物理删除。
- 无 migration、无依赖新增。历史文档中 0006–0008 的“当时边界”文字是历史记录，当前状态以本文档、ui-foundation 与 README 的 0009 章节为准。

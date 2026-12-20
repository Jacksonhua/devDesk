# Needs Attention 两类确定规则（0013）

0013 把 0012 Overview 中预留的 Needs Attention 容器替换成真实、被动、可解释的列表：仅两类可证明事项——**已启用 Source 的异常／部分同步／数据过期**，以及**已逾期活跃 Task**。不写库、不新增通知实体、不发送通知／推送、不做自动动作或预测；每次从真实 `listSources()`／`listTasks()`／`listProjects()` 读取后在前端纯函数重新派生，条件解除即消失、恢复后可重新出现。

## 1. 实现位置与数据来源

- **无后端改动、无 migration／新表、无新 API 类型**：复用 0011 的通用 `SourceView`（`enabled`、`health`、`latestSync`、`freshness`、`ttlMs`、`lastSuccessAt`）与既有 `listSources()`/`listTasks()`/`listProjects()` typed read API；不直接访问 SQLite，不修改 Task/Source。
- 新纯函数 `apps/desktop/src/pages/needsAttention.ts`：`buildNeedsAttention(sources, tasks, projects, todayKey) -> NeedsAttentionView { sourceItems, taskItems, totalCount }`。输出不修改输入；每次 render 重新派生。
- **通用接入点：** Source 规则只读取通用 `Source` 字段，完全不检查 `sourceType`／`providerKey`、没有 Provider 特判。未来 Agent／GitHub（以及额外 Source）只要注册进 `sources` 并由 `listSources()` 返回，就自动遵守同一规则；本任务不改动这些 Source 的代码。

## 2. Source 类规则（仅 `enabled === true`）

停用的 Source（`enabled === false`）无条件跳过，即使 health 异常／同步 PARTIAL／数据 STALE 也不产生条目。启用的 Source 按以下优先级**每 Source 至多一条**（避免同一来源被多个条件重复刷屏）：

| 优先级 | condition | 触发条件 | reason／reasonCode | 时间 `at` |
|---|---|---|---|---|
| 0 | `health` | `health.status` ∈ `PERMISSION_DENIED`／`UNSUPPORTED`／`ERROR`／`UNAVAILABLE` | 优先 `health.reason.message`；没有则固定中文兜底（权限被拒绝／来源不受支持／来源健康检查失败／来源不可用）；`reasonCode = health.reason?.code ?? null` | `health.checkedAt ?? null` |
| 1 | `partial-sync` | `latestSync?.result === 'PARTIAL'` | `最近一次同步部分完成，N 个范围未覆盖：<首个未刷新 coverage 的 reason.message 或 scopeLabel>`；无 coverage 时 `最近一次同步部分完成，但未记录未覆盖范围。`；`reasonCode = 首个非空未刷新 coverage.reason.code ?? null` | `latestSync.finishedAt` |
| 2 | `stale` | `freshness === 'STALE'` | `数据已过期（STALE）：最近成功确认已超过内部 TTL。`；`reasonCode = null` | `lastSuccessAt`（可 null，不编造） |

- health 为 `AVAILABLE` 或 `UNKNOWN` 本身不触发健康类；`FRESH`／`UNVERIFIED` 不触发过期类。
- **不触发：** `latestSync.result === 'FAILED'` 但 health 仍为 `AVAILABLE` 且 `freshness === 'FRESH'`（单次请求失败未被确认为不可达，不产生源警报）；`CANCELLED`／`SUCCEEDED` 不单独触发；只有 `freshness === 'STALE'` 时才会因鲜度触发（即使 health 为 UNKNOWN，只要求启用）。
- 同一 Source 同时命中多个条件时只保留最高优先级：health 异常＋PARTIAL＋STALE → 一条 health；health AVAILABLE＋PARTIAL＋STALE → 一条 partial-sync；仅 STALE → 一条 stale。每个条件单独存在时均可触发。
- Item 保留可追溯字段：`id = source:${source.id}`、`entity='source'`、`sourceId`、`sourceType`、`sourceName=displayName`、`condition`、`healthStatus`（原始枚举）、`freshness`（原始枚举）、`reason`、`reasonCode`、`at`。UI 可显示 source displayName、raw `sourceType`、`sourceId`、原因、原始 healthStatus／reasonCode 与时间。规则不产生新的后端 Source 状态、不改 health／freshness。

## 3. Task 类规则（本机日历日）

Task 产生一条 `condition` 隐含为逾期的 `taskItems` 条目，当且仅当：

1. `task.deletedAt === null`（`listTasks()` 已排除逻辑删除；纯函数仍防御性跳过传入的 deleted task）；
2. `task.status` ∉ `{DONE, CANCELLED}`（`BACKLOG`／`TODO`／`IN_PROGRESS`／`REVIEW` 均可逾期）；
3. `task.dueDate` 是 `YYYY-MM-DD` 形状的字符串，且 **`task.dueDate < todayKey`**（字符串比较；`todayKey` 是同形状的本机日历日期）。`dueDate === todayKey`（今天到期）、未来、`null` 都不算；`todayKey` 非法时 Task 类保守不产生。
4. **不是** UTC 时间戳比较：due_date 是本机日历日 TEXT（ADR-0020 唯一例外），不构造 `new Date(dueDate)`、不经过 UTC 偏移换算；`todayKey` 由 `localDateKey(nowMs)` 使用本机 `getFullYear/getMonth/getDate` 得到。
- 原始 `dueDate` 字符串原样保留，不改写、不追加虚构时刻；`at` 即该日历日。`reason = 已逾期：本机今天 ${todayKey}，截止日期 ${dueDate}（早于今天）。`
- 涉及 Project：`projectId` 原样保留；`projectName` 用 `resolveProjectAlias(projects, projectId)` 解析 root 后的名称（0014 合并别名后 Task 当前归属 keeper；万一 id 指向别名也能解析），解析不到／未知则 `projectName=null`、`projectId` 仍保留；`projectId=null` 为未关联。不因 Project 归档而忽略逾期 Task（规则只看 Task 自身字段）。不修改 Task/Project，不产生 TASK_* ActivityEvent。
- Item 字段：`id = task:${task.id}`、`entity='task'`、`taskId`、`title`、`status`、`priority`、`dueDate`、`todayKey`、`projectId`、`projectName`、`reason`。

### 去重、排序、纯函数

- 同一 `source.id`／`task.id` 在输入中重复出现时只保留第一次；`id` 确定性；不从历史列表累积条目。
- Source items 排序：condition 优先级（health 0 > partial-sync 1 > stale 2）再 `sourceId` 升序。
- Task items 排序：`dueDate` 升序（更早逾期优先）→ priority 权重（URGENT > HIGH > MEDIUM > LOW > 未设置）→ `createdAt` 升序 → `id` 升序。
- `totalCount = sourceItems.length + taskItems.length`；纯函数不改输入数组/对象。

## 4. Overview 展示与读取

- `OverviewPage` 的 `loadOverview()` 在原四项并行读取（`listProjects`／`listTasks`／`listActivityEvents`／`getGitHubConnection`）之外增加 `api.listSources()`（同一 `Promise.allSettled`、同一 requestId 守卫、独立 `PanelState<Source[]>`）。`staleFailures` 标签增加 `Sources`（有旧数据且本次刷新失败时沿用 0012 页面级过期提示）；其余面板的 loading/error/old-data 行为不变。
- Needs Attention 面板（替换原 `RESERVED · 0013`／`预留位 · 尚未启用`／“将在 0013 接入”占位）：
  - Header：`ATTENTION` / `Needs Attention`；完整数据（`sources.data` 与 `tasks.data` 都非 null）且 totalCount=0 → `0 项`；>0 → `${totalCount} 项`（attention tone）；数据不完整 → `部分数据不可用`（中性与文字，不显示虚假的 0／全部正常）。说明文案说明被动规则（已启用来源异常／部分同步／TTL 过期；逾期 Task），不执行动作、不推送。
  - 初始 loading：对应读取中状态（`正在读取来源状态…`、`正在读取 Tasks…`）；刷新时有旧数据则继续显示旧 items，不清空成空态。
  - 局部错误：`sources.error`（初始失败或刷新失败保留旧数据）显示 `role="alert"`，如 `无法读取来源状态，来源类待关注事项可能不完整。`；`tasks.error` 同理 `无法读取 Tasks，逾期 Task 可能不完整。`；有旧数据时说明为上次成功读取的数据。初始数据缺失时不能显示“0 条/全部正常”；另一类已加载的真实 items 仍显示；可提供重试调用既有 `reload`。`projects.error` 只影响 Project 名称展示，Task item 仍显示且退回 `未知 Project`／`未关联 Project`，不伪造项目名。
  - 完整且 totalCount=0 → 诚实空态 `当前没有需要关注的事项。`；有 items 时按来源类与 Task 类分组（两组带可访问名称），逐项展示：
    - Source：condition 可读标签（`来源异常` + raw healthStatus（复用 `SOURCE_HEALTH_LABEL`）／`同步部分完成`／`数据已过期`）、`sourceName`、raw `sourceType`、`sourceId`（可追溯，必要时 `reasonCode`）、`reason`、按 condition 的时间标签：`健康检查于 <time>`／`同步结束于 <time>`／`最近成功确认于 <time>`（`at=null` 时显示 `尚无成功确认时间` 等诚实占位，不伪造）；`<time dateTime={isoDateTime(at)}>` 本地展示。
    - Task：标题（可链接 `/tasks`）、status raw+中文（`TASK_STATUS_LABELS`）、priority（如有）、Project 名（`projectName ?? (projectId ? '未知 Project' : '未关联 Project')`，可链接 `/projects/:id`）、`<time dateTime={dueDate}>{dueDate}</time>`、reason；不修改/删除 Task；不使用未来/今天/无日期/DONE/CANCELLED/deleted 的 Task。
  - 样式复用 `.overview-attention` 容器与既有 tokens（可增加 `.overview-attention-*` 列表/项/分组），无新颜色体系/远程字体/依赖；状态不只靠颜色，focus 可见；响应式。
- **不触发边界**（UI/纯函数测试都要覆盖）：停用 Source、UNKNOWN、FRESH、单次 FAILED、今天/未来/无 dueDate、DONE/CANCELLED、deleted Task 不出现；修复/完成/取消/清日期/停用后刷新，条目消失；恢复/重新启用后重新出现；同一事实（source 或 task）不重复多条。没有持久化 Needs Attention 实体，因此不需要“已读/忽略”状态，也不发系统通知、后台推送、AI 推断、PR 评分、积压预测、临近提醒或任意逾期通知。

## 5. 测试与边界

- `pages/needsAttention.test.ts`：Source health 四状态/原因/时间/兜底；UNKNOWN、AVAILABLE、disabled；PARTIAL 有/无 gaps、reasonCode、at；FAILED+CANCELLED 不单独触发、health AVAILABLE+FAILED+FRESH 不触发；STALE/FRESH/UNVERIFIED、UNKNOWN+STALE 只按鲜度触发、at null 诚实；优先级三条件组合只一条；重复 id 去重；generic/future sourceType（AGENT/GITHUB 等无特判）；Task 四个非终态逾期、今天/未来/空/非法日期不触发、DONE/CANCELLED/deleted 不触发、dueDate 原样、reason 含 todayKey/dueDate、项目 root 解析/别名/未知/null；不同 todayKey 与跨日边界、字符串比较不涉 UTC；排序/totalCount/纯函数不改输入。
- `Overview.test.tsx`：makeApi/OverviewReads 加 `listSources` 默认；加载时调用及 loading 文案；完整空数据 → 真实空态且不再出现占位词；真实 enabled 异常 Source＋逾期 Task 显示来源名/raw 类型/原因/时间、Task 标题/Project/due/原因；disabled 异常、AVAILABLE+FAILED+FRESH、UNKNOWN、今天/未来/DONE/CANCELLED 等不出现；旧数据 sources 刷新失败保留 items＋局部 alert＋顶部 staleFailure 包含 Sources；初始 sources 失败不显示假的 0/全部正常、Task 已加载时仍显示 Task 逾期项；初始 tasks 失败仍显示 Source 项且无空态；刷新修复/完成任务后条目消失；既有 0012 的 21 个/表达式测试全部通过（更新读取数量/命名/描述时保持边界断言）。
- 真实窗口走查不做（本任务无新视觉体系，jsdom 结构与样式覆盖；后续人工验收按需）。无后端／Rust／migration 改动，最终树无需跑 Rust；前端全量 test 与 build 作为最终闸门。已知限制：Needs Attention 的 freshness 由后端 `SourceView` 在读取时按当前时间与 TTL 计算，页面不自行按时间重算 STALE；页面停留跨过 TTL 后需手动刷新 Overview 才更新（与 0012 手动刷新模型一致）。

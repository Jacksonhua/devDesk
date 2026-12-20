# Needs Attention 两类确定规则实施计划（0013）

**Goal:** 在 Overview/Dashboard 上把一个被动的 Needs Attention 列表从 0012 的预留容器换成真实计算：仅包含①**已启用 Source** 的 `PERMISSION_DENIED`／`UNSUPPORTED`／`ERROR`／`UNAVAILABLE` 健康异常、最近同步 `PARTIAL`、或数据 `STALE`；②**未逻辑删除、状态不是 DONE／CANCELLED、本机 due_date 早于本机今天**的 Task。不持久化通知实体、不做自动动作、不发通知／推送、不做预测或 AI。条件解除即从列表消失；恢复后可重新出现；每项显示来源／涉及 Project 或 Task、可读原因及时间；同一事实不重复。

**Architecture:** 纯前端派生读模型（与 0012 Overview 的 `buildRecentProjects`／`buildTodayTasks`／`buildRecentActivity` 同构）：新增 `buildNeedsAttention(sources, tasks, projects, todayKey)`；数据来自既有 typed read APIs `listSources()`（已有，返回全部已注册 Source 的通用健康／同步／鲜度视图）与 `listTasks()`／`listProjects()`；不新增后端命令、不改 Rust、不改 DB/migration、不新增 API 类型。`OverviewPage` 增加对 `listSources()` 的既有读取，将预留容器替换成真实列表。因规则只遍历通用 `Source[]` 字段，不含任何 `sourceType` 特判，未来接入的 Agent／GitHub 等 Source 自动进入同一规则（本任务无需改其代码）。

**Tech Stack:** React 19 + TypeScript + Vitest + Testing Library；纯函数 `pages/needsAttention.ts`；复用 `ui.tsx`／`styles.css` tokens、`activityModel.localDateKey`、`activityFormat` 状态标签、`projectAlias` 根解析。无新依赖、无新 API。

## Global Constraints / 验收映射

- 只做 **被动派生**：每次 render 从真实 `listSources()`、`listTasks()`、`listProjects()` 数据计算；不写表、不创建通知／提醒／NeedsAttention 实体、不加入定时器、推送、后台任务或通知中心；无迁移、无后端改动。
- **Source 类**（仅 `source.enabled === true`；停用 Source 完全跳过）：
  - 健康异常：`source.health.status` 属于 `PERMISSION_DENIED`／`UNSUPPORTED`／`ERROR`／`UNAVAILABLE` → 生成一条。`UNKNOWN`／`AVAILABLE` 不因健康状态触发。
  - 最近同步部分完成：`source.latestSync?.result === 'PARTIAL'` → 生成一条；`SUCCEEDED`、`FAILED`（仅一次失败且未证实不可用）、`CANCELLED` **不单独触发**。一次 FAILED 但健康仍 AVAILABLE 且数据仍在 TTL 内 FRESH → 无条目。
  - 数据过期：`source.freshness === 'STALE'` → 生成一条；`FRESH`、`UNVERIFIED` 不因鲜度触发（UNKNOWN health + FRESH 不触发）。
  - 一个 Source **最多一条**（避免同一来源被健康＋部分＋过期刷多条）：优先级 `health` 异常 > `partial-sync` > `stale`（有 health 异常就只用 health 原因；否则 PARTIAL；否则 STALE）。每个条件独立判断时都要有测试证明可触发；同一 source 条件同时满足只出现一条。规则不按 `sourceType`／`providerKey` 特判。
  - `reasonCode`／`reason` 用 Source 现有真实数据：
    - health：`source.health.reason?.message ??` 固定中文兜底（按状态：权限被拒绝／来源不受支持／来源健康检查失败／来源不可用），`reasonCode = source.health.reason?.code ?? null`，时间 `source.health.checkedAt ?? null`；保留原始 `healthStatus` 以便 UI 显示 raw+中文。
    - partial-sync：`gaps = latestSync.coverage.filter(c=>!c.refreshed)`；reason 形如 `最近一次同步部分完成，N 个范围未覆盖：<首个 gap.reason.message 或 scopeLabel>`（无 coverage 时 `最近一次同步部分完成，但未记录未覆盖范围。`）；`reasonCode = 首个非空 gap.reason.code ?? null`；时间 `latestSync.finishedAt`；`latestSync.error` 若有可在 reason 前附上（PARTIAL 通常 null）。
    - stale：`数据已过期（STALE）：最近成功确认已超过内部 TTL。`；`reasonCode = null`；时间 `source.lastSuccessAt`（可能 null；不得编造时间）；保留 `freshness`。
  - 通用接入点：规则完全基于 `Source.enabled/health/latestSync/freshness`，无 provider 特判；未来新增 Source 只需进入 `listSources()` 即自动遵守。
- **Task 类**：仅 `task.deletedAt === null`（防御性过滤，即使传入已删除 Task）且 `task.status !== 'DONE' && task.status !== 'CANCELLED'` 且 `task.dueDate !== null` 且 `task.dueDate < todayKey`（`YYYY-MM-DD` 字符串比较，因为 due_date 是本地日历日 TEXT，不构造 UTC Date、不用时间戳换算）。`dueDate === todayKey` 或未来 → 不算；空 dueDate → 不算；`status` BACKLOG/TODO/IN_PROGRESS/REVIEW 都可能逾期；DONE/CANCELLED 即使过期也不出现。Task 时间就是 `dueDate`（原字符串，不改写）；`todayKey` 来自 `localDateKey(nowMs)`（本机本地日历日期），纯函数参数注入便于测试跨日／时区边界。Project 归属通过 `projects` 用 `resolveProjectAlias` 解析到 root 名称（若可解析；找不到/未关联则 `projectName=null`，仍显示 task 及 projectId），不修改 Task/Project；不因为 Project 已归档而忽略逾期 Task（验收只限定 Task 自身字段）。
- **不触发**：已停用 Source（即使任何异常／PARTIAL／STALE）；`UNKNOWN`；TTL 内 `FRESH`；单次失败（`latestSync.result==='FAILED'` 且 health 可用、freshness FRESH）；未来/今天/无 dueDate；DONE/CANCELLED；已删除 Task；未启用来源没有 Source 记录时无。
- **去重／确定性**：输出按真实 `source.id`／`task.id` 去重（同一 id 的重复输入只保留首次，使用 Map）。Source item `id = "source:" + source.id`，Task item `id = "task:" + task.id`；同一事实不因重复渲染/刷新重复（列表由最新数据重新派生，无状态累积）。排序：Source items 按 condition 优先级（health 0／partial-sync 1／stale 2）再 `sourceId`；Task items 按 `dueDate` 升序、priority 权重（URGENT > HIGH > MEDIUM > LOW > 未设置）、`createdAt` 升序、`id` 升序。`totalCount = sourceItems.length + taskItems.length`。
- **界面真实／不误报**：0012 已写“Loading／Error 不覆盖已有真实数据成误导性默认值”。Overview 新增 `sources` 独立 PanelState（与 projects/tasks/events/github 同 `allSettled`，失败保留旧数据并标记 stale）；Needs Attention 区基于可用的 `sources.data`／`tasks.data`／`projects.data` 计算。只有 `sources.data` 与 `tasks.data` **都非 null** 才能显示“没有需要关注的事项”；若 sources 或 tasks 初始失败/未读取，不能显示“0 条/全部正常”这种假结论；显示局部错误 `role="alert"` 说明对应类事项可能不完整，但仍显示另一类已加载的真实 items（若来源或任务有旧数据则保留旧数据 + stale 提示）。loading 时显示对应读取中状态；已加载 items 不因某次刷新失败被清空成 0。Overview 顶部 `staleFailures` 增加 `Sources` 标签（沿用 0012 刷新失败提示；现有失败测试只涉及原有四项时成功读取 Sources 不会改变）。
- 不加入 AI 推断、PR 优先级评分、积压预测、临近截止提醒（due_date 仅“早于今天”才算）、任意逾期通知、系统通知、后台推送；不做新页面/路由/后端；不修改 0012 的现有今日 Task、最近项目、最近活动、GitHub 行为。原始来源可追溯：Source item 保留 `sourceId/sourceType/sourceName/healthStatus/freshness/reasonCode`，Task item 保留 `taskId/title/status/priority/dueDate/projectId/projectName/todayKey`。

## 读模型契约（`apps/desktop/src/pages/needsAttention.ts`）

```ts
import type { Project, Source, SourceHealthStatus, SourceType, Task, TaskPriority, TaskStatus } from '../api';

export type NeedsAttentionSourceCondition = 'health' | 'partial-sync' | 'stale';
export interface NeedsAttentionSourceItem {
  id: string;                 // `source:${source.id}`（每 Source 至多一条）
  entity: 'source';
  sourceId: string;
  sourceType: SourceType;
  sourceName: string;         // source.displayName
  condition: NeedsAttentionSourceCondition;
  healthStatus: SourceHealthStatus;
  freshness: Source['freshness'];
  reason: string;             // 可读中文原因（health reason / coverage gap / stale）
  reasonCode: string | null;  // 原始 reason.code 或 null；不伪造来源 code
  at: number | null;          // health checkedAt｜latestSync.finishedAt｜lastSuccessAt
}
export interface NeedsAttentionTaskItem {
  id: string;                 // `task:${task.id}`
  entity: 'task';
  taskId: string;
  title: string;
  status: TaskStatus;
  priority: TaskPriority | null;
  dueDate: string;            // YYYY-MM-DD 原值
  todayKey: string;           // 用于比较的本机日历日
  projectId: string | null;
  projectName: string | null; // resolveProjectAlias 后可解析 root name；否则 null
  reason: string;             // 例如 `已逾期：本机今天 ${todayKey}，截止日期 ${dueDate}（早于今天）。`
}
export type NeedsAttentionItem = NeedsAttentionSourceItem | NeedsAttentionTaskItem;
export interface NeedsAttentionView {
  sourceItems: NeedsAttentionSourceItem[];
  taskItems: NeedsAttentionTaskItem[];
  totalCount: number;
}

export function buildNeedsAttention(
  sources: readonly Source[],
  tasks: readonly Task[],
  projects: readonly Project[],
  todayKey: string,
): NeedsAttentionView;
```
可额外导出小 helper（如条件优先级、source item 构造）供测试；输出纯函数不改入参。`todayKey` 由页面用 `localDateKey(nowMs)` 得到；`nowMs` 仍沿用 Overview 现有 `Date.now()` 渲染时取值（不新增持久状态/时钟）。如需要避免无效 `todayKey` 造成误判：只有符合 `YYYY-MM-DD` 形状且 dueDate 同样形状才做字符串比较；`todayKey` 空/非法时 Task 逾期类保守不产生（UI 不会传空，但纯函数防御）。dueDate 校验采用简单正则 `^\d{4}-\d{2}-\d{2}$`（不转 UTC）。

## 前端行为（`OverviewPage.tsx` + `styles.css`）

- `OverviewPage`：新增 `sources` PanelState（`Source[] | null`，同 `tasks`/`projects` 的 data/loading/error），`loadOverview` 的 `Promise.allSettled` 增加 `api.listSources()`（与原四项并发），`settle` 同样处理，`staleFailures` 在有旧 data 且 error 时加入 `Sources`。保留 requestId 守卫、刷新按钮 disabled、手动刷新等既有行为。任何失败不阻塞其他 panels。
- 用 `buildNeedsAttention(sources.data ?? [], tasks.data ?? [], projects.data ?? [], localDateKey(nowMs))` 计算（仅用于显示；若某数据 null 需按下面完整性规则显示）。替换当前 `<section className="panel overview-attention">` 的 `RESERVED · 0013`／`预留位 · 尚未启用`／“将在 0013 接入”占位内容，改为真实面板：
  - Header：eyebrow `ATTENTION`；h2 `Needs Attention`；badge：完整且 totalCount=0 → `0 项`（neutral）；完整且 >0 → `${totalCount} 项`（attention tone）；数据不完整 → 中性 `部分数据不可用`（不要显示假的 0/全部正常）。说明文案：被动规则摘要（已启用来源的异常／部分同步／TTL 过期；已过期 Task），非通知、不执行动作。
  - Loading：`sources.loading && sources.data===null` 时显示 `正在读取来源状态…`（`role=status`/可读）；`tasks.loading && tasks.data===null` 时 `正在读取 Tasks…`（可沿用/放在本区）。`refreshing` 保留旧数据时不把已显示的 items 清空。
  - 局部错误：`sources.error && sources.data===null`（初始失败）或 `sources.error !== null`（刷新失败保留旧数据）在区内显示 `role="alert"`：例如 `无法读取来源状态，来源类待关注事项可能不完整。`；有旧数据时注明“下方为上次成功读取的数据”。同理 Tasks 错误：`无法读取 Tasks，逾期 Task 可能不完整。` 不能把失败当空。可提供“重试”按钮调用既有 `reload`（可选但推荐；与整个 Overview 刷新共用）。`projects.error` 只影响 Project 名称显示（仍显示 task + projectId），不必阻止 task 列表；不显示假项目名。
  - 内容：完整数据且 totalCount===0 → 真实空态文案（例如 `当前没有需要关注的事项。`）**不出现任何虚假数量/占位**。有 items 时按 `sourceItems` 与 `taskItems` 分组（可为两个 `<ul>`，各自 `aria-label`），每项 `<li>`：
    - Source item：显示 condition 的可读标签（health → `来源异常` + raw healthStatus 中文映射，可复用 sourceFormat 的 `SOURCE_HEALTH_LABEL`；partial → `同步部分完成`；stale → `数据已过期`）、`source.displayName`、`sourceType` raw、`sourceId`（可放在可追溯的小字/`<code>`）、`reason`、reasonCode（若有）、时间（health `健康检查于 <time>`；partial `同步结束于 <time>`；stale `最近成功确认于 <time>` 或 `尚无成功确认时间`；`<time dateTime=isoDateTime(at)>` 本地展示，at null 不伪造时间）。没有 Provider 特判。
    - Task item：标题（不可点击也可，或 `<Link to="/tasks">`）、状态 raw+中文（可复用 `TASK_STATUS_LABELS`）、优先级若设（raw+中文或原值）、Project 名称（`projectName ?? (projectId ? '未知 Project' : '未关联 Project')`，可链接 `/projects/${projectId}` 但只读）、`dueDate` `<time dateTime={dueDate}>` 展示、reason；原 Task 不删除不改写。用 `data-entity`/`data-condition` 便于测试。
    - 同一 source 只出现一条（验证 health+partial+stale 只一条）；同一 task 一条。
  - 既有 Overview 其它 panels/行为不受影响；`refresh` 和 `Promise.allSettled` 类型、loading/error 保留语义保持。aria/busy 与焦点可见沿用既有样式。
- `styles.css`：新增 `.overview-attention-*` 列表/项/分组样式（复用现有 tokens、既有 `.overview-attention` 容器、`.source-*`/`.ui-badge` 等；无新颜色/字体/远程资源）；响应式；状态不只靠颜色（文字标签+raw 值）。不要改动既有 0012 其他样式。

## Task 1（前端实现，唯一实现任务）— 文件、测试、时限

**Files（仅 `apps/desktop/src/**`；不改 Rust/docs/README/tracker）：** Create `pages/needsAttention.ts`、`NeedsAttention.test.tsx`（或 `pages/needsAttention.test.ts` + 页面测试）；Modify `pages/OverviewPage.tsx`、`styles.css`、`Overview.test.tsx`（`OverviewReads` 加入 `'listSources'`，makeApi 默认 `listSources: vi.fn().mockResolvedValue([])`；makePopulatedApi 可加真实 sources；更新 “four reads” 相关命名/断言如需要；旧测试保持通过）。不改 `api.ts`、不改后端、不加 API 方法/mock 全量 fixtures。`OverviewReads` 只影响 Overview.test 的局部 mock，其它测试文件若直接渲染 OverviewPage 且 mock 缺 `listSources`，按 tsc/test 补该局部 mock 即可（完整 DesktopApi fixtures 已有 listSources；不要削弱旧测试）。

**测试要求（纯模型 + Overview 页面）：**
1. 纯模型 `needsAttention.test.ts`（可直接构造 Source/Task/Project 对象，参考 Overview.test makeApi/makeTask/makeEvent 形状）：
   - Source health 四种状态 `PERMISSION_DENIED`/`UNSUPPORTED`/`ERROR`/`UNAVAILABLE` 各产生一条 `condition='health'`，reason 使用 health.reason（code/message）或固定兜底；时间 checkedAt；`UNKNOWN`、`AVAILABLE` 不产生；disabled Source 在任何异常／PARTIAL／STALE 下完全不产生。
   - `latestSync.result='PARTIAL'` + health AVAILABLE + FRESH → condition partial-sync，reason 包含未覆盖数/原因、reasonCode 为 gap reason code、at=finishedAt；`FAILED` + health AVAILABLE + FRESH → 不产生；`SUCCEEDED` 不产生；无 coverage 的 PARTIAL 有兜底。
   - `freshness='STALE'` + health AVAILABLE + 无 PARTIAL → stale，at=lastSuccessAt（可能 null），reason 可读；`FRESH`/`UNVERIFIED` + health UNKNOWN 不产生；`STALE` 即使 health UNKNOWN（enabled）→ 产生 stale（只要求 freshness）。
   - 优先级／去重：同一 enabled Source 同时 health 异常＋PARTIAL＋STALE → 恰 1 条 health；health AVAILABLE＋PARTIAL＋STALE → 1 条 partial；重复 source 输入只一条；`sourceType` 为任意值（例如 AGENT/GITHUB 或未来字符串）规则相同，无 provider 分支（测试用 generic source）。
   - Task：dueDate 昨天<today 且状态 BACKLOG/TODO/IN_PROGRESS/REVIEW → overdue；`dueDate === todayKey`、未来、null → 不产生；DONE/CANCELLED → 不产生；deletedAt 非空 → 不产生（即使传入）；原始 dueDate 不变；reason 包含 today/dueDate；projectId null / 已知 project（含 alias 链解析 root name）/ unavailable project → projectName null 且仍出现。
   - 日期边界：同一 dueDate 在不同 `todayKey`（例如 '2026-12-19' vs 前一天/后一天）结果变化；本地今天字符串边界（跨日）前后；不把 `2026-12-18T23:30:00Z` 等 UTC 时间戳用于 dueDate 比较（只比较 YYYY-MM-DD 字符串）。可测试 `localDateKey` 的调用方约定。
   - 排序：Source health→partial→stale 再 sourceId；Task dueDate 升序、priority 权重、createdAt、id；`totalCount`；不改输入数组/对象。
2. Overview 页面 `Overview.test.tsx` 更新/新增（可加新 `NeedsAttention` 场景测试或放 Overview.test）：加载时新增 listSources 被调用且加载文案；完整空 sources+tasks → 真实 empty `当前没有需要关注的事项`，不出现 `预留位`/`0013`；真实已启用异常 Source（例如 GIT ERROR）与逾期 Task 同屏显示：来源名/类型/原因/时间、Task 标题/Project 名/截止日期/原因；disabled 异常 Source 与 DONE/CANCELLED/未来/今天 due Task 不出现；UNKNOWN/AVAILABLE+FAILED+FRESH 不出现；带旧数据的 Sources 刷新失败时，旧 items 仍显示且 `role=alert` 局部提示 + 顶部 `本次刷新有 ... 来源失败` 包含 `Sources`（按 0012 既有约定）；初始 listSources 失败时不能显示“0 项/全部正常”，显示局部错误且 Tasks 逾期 item 仍显示（如果 tasks 已加载）；初始 listTasks 失败时 Sources item 仍显示且不显示空态；`refresh` 成功后解除/更新（source fixed / task completed dueDate cleared）→ item 消失；所有既有 0012 测试通过（必要更新四读取→五读取的断言/描述，不要弱化边界断言）。
3. 运行 `pnpm --dir <wt>/apps/desktop test`（全量 quick）与 `pnpm --dir <wt>/apps/desktop build`；无 console/act 警告；不改 Rust，不跑 Rust。TDD 先写失败测试（至少纯模型+页面关键断言）再实现。保存 `.sdd/reports/0013-task1-implementer.md`；最终回复 ≤20 行。

**执行方式（时间盒）：** 单一前端实现子 agent，目标 20–25 分钟内完成；≤10–15 分钟报首个检查点（commit/测试状态/ETA/阻塞），每完成一小片（模型+测试、页面接线、样式/测试）就 commit；n=30 分钟未完成停止扩张并如实报告。不要跑全量 Rust。controller 负责文档、最终测试/评审/合并。

## Task 2（controller）：文档、整合、验收

- 写 `docs/design/needs-attention-0013.md`（两类规则矩阵、不触发条件、每 Source 至多一条及优先级、本地日期比较（非 UTC）、输入可追溯字段/去重/排序、Overview 数据读取与失败/空/加载状态、未来 Source 通用接入点、明确不做 notifications/AI/预测/后台推送）。更新 README 设计文档导航、`DATA_MODEL.md` 加 0013 实现段（无新表/无持久通知；纯派生算法规格）。可在 `docs/design/overview-0012.md` 加一句 0013 替换预留容器（可选）。
- 独立 reviewer 前端审查（spec + quality，尤其规则边界、source 完整性状态、旧数据保留、排序/去重、测试是否真覆盖）；Critical/Important 修复后重审；最后全分支 review。
- 最终树只跑一次前端 `pnpm test` + `build`；无 Rust 改动（只需确认 diff 无 Rust/migration）。合并 main（若期间前进）、`git merge --no-ff feature/M1/0013-needs-attention-rules`；看板 API 逐项验收 7 条并 complete；绝不 push main；清理 `.sdd`，worktree 干净。

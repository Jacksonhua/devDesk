# Overview、自动刷新与界面细节修正（2026-12-25）

本轮处理用户在一次真实窗口中提出的 6 项界面/数据反馈。仅改前端展示与前端触发的既有只读刷新命令；不新增后端采集/写命令、不改变数据库 schema 或外部只读边界。

## 1. 启动默认落页

- `ApplicationRoutes` 的 index 与未知路径重定向从 `/settings` 改为 `/overview`。直接打开应用（或根路径）会进入真实数据的工作台 Overview，不再进入 Settings 诊断页。
- 已知深链接（例如 `#/settings`、`#/agents`）仍按原路由打开。导航高亮仍由 `aria-current` 决定；对应的默认路由、导航、设置页测试改用显式 `/settings` 入口。

## 2. 进入页面刷新 + 每 10 分钟静默刷新

- 新增 `apps/desktop/src/autoRefresh.tsx` 的 `AutoRefreshProvider`，仅由默认 `App` 包裹（位于 Router 与 StartupGate 内）。每次实际路由进入（`location.key` 变化）以及每 `AUTO_REFRESH_INTERVAL_MS = 10 * 60 * 1000` 触发一次；窗口重新可见时也补一次（定时器在隐藏时跳过）。`/` 与未知路径先重定向，不启动重复刷新。
- 刷新范围按当前页面：
  - `/overview`、`/projects`（含详情）、`/activity`、`/settings`（含 `/` 重定向后的 Overview）：刷新所有已启用非 GitHub Source；`PROJECT_SCANNER` 只有曾成功扫描（`lastSuccessAt !== null`）才重扫，避免新安装时因未选扫描目录制造假失败。若 GitHub 来源启用且连接为 `CONNECTED`，再顺序调用 `syncGithubRepos / syncGithubPullRequests / syncGithubIssues`。
  - `/agents`：只刷新已启用 `AGENT` Source。
  - `/github` 与仓库详情：`syncGithubRepos`；`/github/pull-requests*`：`syncGithubPullRequests`；`/github/issues*`：`syncGithubIssues`。GitHub 未启用或未连接时不发同步请求；`refreshSource('github')` 不被调用（后端明确拒绝）。
  - `/tasks`：无外部来源范围；仍发布静默刷新 revision（不触发采集，也不打断编辑/拖拽）。
- 每个 source / GitHub 同步失败独立捕获，不阻塞其它来源；失败仍以后端真实 Sync Result/Health 记录并在页面下一次读到。自动刷新不使用页面的 busy/loading/notice 状态，避免按钮“正在刷新…”或成功 notice 打断用户。
- `useAfterAutoRefresh` 订阅 provider 发布的 revision；已接入的页面用静默 re-read 更新数据：Overview（`loadOverview(true)`，新增的 `listAgents` 也在同一 allSettled 批次）、Agents（`loadAgents(true)`）、Projects（`loadProjects(true)`）、Activity（`loadActivity(true)`）、ProjectDetail（读取最新 `getProject`）、GitHub Repos/PR/Issues 列表 hook（`runLoad(true)`）、Settings 的 SourcesPanel（`loadSources(true)`）。直接单独渲染页面的测试没有 Provider（revision 恒 0），不会多出加载。
- 手动“刷新 Overview”“刷新来源”“同步”“刷新观察”等按钮继续保留为显式刷新；它们不再是保持数据新鲜的前提。

## 3. Overview AI Coding 板块

- `OverviewPage` 现在读取 `listAgents()`（真实 Agent Provider 与唯一 Source 数据）并加入 `Promise.allSettled` 批次；原写死的“尚未接入 Agent 数据”占位被真实数据替换。
- 新增 `buildRecentAgentSessions(providers, limit = 3)`：只取 `source.enabled` 的 Provider 会话，按 `lastActivityAt ?? startedAt ?? collectedAt` 降序（同时间按内部 id/providerKey 稳定排序），最多 3 条；不发明标题（null 显示“未提供会话标题”）也不改变任何会话状态。
- 渲染：摘要 `{已启用 Provider 数} 个已启用 Provider · {会话数} 个会话`，列表“最近 Agent 会话”（标题 + Provider + 本地时间），超出上限时显示“仅显示最近 3 个，共 N 个会话。”；标题/元数据行单行省略并有完整 title。无 Provider 保留原“尚未接入 Agent 数据”；有 Provider 但无会话显示“还没有同步到 Agent 会话”；读取失败显示 `role="alert"` 的真实错误与重试，不影响其他面板。
- `createTask/create…/setTaskStatus/deleteTask` 等写命令在 Overview 加载中仍不被调用；读取名单增加 `listAgents` 但仍是只读。

## 4. Overview 最近项目上限

- `RECENT_PROJECT_LIMIT` 从 5 调整为 **4**：仍然按现有证据/活动/名称排序，只展示最新 4 个 eligible 项目；`moreCount/eligibleCount` 和“全部项目”入口保留；不再因项目继续增加而无限向下堆叠。
- 模型测试沿用常量（并更新 tie-break 期望为前 4）；初始 Overview 测试的三项目列表保持不变。

## 5. 项目扫描成功/失败反馈

- Projects 在扫描结束后保留一个独立、醒目的 `最近扫描结果` 区块（`role=status` 成功/部分成功，`role=alert` 失败），显示标题、`检查 N 个目录、发现 X 个候选、Y 个已确认项目、Z 条提示` 与扫描时间。部分成功（有 warnings / limitHits）用 amber 的 `is-partial` 样式；成功为 sage，失败为 red。
- 反馈写入 localStorage（`devdesk.projects.scanFeedback.v1`），离开 Projects 再回来、刷新窗口或重启后仍显示上次结果；开始下一次有效扫描才替换（不是永久错误提示）。输入为空等前端校验仍用行内 `scanError`，不覆盖上次结果。API 扫描失败进入同一结果块而不是只显示短暂小字。
- 当前会话的详细 `ScanResult`（候选卡片、warning 明细、limit 说明）仍保留；确认候选后的绿色 notice 仍在原处，与持久扫描结果互补。

## 6. Task 卡片标题行数

- `TasksPage` 的 `.task-card-title` 增加完整 `title` 属性（可悬停看全文），CSS 改为 `-webkit-box` + `overflow: hidden` + `overflow-wrap: anywhere`。
- 断点内标准：**宽屏/窄屏固定 260px 列（<1200px 或 ≥1900px）最多 3 行；中屏六列网格（1200–1899px）最多 2 行**；超出以省略号隐藏。标题的完整可访问名称仍由 heading/`aria-labelledby` 提供，不只显示截断文本。
- `Tasks.responsive.test.ts` 增加对应 line-clamp/overflow/display 断言。

## 验证

- 受影响测试：`Overview.test.tsx`、`overviewModel.test.ts`、`overviewAgentModel.test.ts`（新增 2）、`autoRefresh.test.tsx`（新增 6）、`Projects.test.tsx`（扫描反馈新增 1）、`Tasks.responsive.test.ts`、`App.test.tsx`、`App.navigation.test.tsx`、`StartupRecovery.test.tsx` 等通过；最终全量见任务报告。
- 真实窗口（`start-dev.cmd` + WebView2 CDP）：核对启动落 Overview、Overview AI Coding 真实列表、项目上限与 Provider 刷新；详细结果在最终汇报。

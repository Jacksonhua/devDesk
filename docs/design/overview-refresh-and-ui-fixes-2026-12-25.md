# Overview、自动刷新与界面细节修正（2026-12-25）

本轮处理用户在一次真实窗口中提出的 6 项界面/数据反馈。仅改前端展示与前端触发的既有只读刷新命令；不新增后端采集/写命令、不改变数据库 schema 或外部只读边界。

## 1. 启动默认落页

- `ApplicationRoutes` 的 index 与未知路径重定向从 `/settings` 改为 `/overview`。直接打开应用（或根路径）会进入真实数据的工作台 Overview，不再进入 Settings 诊断页。
- 已知深链接（例如 `#/settings`、`#/agents`）仍按原路由打开。导航高亮仍由 `aria-current` 决定；对应的默认路由、导航、设置页测试改用显式 `/settings` 入口。

## 2. 进入页面刷新 + 每 10 分钟静默刷新

- 新增 `apps/desktop/src/autoRefresh.tsx` 的 `AutoRefreshProvider`，仅由默认 `App` 包裹（位于 Router 与 StartupGate 内）。每次实际路由进入（`location.key` 变化）以及每 `AUTO_REFRESH_INTERVAL_MS = 10 * 60 * 1000` 触发一次；窗口重新可见时也补一次（定时器在隐藏时跳过）。`/` 与未知路径先重定向，不启动重复刷新。
- 冷启动（StartupGate 放行后）先等当前路由的首轮刷新结束再显示页面：`AutoRefreshProvider` 在 `autoRefreshScopeForPath(...) !== 'none'` 的首次 `refreshDataForScope` 结束（成功或失败）前不渲染页面，改为显示 `.startup-gate` + `StatePanel(kind="loading")` 的“正在刷新最新数据…”面板。否则 Overview 会在刷新在途时先读到上一次会话存下的旧 Source 行（例如“数据已过期「Claude Code」”），再等静默重读跳成新状态。`/` 与未知路径仍只渲染重定向，`/tasks` 这类无刷新范围的页面不等待；门控只作用于启动后的首轮，完成后后续路由切回“立即显示 + 静默刷新 + `useAfterAutoRefresh` revision”。首轮刷新失败（`listSources` 或单个 `refreshSource` 拒绝）同样释放门控，页面按真实错误／已存数据显示。2026-12-25 0061 起首轮刷新本身并发执行，并在来源仍 `FRESH` 时跳过重复扫描（见第 8 节）。
- 刷新范围按当前页面：
  - `/overview`、`/projects`（含详情）、`/activity`、`/settings`（含 `/` 重定向后的 Overview）：刷新所有已启用非 GitHub Source；`PROJECT_SCANNER` 只有曾成功扫描（`lastSuccessAt !== null`）才重扫，避免新安装时因未选扫描目录制造假失败。若 GitHub 来源启用、未 `FRESH` 且连接为 `CONNECTED`，再顺序调用 `syncGithubPullRequests / syncGithubIssues / syncGithubRepos`。自动刷新在页面进入时只刷新“需要刷新”的来源（见第 8 节），手动按钮不受限。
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

## 7. 冷启动首轮刷新门控（0060）

- 问题：StartupGate 放行后 OverviewPage 立即挂载并 `loadOverview()`，在首轮 `refreshDataForScope` 结束前读取并渲染了上次会话存下的旧 Source 行（“数据已过期「Claude Code」”等 Needs Attention 项）；刷新完成后仅凭静默重读跳成新状态。
- `AutoRefreshProvider` 新增启动门控：冷启动第一个有刷新范围的路由在首轮 `refreshDataForScope` 结束（成功、部分失败或抛错）前渲染“正在刷新最新数据…”加载面板而不是 children。刷新结束后才首次挂载页面，页面首次读取即见刷新后的数据。门控不改变刷新范围、TTL、后端契约或外部只读边界。
- 边界：`/` 与未知路径仍渲染重定向（再由目标路由自己的范围门控）；`/tasks` 等 `scope === 'none'` 页面不等待。`bootReady` 在首个刷新范围结束后保持为真，后续路由切换保持原静默刷新（立即挂载 + revision 重读）。`finally` 总会释放门控；StrictMode 去重、10 分钟定时器、`visibilitychange` 与可见性恢复刷新、手动刷新按钮不变。
- 测试：`autoRefresh.test.tsx` 覆盖启动等待顺序、`/` → `/overview` 重定向、`/tasks` 不等待及之后首个可刷新路由的门控、启动完成后路由即时挂载并静默重读、单个来源失败与来源列表失败释放门控；`startupRefresh.test.tsx` 用真实 OverviewPage 断言刷新在途时不渲染旧“数据已过期”条目，刷新完成后首次读取即为无过期项状态。

## 8. 来源刷新并发与 FRESH 跳过（0061）

- 0060 的首轮门控把串行刷新的总耗时暴露给用户：本机一轮依次 `project_scanner` → `git` → 4 个 Agent Provider → GitHub PR／Issue／Repo，约 5–6 秒。`refreshDataForScope` 改为三条并发车道：
  - 本地链：`PROJECT_SCANNER` → `GIT` 保持顺序（扫描目录时可能同时为范围内的 Git 路径记一个 Git 批次，二者共享 Git 覆盖／generation）。
  - Agent 车道：各已启用 Agent Source 互不依赖，`Promise.all` 并发刷新。
  - GitHub 链：保持 `syncGithubPullRequests → syncGithubIssues → syncGithubRepos` 的顺序（共享 GitHub Source 与凭据刷新），与上面两条车道并发。
- 每条车道内仍用 `tryRefreshSource` / `trySync` 独立捕获失败；某来源或同步失败不会取消其它来源。事务边界不变。Agent 的 `write_agent_sync` 原先在 deferred 事务里先读 `agent_sessions` 再写，并发 Provider 会 `SQLITE_BUSY_SNAPSHOT`；改为 `BEGIN IMMEDIATE`，同一时刻只让一个 Provider 的短写事务进入。新增 `agents.rs` 单测 `concurrent_agent_syncs_serialize_without_losing_sessions_or_sync_coverage`：20 轮并发写 Codex 与 Claude Code，断言 80 条会话、40 条 SyncRecord 与 40 条 Coverage 全部落库、无 busy 失败。
- 自动刷新跳过 FRESH：`sourceNeedsAutoRefresh(source)` 为 `freshness !== 'FRESH'`，或 `latestSync` 非空且 result 不是 `SUCCEEDED`（失败／部分完成仍重试）。FRESH 且最近同步成功的来源在进入页面与 10 分钟定时刷新时都不重复扫描；`/github*` 的 GitHub Source 也按同一规则跳过或恢复同步。手动刷新按钮仍无条件执行。`PROJECT_SCANNER` 从未成功过仍跳过。
- 测试：`autoRefresh.test.tsx` 新增并发车道顺序（独立车道同时挂起、scanner→git 与 PR→Issue→Repo 不并发越序）、FRESH 跳过／FAILED 重试、FRESH GitHub 跳过与 STALE 恢复同步；原刷新范围、失败隔离、冷启动门控、StrictMode、可见性刷新与 10 分钟定时器测试继续通过。

## 9. 页面进入 15 分钟复用窗口（0068）

- 0061 的自动刷新随后按 0034 校准的 `refreshIntervalMs` 判断到期（Git／Agent 5 分钟），因此 5–15 分钟内的数据在进入页面时仍会重新获取。0068 新增只作用于**页面进入**的 15 分钟复用窗口（`PAGE_ENTRY_REUSE_WINDOW_MS`）：当前所有 scope 的最早成功确认不足 15 分钟且最近同步成功时，不调用 `refreshSource`／`syncGithub*`；缺失确认、任一 scope 未确认、恰好 15 分钟或最近同步 FAILED／PARTIAL 时仍刷新。
- 10 分钟定时器与窗口重新可见仍用 `sourceNeedsAutoRefresh`（Source `refreshIntervalMs` 与失败重试，不受 15 分钟窗口影响）；手动刷新不变。Provider 的路由 effect 以 `page-entry` 触发，定时器／可见性以 `background` 触发；`refreshDataForScope` 默认仍为 `background`。
- 冷启动首轮若命中复用窗口，`refreshDataForScope` 只读本地 `listSources()` 后返回，启动门控立即放行页面（不再等待被跳过的获取）。
- Project 详情进入的自动 `refreshProject` 同样在全部 `ProjectPath.lastVerifiedAt` 不足 15 分钟时跳过；任一缺失或到期仍自动观察一次；手动「刷新观察」、失败重试与竞态保护不变。详见 [页面进入 15 分钟复用窗口（0068）](page-entry-refresh-reuse-0068.md)。

## 10. 页面进入性能修复（0069）

- 0068 的复用命中本身不发起获取，但 Provider 仍每次递增 revision，导致页面挂载后的首次非静默读取被立刻发起的静默重读作废并重复一遍；Overview 还会因此把「正在刷新…」与禁用的刷新按钮永久留下。0069 起 `refreshDataForScope` 返回本轮是否真正发起过 refresh／sync（失败也算已发起），Provider 只在 `didRefresh` 时递增 revision；Overview 在最新一次加载提交后无条件 `setRefreshing(false)`。
- Agents／Overview 共用的 `listAgents()` 现在先对有界去重后的 cwd 与 Project 根并发执行 Git common dir 探测（最多 8 个一批），再按原有语义计算候选；`find_bundled_codex_executable()` 的 PowerShell Appx 查询结果做 15 分钟进程内缓存（命中滑动续期）。不改周期／TTL、候选规则或数据库。详见 [Agents／Overview 页面进入性能修复（0069）](agents-overview-entry-performance-0069.md)。

# Overview：真实 Project、Task 与 Activity 的信息入口（0012）

> 2026-12-20：Overview 的展示层已由 [0039 Overview V2](overview-v2-0039.md) 与 [0041 Graphite Ledger](overview-graphite-ledger-0041.md) 演进。数据资格、证据与刷新/失败边界沿用本文；当前界面布局、组件与 tokens 以 0041 为准。

- 日期：2026-12-19
- 范围：把 `/overview` 的 `ModulePlaceholder` 替换为只读真实数据 Dashboard；单一 AppShell 与既有导航不变。
- 后端：**没有**新命令、迁移、表、事件生产者或网络调用。页面通过 `DesktopApi` 复用四条既有只读 IPC：`listProjects()`、`listTasks()`、`listActivityEvents()`、`getGitHubConnection()`。React 不访问 SQLite。
- 并发边界：未修改 `ActivityPage.tsx`、`Activity.test.tsx`、GitHub 活动模块或任何 migration（0030 的 `0013_github_activity_baselines.sql` 不受影响）。

## 1. 组成与文件

| 位置 | 作用 |
|---|---|
| `apps/desktop/src/pages/overviewModel.ts` | 纯聚合／排序／截断／连接状态映射；输入是已类型化的 API 结果，不读时钟以外的外部状态 |
| `apps/desktop/src/pages/overviewModel.test.ts` | 20 个纯函数单元测试 |
| `apps/desktop/src/pages/OverviewPage.tsx` | 只读 Dashboard 页面、独立面板加载状态、刷新／重试 |
| `apps/desktop/src/Overview.test.tsx` | 8 个页面测试（加载／错误／重试／空状态／部分失败保留旧数据／重载／可访问性） |
| `apps/desktop/src/App.tsx`、`navigation.ts` | 移除 overview 占位；`PLACEHOLDER_KEYS` / `PlaceholderKey` 只剩 `agents`；Overview 仍是原导航项 |
| `apps/desktop/src/styles.css` | 仅新增 `.overview-*` 布局规则；沿用既有 tokens、状态色文字、共享控件与 980/760/420px 断点 |

## 2. 最近项目（Recent Projects）

**资格：** 仅 `listProjects()` 返回的已确认 Project，且 `status === 'active'`、至少有一个 ProjectPath 的 `availability === 'available'`。候选不会持久化、也不调用扫描 API；归档、失联或无证据的 Project 不会以“活跃／健康”出现。

**证据：**

- 提交证据：可用（available）Git 路径的 `snapshot.recentCommit`，取 `committedAt` 最新的提交。
- 活动证据：`listActivityEvents()` 中 `projectId` 相同且 `occurredAt` 为已知时间的事件，按 0009 的 `compareKnownActivityEvents` 取最新一条。`occurredAt === null` 的事件不作为项目证据。
- 确认证据（兜底）：可用路径的 `lastScannedAt` / `lastVerifiedAt` / `snapshot.observedAt` 最新值。
- **排序时间**优先采用内容证据（提交或活动两者中较新的）；只有没有任何提交／活动证据时才使用确认／扫描时间，避免一次新扫描把久未变化的项目排到真实新提交之前。不可用路径保留的旧 snapshot 不参与证据或排序。

**排序与上限：** `evidenceAt` 降序 → 证据类型（提交 → 活动 → 确认）→ Project 名称（码元升序）→ id 升序。最多显示 `RECENT_PROJECT_LIMIT = 4` 个（2026-12-25 由 5 收紧，避免 Overview 持续堆叠）；`moreCount` / `eligibleCount` 说明被截断数量。

**排除计数（真实显示，不隐藏）：** `archivedCount`（归档）、`unavailableCount`（活跃但无任何可用路径，含没有路径）、`withoutEvidenceCount`（活跃且有可用路径但没有任何证据时间戳）、`totalCount`。页脚固定显示“已确认 Project N 个 · 符合条件 N 个 · 显示 N 个”，以及存在的排除项；空列表仍显示这些真实计数。全部为空显示可行动空状态，链接到 `/projects`。

**行内容：** Project 名（链接 `/projects/:id`）、证据标签（最近提交／最近活动／最近确认）、提交主题＋短哈希＋时间，或最新活动标题（`describeActivityEvent`；回填带“历史回填”徽标）＋发生时间，或确认时间；以及可用路径数量。

## 3. 今日 Task 与状态分布

- 输入只有 `listTasks()`（本就只含 live Task）；纯函数仍防御性排除任何 `deletedAt !== null` 的行，覆盖全部计数与分布。
- **“今日”** 是 `localDateKey(nowMs)` 的本机日历日（本机 `Date` 字段，不按 UTC 切日）。**今日 Task** = `deletedAt === null` 且（`dueDate === todayKey` **或** `localDateKey(createdAt) === todayKey`）。`dueDate` 是 `YYYY-MM-DD` 文本，直接与今日键比较，不做时区换算；同时满足两条的 Task 只计一次。
- **状态分布**覆盖全部未删除 Task（不只今日），固定六状态顺序 `BACKLOG / TODO / IN_PROGRESS / REVIEW / DONE / CANCELLED`，每项同时显示 raw 状态、`activityFormat.ts` 的中文标签与真实计数；总和等于未删除 Task 总数。`今日 N 个 · 全部未删除 Task M 个` 来自同一批数据。
- **今日列表排序：** 未完成（非 DONE/CANCELLED）在前 → 今日到期在前 → 优先级 `URGENT > HIGH > MEDIUM > LOW > 未设置` → `createdAt` 升序 → id 升序。最多列出 `TODAY_TASK_LIMIT = 6` 个，其余以 `moreTodayCount` 说明。行显示标题、`STATUS · 中文`，以及“今天到期 · 日期”／“今天创建”／已设置优先级。
- **空状态：** 没有未删除 Task → “还没有 Task”＋链接 `/tasks`；有 Task 但今日为空 → “今天没有到期或新建的 Task”＋“查看全部 Tasks”链接，同时仍显示全部未删除 Task 的真实状态分布。面板标题旁始终有“查看 Tasks”链接。

## 4. 最近活动摘要（Recent Activity）

- 数据来自 `listActivityEvents()` 已按 0008 可见性过滤的默认可见事件（软删除 Task 的 `TASK_*` 已隐藏；非 TASK 始终可见）；Overview 不写事件、不重复后端查询。
- 先按事件 `id` 去重（保留第一次出现），再做分类、计数与截断，保证不会重复计数。
- **已知发生时间**（`isKnownOccurrenceTime(event.occurredAt)`）与**未知发生时间**严格分开：未知事件绝不进入已知列表、绝不填充 `occurredAt`、不计入“已确认发生”。未知事件显示“发生时间未知 · 仅检测到”徽标和 `collectedAt`（检测到时间）。
- 排序复用 0009 的比较器：已知 `occurredAt DESC → collectedAt DESC → id ASC`；未知 `collectedAt DESC → id ASC`。
- 截断：`RECENT_ACTIVITY_LIMIT = 5` 条已知、`UNKNOWN_ACTIVITY_LIMIT = 3` 条未知；`knownTotal` / `unknownTotal` 与 `hiddenKnownCount` / `hiddenUnknownCount` 给出真实总量与未显示数量。无任何事件时共享空状态＋ `/activity` 链接。
- 映射复用 `describeActivityEvent`（含 0010 的 `GIT_COMMIT_CREATED` → “提交「主题」＋短哈希”）。已知事件同时显示“发生 …”与“确认 …”两个时间；`isBackfilled` 原样传递并显示“历史回填”徽标与“不代表 DevDesk 刚刚观察到它”说明；回填仍按真实 `occurredAt`（旧提交时间）排序，不会变成刚刚发生。未知时间事件只显示“仅检测到 …”。

## 5. 上游来源的诚实状态

- **GitHub：** 只调用 `getGitHubConnection()`（本机非机密元数据，不访问网络），按真实状态显示：`CONNECTED` → “GitHub 已连接”；`REAUTH_REQUIRED` → “GitHub 需要重新授权”并显示真实 `lastError.message`（缺失时才用通用说明）；`DISCONNECTED` → “GitHub 尚未连接”。卡片链接到 `/github`，不虚构 PR／Issue 数量或待处理事项。未知状态值降级为“状态未知”。
- **Agent（2026-12-25 更新）：** Overview 已接入真实 `listAgents()`；AI Coding 区块显示已启用 Provider 的最近 3 条会话（标题 + Provider + 时间），详见 [overview-refresh-and-ui-fixes-2026-12-25.md](overview-refresh-and-ui-fixes-2026-12-25.md)。原“尚未接入 Agent 数据”仅保留在没有任何已接入来源时的真实空态。
- **Needs Attention：** 0013 才实现规则。这里是明确标注“RESERVED · 0013”“预留位 · 尚未启用”的容器，只说明未来规则范围；**不计算、不查询、不显示任何待关注项或数量**，也没有通知、提醒或推断。
- 没有新增任何虚构的指标、Session、PR、AI 摘要、统计卡或写入入口。

## 6. 刷新、错误与部分失败语义

- **挂载即读取：** 页面挂载时用 `Promise.allSettled` 并行读取四个来源；离开再返回会重新挂载并重新读取。页头“刷新 Overview”按钮在读取期间 disabled，完成后可再次手动刷新。没有后台定时器、轮询或事件订阅；其他页面的手动同步结果会在之后挂载／手动刷新 Overview 时通过上述真实读取体现。
- **每个来源是独立面板：** 每个面板有自己的 `data / loading / error`。初始加载显示共享 `StatePanel kind="loading"`；初始读取失败显示 `StatePanel kind="error"`＋真实错误文本＋“重试”按钮。一个来源失败不会阻止其他面板显示真实数据。
- **刷新失败保留上次好数据：** 刷新时保留已有 `data`，只标记 loading 并在开始时清除旧错误；若某来源失败，则该面板保留旧数据并在面板内显示 `role="alert"` 的过期提示（“本次刷新失败：<真实错误>。下面仍是上次成功读取的数据。”＋“重试”），同时页面顶部显示 `role="alert"` 的“本次刷新有 N 个来源失败（…）；下面保留的是上次成功读取的数据，没有用空值或 0 替代。” **不会**把已加载的真实数据替换成空状态、0 或成功假象。重试成功后错误与过期提示消失并换上新数据。
- **未加载过数据时失败** 只显示该面板的错误状态，不显示空状态或 0 值。
- **GitHub 状态失败是独立的：** 它只在 GitHub 面板显示错误＋重试，Project／Task／Activity 的真实数据不受影响。
- **读取完成时间：** 页头“本次读取完成于 …”是 UI 这次读取完成的本机时间戳，不是数据新鲜度或来源确认时间；`<time dateTime>` 用 ISO UTC。
- 请求序号守卫忽略卸载或 `api` 变化后的迟到响应；`api` 属性变化会重新读取。

## 7. 布局与可访问性

- `PageHeader`（唯一 `h1`：Overview）＋紧凑的 Needs Attention 预留条；双列网格（左：今日 Task、最近项目；右：最近活动、GitHub、Agent 会话）。≤980px 变单列，≤760px 沿用窄屏内边距，≤420px 状态分布变单列。
- 每个面板是带 `aria-labelledby` 的 `section`（`region` 角色，名称即标题）；面板内 `h2`，必要时 `h3`。今日 Task 列表、状态分布、已知／未知 Activity 列表都有可访问名称与真实列表语义。
- 全部交互是原生 `<button>`（共享 `Button`）或 react-router `<Link>`（真实 `href`，可 Tab／Enter）；焦点环沿用共享样式。状态不只靠颜色：`StatusBadge` 始终带文字（已连接／未连接／需要重新授权／历史回填／发生时间未知 · 仅检测到／预留位 · 尚未启用），分布与计数为可读文本。
- 复用 `PageHeader`、`Button`、`StatePanel`、`StatusBadge`、`.quiet-link`、`.ui-link-button` 与既有 tokens；没有新颜色体系、远程字体、CDN 或依赖。

## 8. 测试与验证（实现者聚焦范围）

- `src/pages/overviewModel.test.ts`：20 个测试——归档／无可用路径／无证据计数与排除；仅用可用路径（不用保留的失联旧 snapshot）；证据排序不被更新的扫描时间盖过；提交／活动最新值；未知发生时间事件不作项目证据；同时间 tie-break 与输入顺序无关；5 个上限与 `moreCount`；今日规则与重复形态去重；本机日历日边界（本地 00:00:00.000 / 23:59:59.999）；软删除 Task 从所有计数排除；六状态本地化分布；今日排序与截断；空状态；Activity 已知／未知拆分、未知不填充时间、两个列表独立截断、排序、去重先于截断、回填标记保留且按旧发生时间排序、无输入变异与 0 上限；GitHub 三种连接状态＋未知状态。
- `src/Overview.test.tsx`：8 个测试——加载先后／四读取一次／真实数据渲染；空状态与行动链接；有 Task 但今日为空仍显示分布；语义与键盘可访问性；初始部分失败＋重试只恢复成功来源；部分刷新失败保留旧数据＋页级／面板级提示＋重试恢复；手动刷新反映 Task／提交／Activity／GitHub 变化；`REAUTH_REQUIRED` 真实错误不遮挡核心数据。
- `src/App.navigation.test.tsx`：Overview 真实页面＋导航当前项；占位仅剩 Agents；共 9 个测试。
- 命令：`pnpm --dir apps/desktop exec vitest run src/pages/overviewModel.test.ts src/Overview.test.tsx src/App.navigation.test.tsx` → 3 files / 37 tests passed；`pnpm --dir apps/desktop build`（tsc + Vite）通过。未运行全量前端／Rust 套件（由 controller 合并后做最终全量闸门）；没有改动 Rust，因此无 cargo fmt/clippy 运行。
- 真实 1280px／约 500px 窗口走查由 controller 合并后执行；本切片用 jsdom 结构测试与 CSS 断点规则覆盖。

## 9. 已知限制

- 聚合发生在渲染层纯函数中，未新增 Overview 专用后端读服务；这符合“复用既有 typed read API”的约束，但一次进入 Overview 会读取完整的 live Task 列表与默认可见 Activity 列表（前端截断显示，不改变读取契约）。
- 没有实时推送、定时刷新或跨页面缓存失效机制：以挂载重读＋手动刷新体现变化。
- `listTasks()` 与 `listActivityEvents()` 没有分页／范围参数，Overview 不申请新 API；因此“最近”只按已有排序取前 N。
- GitHub 区域只显示真实连接状态与入口，不汇总 PR／Issue 数量；这些仍在 GitHub 页面查看。
- Agent 采集、Needs Attention 规则、通知、AI 摘要不在本切片；分别由后续任务接入。

## 10. 0014 别名／归档适配

0014 合入后，Overview 的最近项目仍只显示 `status='active'` 且未合并的 Project（归档别名不进入活跃列表、计入 `archivedCount`）。`buildRecentProjects` 通过 `resolveProjectAlias` 沿 `mergedIntoProjectId` 链解析：event 原始 `projectId` 属于当前 Project 的归档别名（含链）时，该事件可作为保留者的最近活动证据；事件的原始归因字段不被改写，Overview 的全局最近活动列表仍直接使用 `listActivityEvents()` 的原始事件。合并／拆分不产生新的 Overview 数据或事件；别名／归档行为由 0014 的 Project 页面完整呈现。

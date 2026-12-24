# Overview V2：简洁、项目优先的个人开发者工作台（0039）

> 0041 已按 [Graphite Ledger](overview-graphite-ledger-0041.md) 重新设计 Overview 的展示层；数据资格、排序、刷新/失败与去重语义继续沿用本文和 0012。

- 日期：2026-12-20
- 范围：仅 `apps/desktop/src/pages/OverviewPage.tsx`、`overviewModel.ts`、`styles.css` 的 Overview 区域及其测试/文档；未修改数据库、Migration、Rust、API/IPC、采集逻辑、其他页面或导航。
- 数据源：继续只调用既有五条只读 IPC —— `listProjects`、`listTasks`、`listActivityEvents`、`getGitHubConnection`、`listSources`；不新增请求，不做写入。

## 1. 布局与视觉层级

- 保留 `PageHeader`、横向 `Needs Attention`、底部数据源状态；桌面宽屏保持左右双栏（左：我的项目 / 最近工作，右：Agent 会话 / 今日任务），左列更宽。
- `≤1080px` 窗口宽度切换为单列，顺序为「我的项目 → Agent 会话 → 最近工作 → 今日任务」；`≤760px` 沿用既有的顶部换行导航。
- 四个主要卡片统一使用同一个 `--overview-card-pad` 内边距（18px，窄屏 16px）与 12px 圆角；`Needs Attention` 条沿用同一水平内边距。消除了项目行、任务行、提醒行中的嵌套卡片边框。
- Overview 的 `h1` 从全站默认的大号展示字收敛到 48px 上限（窄屏 36px），面板标题为 20px，项目名为 16px/600，作为项目行内的视觉重点；元数据为 11–12px，分支/哈希/时间使用等宽字体。
- 保持暗色 Linear token；不新增全局颜色或字体体系，不加载远程资源。

## 2. 我的项目（My Projects）

- 复用 `buildRecentProjects` 的既有资格、证据和排序逻辑，最多 4 个（2026-12-25 收紧）、仍链接 `/projects/:id`。
- 每个项目行现在展示：项目名称、最近观察到的分支、工作区状态、最近提交摘要（短哈希、主题、提交时间）、最近活动时间（无活动则如实显示暂无/最近确认时间）。
- 分支与工作区证据来自该项目**可访问** Git 路径的主工作区快照（优先 `isPrimary`，其次最近观察时间）；分离 HEAD 显示短 OID，未出生分支显示「尚无提交」，非 Git 项目显示「非 Git 项目」，快照缺失显示「Git 状态未读取」；不会用失联路径的旧快照。
- 有多个可用 Git 工作区时在行内说明数量。底部保留紧凑的已确认/符合条件/显示数量与已排除项；为空时用行内空状态和 Projects 入口，不再使用大容器。

## 3. 最近工作（Recent Work）

- 仍来自 `listActivityEvents()` 的默认可见事件，按 `id` 去重（第一次出现获胜；项目最近活动证据也使用同一去重集合）。
- 已知发生时间的事件按 0009 的既有比较器排序后，按**本机日历日**分组，日期组新到旧，组内 `occurredAt` 倒序；使用 `formatActivityDateHeading` 显示今天/昨天/日期。
- 每行展示来源（Task/Git/GitHub/Agent，未知类型保留原值）、项目名称（含 0014 归档别名归因与未知/未关联说明）、事件标题与受控 detail。发生时间在日期组 + 左列时间中，DevDesk 检测/确认时间在事实元数据中显式标为「检测于」；两个时间各有语义化 `<time dateTime>`。
- `occurredAt === null` 的记录绝不进入日期组，也不填充发生时间；单独展示在「发生时间未知 · 仅检测到」区，只显示检测时间。历史回填保留徽标，并按其真实 `occurredAt` 落入历史日期组。
- 已知列表仍上限 5 条、未知列表上限 3 条；截断在分组之前生效，避免显示未计入上限的额外行。隐藏数量以简短提示保留 Activity 入口。

## 4. 今日任务（Today's Tasks）

- 保留「今日」既有规则：本机日历日到期或创建的未删除 Task，同时命中只算一次。
- 面板显示「今日 N 个 · 未完成 M 个」；列表只展示未完成（非 DONE/CANCELLED）的今日 Task，最多 3 条，另有剩余数量提示。每行展示标题、状态（raw + 中文，文本与徽标并用）、截止日期/今天截止/已逾期/未设截止，以及已设置的优先级。
- 保留 `/tasks` 的「打开 Tasks 看板」入口与空态行动链接；删除首页完整六状态分布与所有 `.overview-distribution` UI 和模型字段。
- 无未删除 Task、今天无到期/新建 Task、今日均已结束三种情况分别给出紧凑、真实的空态，不伪造 0 以外的数据。

## 5. Agent Sessions、Needs Attention 与数据源状态

- `Agent 会话` 仍是真实不可用状态，但改为紧凑的行内空态：图标 + 一句话 + 既有 `Agents` 入口，不再渲染共享大 StatePanel；仍不调用任何伪造 Session API。
- `Needs Attention` 继续复用 `buildNeedsAttention` 既有规则与排序，不新增告警规则。无事项且读取完整时收敛为单行（≤56px 内容条）；加载中/失败时绝不显示「没有需要关注的事项」，并保留原因、重试与旧数据。
- 有事项时提醒行直接展示来源名称、来源类型、原因/时间、Task 状态/截止/Project，并可点击进入对应页面：来源 → `/settings`（来源卡片所在页面），Task 标题/操作 → `/tasks`，已解析 Project → `/projects/:id`。移除了主层原始 sourceId/reasonCode 等噪音，仍保留 `data-*` 可追溯标识与完整原因。
- GitHub 独立大卡移除，连接状态与真实错误（包括需要重新授权）并入底部 `数据源状态` 细带；所有真实 Source 以紧凑链接显示健康/鲜度/异常同步结果并链到 `/settings`。GitHub 与 Sources 的初始错误、刷新失败保留旧值语义保持。

## 6. 测试与真实窗口验证

### 前端自动测试

- `pnpm --dir apps/desktop exec vitest run src/Overview.test.tsx src/pages/overviewModel.test.ts`：**42 passed**。
- `pnpm --dir apps/desktop exec vitest run src/App.navigation.test.tsx`：**9 passed**。
- 最终前端全量：`pnpm --dir apps/desktop exec vitest run --maxWorkers=2 --testTimeout=20000`：**22 files / 362 tests passed**（宿主高负载，受控 workers）。
- `pnpm --dir apps/desktop build`：TypeScript + Vite 生产构建通过；仅有既有的 >500kB chunk 警告。
- 未修改 Rust，因此未重跑全量 Rust 套件。

### 真实运行证据

使用最终提交的代码在 Windows 上执行 Tauri release（`tauri build --no-bundle`，release 目标缓存路径 `C:\Users\asd11\AppData\Local\Temp\devdesk-targets\0016-release-fresh`，复用前确认无 cargo/rustc 进程并确认 `libsqlite3-sys` bindgen 生成文件存在）。启动真实桌面应用并连接用户本机现有数据库，读取真实状态：

- 1280×860 桌面窗口：页面无横向/纵向溢出，四个主要面板与底部来源条均在首屏内。
- 760px 宽窗口（WebView 内宽 744px，高 1411px）：无横向溢出（`documentScrollWidth === innerWidth`），单列顺序和布局正常；`1080/1100` 附近边界也核对过无溢出。

真实截图（当前本机数据：1 个已确认 Project `carr_demo`、0 个 Task、0 条 Activity、GitHub 已连接、三个来源健康未知且尚未确认；没有为截图修改或伪造数据）：

- [桌面窗口 1280×860](evidence/overview-v2-desktop.png)
- [缩窄窗口 760px 外宽（744px 内宽）](evidence/overview-v2-narrow.png)

## 7. 已知限制

- 当前代码/API 没有 AgentSession 读取入口，Agents 仍是诚实占位；受「不修改 API/IPC、不使用 Mock 数据」约束，本轮只把真实无数据态压缩为紧凑空状态。未来接入真实 Session API 后，同一面板位置可直接承接最近 2–3 条会话。
- 本机真实数据当前没有 Task 与 Activity，因此真实截图呈现的是真实空态；有数据时的排序、分组、去重、时间区分、上限与错误语义由 42 项聚焦测试和全量 362 项前端测试覆盖。
- 既有首页无每 Task / 每 Source 的独立详情路由；提醒按对应页面跳转到 Tasks 看板 / Settings 来源区（Project 可直达详情），未为 Overview 新增路由或修改其他页面。

# 页面进入 15 分钟复用窗口（0068）

- 日期：2026-12-25（Asia/Shanghai）
- 范围：只改前端页面进入触发的刷新调度：Source 自动刷新与 Project 详情进入自动观察。不新增后端命令、schema、migration 或缓存持久化，不改变 TTL、Source `refreshIntervalMs` 默认值与外部只读边界。
- 来源：用户反馈「进入每个页面前，如果现有的数据是 15 分钟以内的，可以不用去刷新获取」。

## 1. 页面进入复用窗口

新增 [pageEntryReuse.ts](../../apps/desktop/src/pageEntryReuse.ts)：

- `PAGE_ENTRY_REUSE_WINDOW_MS = 15 * 60 * 1000`。
- `isReusableForPageEntry(confirmedAt, now)`：列表必须非空，**每一项**都有成功确认时间，且 `now - timestamp < 15 分钟`。`null`（缺少确认）不复用；恰好 15 分钟（`now - timestamp === 15 分钟`）起视为到期，会刷新。时钟略落后于写入的确认时间（未来时间）按仍新鲜处理。

该窗口是**页面进入调度规则**，不是鲜度 TTL，也不是 Source 的 `refreshIntervalMs`：

- TTL（`ttlMs`）仍只决定 `UNVERIFIED／FRESH／STALE`。
- 后台 10 分钟定时器、窗口重新可见（`visibilitychange`）仍按 Source `refreshIntervalMs` 与 `latestSync` 失败重试判断到期。
- 手动刷新按钮无条件执行。

## 2. Source 自动刷新（autoRefresh.tsx）

`AutoRefreshProvider` 把触发分成两类：

- `page-entry`：路由进入（`location.key` 变化），包括冷启动首个可刷新路由、`/` → `/overview` 重定向后的目标路由与已知深链接。
- `background`：`AUTO_REFRESH_INTERVAL_MS`（10 分钟）定时器与窗口重新可见。

### page-entry

`sourceNeedsPageEntryRefresh(source, now)`：

1. `latestSync` 存在且 `result !== 'SUCCEEDED'`（FAILED／PARTIAL／CANCELLED）→ 仍刷新，保留失败／部分完成的重试规则。
2. 否则取「当前确认时间」：有 `scopes` 时取所有 scope 的 `lastConfirmedAt`；没有 scope 时退回 `lastSuccessAt`。
3. 全部存在且都不足 15 分钟 → 跳过该 Source 的 `refreshSource` / `syncGithub*`；没有任何确认、任一当前 scope 未确认（`null`）、任一 scope 已满 15 分钟 → 刷新。

`page-entry` 不再用 `refreshIntervalMs` 做门槛：例如 Git／Agent 数据 6 分钟前成功确认，过去会因 5 分钟周期而在进入页面时刷新；现在 15 分钟内直接复用。达到 15 分钟后页面进入会刷新。Scanner／GitHub 的周期本来就是 15 分钟，结果一致。

### background 与手动

`sourceNeedsAutoRefresh(source, now)` 不变：失败／部分完成重试；否则以当前 scope 的最早确认与 `refreshIntervalMs` 比较。`refreshDataForScope(api, scope, trigger = 'background')` 的默认参数保持旧调用方（含既有测试）行为；`page-entry` 由 Provider 的路由 effect 显式传入。并发车道、顺序（scanner → git；GitHub PR → Issue → Repo）、失败隔离、scope 映射与 revision 不变。

页面进入时命中复用窗口：`refreshDataForScope` 只调用本地 `listSources()` 判定后返回，不调用任何 `refreshSource` / `syncGithub*`。冷启动门控随这个快速返回立即放行（仍显示短暂加载态），页面首次挂载读到已存数据；不会等待被跳过的获取，也不会出现旧 `STALE` 闪变：数据不足 15 分钟的依赖条件正是它有成功确认，若 Source 自身 TTL 已过则 `freshness` 直接按真实 TTL 呈现。

### 触发切换

一个刷新在途时又收到新的触发（例如后台定时器运行中进入页面），队列中的下一次运行沿用当前已观察到的路径；若排队期间有任一 `page-entry` 请求，则以 `page-entry` 规则运行，避免页面进入意外退回 5 分钟周期刷新。

## 3. Project 详情进入的自动观察

`ProjectDetailPage.loadProject()` 在 `getProject` 之后按 `loaded.paths` 判断：

- 所有 active `ProjectPath.lastVerifiedAt` 均存在且都不足 15 分钟 → 跳过本次自动 `refreshProject`，直接展示刚读取的快照。
- 任一 `lastVerifiedAt === null`、或任一已满 15 分钟 → 仍自动 `refreshProject` 一次（原有行为）。
- 手动「刷新观察」、自动观察失败的错误与「重试刷新观察」、请求序号竞态保护、离开/切换 Project 的失效逻辑均不变。
- 加载态说明改为「正在读取 Project 和本地 Git 观察与路径状态。」，不再承诺必然自动刷新。

`lastVerifiedAt` 是最近一次成功的本地观察时间（`lastScannedAt` 是最近一次尝试时间）；因此使用成功确认而不是尝试时间。无路径的 Project 仍执行一次（与原行为一致）。

## 4. 未纳入本次

- Projects 页 GitHub 引导的只读仓库目录请求（`listGithubAvailableRepositories`）与 Agents 页本机打开条件检查不是 Source 自动刷新或 Project 进入自动观察，本次未改；它们没有可用于 15 分钟窗口的持久成功确认时间。
- 不做页面读数缓存层、不持久化任何新缓存、不新增 Settings 项。
- 不调整 Source 的 `refreshIntervalMs`／TTL 默认值。

## 5. 测试与验证

- `apps/desktop/src/pageEntryReuse.test.ts`：15 分钟严格边界（14:59.999 复用、15:00 不复用）、多 scope 全部需要新鲜、null 与空列表不复用。
- `apps/desktop/src/autoRefresh.test.tsx`：page-entry 复用 15 分钟内的 Git／Agent／GitHub（`all` 与 `github-*` scope）、边界刷新、任一 scope 未确认／过期／FAILED／PARTIAL 仍刷新、6 分钟数据 page-entry 跳过但 background 仍按 5 分钟周期刷新；Provider 冷启动遇 15 分钟内数据立即放行且不调用 `refreshSource`，定时器在复用后仍按 Source 周期刷新。
- `apps/desktop/src/Projects.test.tsx`：所有路径 `lastVerifiedAt` 在 15 分钟内时进入详情跳过 `refreshProject`；恰好 15 分钟、任一旧路径、`lastVerifiedAt === null` 仍观察一次；复用后手动「刷新观察」仍执行；既有进入观察加载、失败重试、竞态与错误断言继续通过。
- 受影响旧测试：`autoRefresh.test.tsx`、`startupRefresh.test.tsx`、`Projects.test.tsx` 等。

### 验证结果（2026-12-25，任务 worktree）

- `pnpm --dir apps/desktop exec vitest run src/autoRefresh.test.tsx src/pageEntryReuse.test.ts src/startupRefresh.test.tsx --maxWorkers=2`：3 文件 / 26 项通过。
- `pnpm --dir apps/desktop exec vitest run src/Projects.test.tsx --maxWorkers=2`：1 文件 / 78 项通过。
- `pnpm --dir apps/desktop build`：`tsc --noEmit` 与 Vite 生产构建通过（仅既有 >500 kB chunk 提示）。
- 前端全量 `pnpm --dir apps/desktop exec vitest run --maxWorkers=2 --testTimeout=20000`：42 文件通过、1 个性能探针文件按条件跳过；551 项通过、1 项跳过。
- 无 Rust 代码改动；未跑 Rust 全量。未做真实窗口走查（本任务无 UI 视觉/交互变更；行为由上述组件测试覆盖）。

## 6. 后续修正（0069）

0068 之后用户反馈每次进入 Agents／Overview 仍等待数秒。追查确认：复用命中时 `refreshDataForScope` 没发起获取，Provider 仍发布了 revision，页面首次读取被立即发起的静默重读作废（并让 Overview 的 `refreshing` 卡住）；另有 `listAgents` 中逐个 spawn git 与 `getAgentOpenReadiness` 每次都跑 PowerShell Appx 查询的开销。修复见 [Agents／Overview 页面进入性能修复（0069）](agents-overview-entry-performance-0069.md)：仅在真正发起获取时发布 revision；Overview 由最新提交的加载清除刷新态；Git common dir 探测有界并发；Codex 可执行文件发现结果缓存。15 分钟复用窗口规则本身不变。

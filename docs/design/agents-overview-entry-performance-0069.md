# Agents／Overview 页面进入性能修复（0069）

- 日期：2026-12-26（Asia/Shanghai）
- 来源：用户反馈 0068 之后进入 Agents 与 Overview 仍每次等待数秒，页面看起来一直在刷新。
- 范围：前端刷新协调与 Overview 加载状态；Rust `list_agents` 的 Git common dir 探测与 Codex 可执行文件发现缓存。不改 `refreshIntervalMs`／TTL、schema/migration、外部只读边界或候选 Project 规则。

## 1. 根因（有证据）

### 1.1 0068 复用命中后仍发布 revision → 页面重复加载 + Overview 刷新态卡住

`refreshDataForScope` 原来只返回 `void`；`AutoRefreshProvider` 的 `finally` 无条件 `setRevision((value) => value + 1)`。0068 命中 15 分钟复用窗口时没有发起任何获取、很快结束，于是 revision 在页面刚挂载、首次加载尚在途时发布。`useAfterAutoRefresh` 立刻发起第二次（静默）`loadOverview(true)` / `loadAgents(true)`：同一轮数据（尤其昂贵的 `listAgents`）被请求两次，第一次非静默请求被作废。

`OverviewPage.loadOverview` 还有一个状态竞态：

- 旧请求在 `if (requestId !== requestRef.current) return;` 早退，不清理 `refreshing`；
- 只有 `!silent` 的请求在结尾 `setRefreshing(false)`。

所以非静默首读被静默重读顶掉时，静默请求提交了数据却从不清 `refreshing`：数据已显示，页头「正在刷新…」和禁用的「刷新 Overview」按钮一直保留。真实窗口 UIA 读取确认：数据块齐全、按钮 disabled、文案仍在。

### 1.2 `listAgents` 中串行 spawn git

`list_agents` 对每个未关联且不匹配任何 ProjectPath 前缀的 session 调用 `resolve_session_association` → `git_common_key` → `run_git_safe(... "rev-parse", "--git-common-dir")`。缓存只在单次 `list_agents` 调用内按路径缓存，但不同 cwd 有 22 个（真实 DB），加上 6 个 Project root，逐个 await。

- 真实 DB（186 session，22 个未匹配 cwd）实测：逐条 `git -C <cwd> rev-parse --git-common-dir` 合计约 1.06 s（单次 44–57 ms）。
- Overview 与 Agents 每次进入都会调用 `listAgents`；加上 1.1 的重复加载，每轮做了两次。

### 1.3 `getAgentOpenReadiness` 每次跑 PowerShell Appx 查询

`getAgentOpenReadiness` → `launchers_for_key('codex')` → `CodexAdapter::for_current_user()` → `find_bundled_codex_executable()`。非提升权限下 WindowsApps 不可读（实测 Access denied），该函数每次先读目录失败，再无条件执行 `powershell.exe Get-AppxPackage -Name 'OpenAI.Codex' ...`；本机实测单次 0.8–0.9 s（两次探针 0.91 s／0.81 s）。`CodexAdapter::for_current_user()` 也被每次 Codex 来源刷新使用。

## 2. 修复

### 2.1 只在真正发起过获取时发布 revision

- `refreshDataForScope`、`tryRefreshSource`、`trySync`、`syncGithubForScope` 返回本轮是否至少发起过一次 refresh/sync。失败也算“已发起”（Source 会记录真实错误，页面仍应重读）；只复用数据、没发请求时为 false。
- `AutoRefreshProvider` 仅当 `didRefresh` 时 `setRevision((value) => value + 1)`。页面进入纯复用命中时不再发布 revision，因此没有第二次静默读；目标页面自己的首次读取只跑一次。冷启动门控仍在该轮结束后放行（与是否真正刷新无关）。
- `scope === 'none'` 与 `/tasks` 等无刷新的路由不再发布空 revision。

### 2.2 Overview 刷新状态由最新提交者清除

- `loadOverview` 在提交最新结果后无条件 `setRefreshing(false)`（无论 silent）；被顶掉的旧请求仍被 requestId 丢弃。静默重读顶掉非静默加载时，最新数据提交时即可结束「正在刷新…」与禁用按钮。
- 其它页面（Agents／Activity／Projects／GitHub hooks）的 `finally` 或已提交路径本就会清 loading，未改。

### 2.3 `list_agents` 的 Git common dir 探测有界并发

- `list_agents` 加载完各 provider 的 session 行后，先调用 `agent_projects::prefetch_git_common_keys`：
  - 只挑会进入 git 弱候选分支的会话：未关联、非 USER、cwd 存在、`match_by_path` 的 exact／ancestors 为空；
  - 对去重后的 cwd 与 active Project 根路径，每批最多 8 个并发执行同一个 `run_git_safe(... rev-parse --git-common-dir)` 逻辑；结果（成功或 `None`）写入原先的 `cwd_common_cache`／`root_common_cache`；
  - 随后的 `resolve_session_association` 仍调用 `git_common_key` 并命中缓存，输出（GitCommon 弱候选／无候选）与原有顺序一致。失败、非 Git、无权限的路径仍按原逻辑得到 `None`，不会被当作有效证据。
- 未改候选规则，也不持久化新的 Git 信息。

### 2.4 Codex 可执行文件发现缓存

- `find_bundled_codex_executable` 增加进程内缓存（`Mutex<BundledCodexCache>`），TTL 15 分钟；`Some` 与 `None` 都缓存。
- 首次调用仍同步执行原有查找。TTL 内直接复用；到期后返回旧值且只由一个后台线程重新执行原有 WindowsApps 目录 + PowerShell Appx 查询，下一次调用使用刷新后的值。因此新装／升级 Codex 在 TTL 到期后的后台复查中就会被发现，同时不阻塞页面进入或 Codex 刷新。
- 不改发现逻辑本身、不新增持久化；`CodexAdapter::for_current_user()` 的调用方（readyness 与刷新）自动受益。

### 2.5 StrictMode 下的重复读取去重（开发态）

真实窗口经 Vite dev 运行，React `StrictMode` 会把每个页面挂载时的读取 effect 执行两次：第一次 effect 的 cleanup 使请求序号失效，但已经发出的 IPC 读取仍然在跑。`tauriApi` 的只读方法现在经 `readDedupe.ts` 的 `dedupeInFlightRead` 合并同一 key 的在途 promise：同一次挂载的两个 effect（以及页面进入与后续重读重叠时）共享同一次 `listAgents`／`listProjects`／`listSources`／`getAgentOpenReadiness` 等调用。promise settle 后条目立即删除，**不是缓存**，之后的调用仍读取最新数据；变更命令与选择对话框不包裹。`readDedupe.test.ts` 覆盖同 key 共享、结束后释放、不同 key 不共享、失败后可重试。

## 3. 边界

- 不改 Source 的 `refreshIntervalMs`（300000／900000）与 TTL（900000／1800000）、15 分钟页面进入复用窗口逻辑；不新增设置、不写 DB migration。
- 不改 `listAgents` 返回的数据／排序、候选 Project 规则、AgentSession 状态语义；不改打开 Agent 命令。
- 真实窗口观察在用户已运行的 tauri dev 实例上通过 UIA 读取并调用其导航链接进入页面；未重启应用、未修改业务数据。

## 4. 测试与验证

### 自动检查（2026-12-26，任务 worktree）

- `pnpm --dir apps/desktop exec vitest run src/autoRefresh.test.tsx src/startupRefresh.test.tsx src/readDedupe.test.ts --maxWorkers=2`：3 文件／27 项通过。
- `pnpm --dir apps/desktop exec vitest run --maxWorkers=2 --testTimeout=20000`：45 文件通过、1 个性能探针文件按条件跳过；573 项通过、1 项跳过。
- `pnpm --dir apps/desktop build`：`tsc --noEmit` 与 Vite 生产构建通过（仅既有 >500 kB chunk 提示）。
- `cargo test --lib agents::tests`：19 passed（82 filtered）；`cargo test --lib external_open::tests`：10 passed；`cargo test --test agent_projects`：6 passed。
- `cargo fmt --all -- --check` 通过；`cargo clippy --all-targets -- -D warnings` 通过。
- 构建 target：`F:\AI_space\devdesk-targets\0069`（本任务独立 target，未复用其它 worktree 的可变目录）。

### 真实数据计时探针（复制自本机数据库，不写回）

数据库快照：`%TEMP%\devdesk-0069-db-snapshot`（187 session，4 provider），与实时业务库隔离；探针是临时 example，测完已删除。

**`list_agents`**（同一构建分别临时停用／启用预取；停用即恢复原串行路径）：

| 轮次 | 停用预取（原串行） | 启用预取（本次修复） |
|---|---:|---:|
| 第 1 轮 | 1453 ms | 441 ms |
| 第 2 轮 | 1441 ms | 550 ms |
| 第 3 轮 | 1436 ms | 547 ms |

**`agent_open_readiness`**（Codex 缓存启用）：首次冷缓存 924 ms（仍需一次 PowerShell），随后两轮 17 ms。停用预取的对照运行里同一缓存表现为 841 ms → 16 ms → 15 ms，说明重复调用命中缓存，不再反复支付 PowerShell。修复前每次调用都会重新执行 Appx 查询（探针实测单次 0.91 s／0.81 s），因此原先每个进入页面都会反复付费。

对照：本机逐条 `git rev-parse --git-common-dir` 22 个不同 cwd 合计约 1.06 s（单条 44–57 ms）。`list_agents` 每轮约 1.45 s 的串行 git 探测在修复后约 0.44–0.55 s（有界并发预取）；再加上 0069 去掉了页面进入复用命中后的第二次整轮读取与 StrictMode 的重复 IPC 读取，页面进入不再重复做两到三轮同样的重读。

### 真实窗口观察（tauri dev / Vite，2026-12-26）

- 合并 0069 后 tauri dev 自动增量重编译并重启新窗口：Overview 数据齐全，「正在刷新…」不再残留，「刷新 Overview」按钮可用。修复前同一窗口在 0068 后出现过“数据已全部加载、页头一直正在刷新…、按钮 disabled”的 UIA 现场。
- 通过导航链接（UIA Invoke）实测 09:32 前后 Overview ↔ Agents 多次进入：页面都能完成加载，未再出现永久「正在刷新…」状态。UI Automation 全树读取单次约 0.36–0.44 s，观测到的「调用→加载完成」约 1.5–2.3 s（包含轮询读取开销）；没有把这段包含工具开销的数字当作纯页面耗时。
- 该实例仍运行 Vite 开发模式（React StrictMode 的开发态双调用已由 `readDedupe` 合并），生产静态构建的页面耗时不在此测量内。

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

## 3. 边界

- 不改 Source 的 `refreshIntervalMs`（300000／900000）与 TTL（900000／1800000）、15 分钟页面进入复用窗口逻辑；不新增设置、不写 DB migration。
- 不改 `listAgents` 返回的数据／排序、候选 Project 规则、AgentSession 状态语义；不改打开 Agent 命令。
- 真实窗口观察在用户已运行的 tauri dev 实例上进行只读 UIA 读取（不点击／不重启）。

## 4. 测试与验证

（待任务完成后补充实测结果与命令计数。）

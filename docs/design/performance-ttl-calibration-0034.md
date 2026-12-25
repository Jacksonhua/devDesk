# 性能、资源与 TTL／周期校准（0034）

- 日期：2026-12-25（Asia/Shanghai）
- 范围：以可重复的合成数据测量本地采集、数据库事务、大 Task／Activity 集和界面渲染，并把最终刷新周期与 TTL 写入每个 Source；不增加 Settings 编辑项，不改变只读边界或 Activity 历史语义。
- 结论：采用“Project Scanner／GitHub 15 分钟周期、30 分钟 TTL；Git／四个 Agent Source 5 分钟周期、15 分钟 TTL”。两个值分别持久化、分别触发自动刷新与鲜度判定；它们不是 SLA，也没有统一换算公式。

## 1. 最终内部默认值

| Source 身份 | `refresh_interval_ms` | `ttl_ms` | 理由 |
|---|---:|---:|---|
| `project_scanner` | 900000（15 分钟） | 1800000（30 分钟） | 全目录遍历并校验 Git 工作树，是本地来源中最重的一类；实测相对 15 分钟仍有大量余量。目录变化不需要近实时，30 分钟允许跳过一轮自动刷新后保留已确认数据。 |
| `git` | 300000（5 分钟） | 900000（15 分钟） | 本地分支、工作区和提交变化需要较快被观察到；实测多次刷新整个 24 仓库集仍不到 10 秒。15 分钟 TTL 独立按可接受的新鲜度窗口选择。 |
| `agent_codex` | 300000（5 分钟） | 900000（15 分钟） | 500 个合成会话的首次／重复读取在一秒量级，5 分钟足够跟随活跃会话且不持续扫描。 |
| `agent_opencode` | 300000（5 分钟） | 900000（15 分钟） | 单个只读 SQLite 投影，是本组最轻的来源；保留与其它 Agent 相同的感知周期，TTL 独立设为 15 分钟。 |
| `agent_claude_code` | 300000（5 分钟） | 900000（15 分钟） | 500 个 JSONL 文件的白名单元数据读取为亚秒级；5 分钟周期覆盖活跃工作，15 分钟允许短暂失败或关闭后仍不立即过期。 |
| `agent_dsh` | 300000（5 分钟） | 900000（15 分钟） | 500 个 zstd 会话头加少量标题投影仍需解压，但实测耗时远低于周期；5 分钟足够，TTL 不共享计算公式。 |
| `github` | 900000（15 分钟） | 1800000（30 分钟） | 一个 Source 统一拥有选中 Repo／PR／Issue 的远程同步；外部网络和 rate limit 主导成本，本地 100 个快照写入只占约 0.2 秒（debug）。15 分钟控制 API 轮询频率，30 分钟允许一轮远程失败后仍保留最近确认，而不是把轮询周期当 TTL。 |

`github` 按 ADR-0019 只有一个 Source 实例；页面只调用当前视图相关的 Repo／PR／Issue 端点。最终值同时写在：

- `apps/desktop/src-tauri/src/sources.rs` 的 `SourcePolicy` 常量；
- migration `0024_source_refresh_calibration.sql` 的既有 Source 行与新增 `refresh_interval_ms` 列；
- `SourceView`／`Source` 的只读字段 `refreshIntervalMs` 与 `ttlMs`；
- 权威文档 [COLLECTOR_SPEC §5](../../DevDesk_Documentation/architecture/COLLECTOR_SPEC.md)、ARCHITECTURE、DATA_MODEL 与本文。

Settings 只读显示“内部刷新周期：…（只读）”和“内部 TTL：…（只读）”；没有新增数字输入、频率设置或客户端可传 TTL／周期参数。原有启用／停用与手动刷新保留。自动刷新按每个 Source 的 `refreshIntervalMs` 和当前 scope 中最早的确认时间判断到期；`latestSync` 的失败／部分完成仍允许重试；TTL 不参与刷新到期，只决定 `UNVERIFIED`／`FRESH`／`STALE` 与 Needs Attention。2026-12-25 的 0068 起，**页面进入**触发的刷新在原有周期之上另加 15 分钟复用窗口（不足 15 分钟的已确认数据不重新获取）；后台定时与窗口可见性刷新仍按本节周期。窗口、边界与不适用范围见 [页面进入 15 分钟复用窗口（0068）](page-entry-refresh-reuse-0068.md)。

## 2. 可重复合成负载

探针位于 [performance_probe.rs](../../apps/desktop/src-tauri/examples/performance_probe.rs)，运行包装脚本位于 [run-performance-probe.ps1](../../tools/run-performance-probe.ps1)。全部数据来自新建的临时目录和临时 SQLite，不使用真实项目、Agent 会话、GitHub 凭据或用户数据库；不写 Git 之外的外部系统。

固定 fixture：

- 24 个本地 Git 仓库，每仓 5 个提交（120 个提交）；
- Codex／OpenCode／Claude Code／DSH 各 500 个合成会话，共 2000 个（只用虚构元数据；正文探针不会入库）；
- 100 个合成 GitHubRepo 快照（只测量本地持久化，不访问 GitHub 网络）；
- 1000 个通过真实 `create_task` 原子事务创建的 Task 及其 Activity，再插入 9000 个合成的 GIT Activity；最终查询到 **10121** 行可见 Activity（包含前置 Git 采集产生的合法行）；
- 1 个损坏 Codex 文件与 1 个被移除的 Git 路径，用于失败边界；不用于主耗时。

环境：

- Windows 11 家庭版 10.0.26200，Intel Core i5-12400F（6 核 12 线程），约 16 GB 内存；
- Rust 1.100.1，Node.js v24.17.0，pnpm 10.34.9；
- Cargo 独立 target：`F:\\AI_space\\devdesk-targets\\0034`；探针使用 release profile（见下方原始结果），不与其它 worktree 共用可变 target。

命令：

```powershell
$env:CARGO_TARGET_DIR='F:\AI_space\devdesk-targets\0034'
pnpm --dir apps/desktop install --frozen-lockfile
powershell -NoProfile -ExecutionPolicy Bypass -File tools/run-performance-probe.ps1 -TargetDir $env:CARGO_TARGET_DIR -Profile release
$env:VITE_DEV_DESK_PERF_PROBE='1'
pnpm --dir apps/desktop exec vitest run src/performance.test.tsx --reporter=verbose
```

脚本将原始 JSON 日志写到 target 目录的 `0034-probe-release.log`，并打印进程级 CPU 与峰值工作集；这些日志在 worktree 外，不提交个人环境数据或未脱敏日志。

## 3. 实测结果

### 3.1 采集、数据库与操作耗时

以下是 release 探针的阶段结果（毫秒；每个阶段一次，fixture 创建不计入采集耗时）：

| 阶段 | 耗时 ms | 结果／规模 |
|---|---:|---|
| `startup_cold_migrations` | 164.2 | 24 个 migration；新库初始逻辑大小 389120 B |
| `startup_warm_open` | 3.2 | 同一临时库再次打开 |
| `scanner_first_scan` | 6262.0 | 24 个候选，0 warning，含 Git 校验 |
| `git_initial_refresh` | 9592.2 | 24 个 scope，SUCCEEDED |
| `git_unchanged_refresh` | 6814.2 | 24 个 scope，无变化 SUCCEEDED |
| `git_changed_refresh` | 6468.1 | 1 个真实新提交后 24 个 scope，SUCCEEDED |
| `scanner_unchanged_refresh` | 6533.5 | 重复扫描，SUCCEEDED |
| `agent_codex_first_refresh` | 1071.2 | 500 会话，SUCCEEDED |
| `agent_codex_unchanged_refresh` | 974.9 | 500 会话，无变化 SUCCEEDED |
| `agent_opencode_first_refresh` | 84.6 | 500 会话，SUCCEEDED |
| `agent_opencode_unchanged_refresh` | 73.6 | 500 会话，无变化 SUCCEEDED |
| `agent_claude_code_first_refresh` | 135.7 | 500 会话，SUCCEEDED |
| `agent_claude_code_unchanged_refresh` | 112.0 | 500 会话，无变化 SUCCEEDED |
| `agent_dsh_first_refresh` | 267.7 | 500 会话，SUCCEEDED |
| `agent_dsh_unchanged_refresh` | 213.2 | 500 会话，无变化 SUCCEEDED |
| `github_repo_snapshot_persist_100` | 201.1 | 100 个本地快照写入事务（不含网络） |
| `tasks_atomic_create_1000_with_activity` | 2174.6 | 1000 个 Task＋对应原子 Activity |
| `tasks_list_large` | 8.9 | 读取 1000 个 Task |
| `activity_list_large` | 102.7 | 读取 10121 行可见 Activity |
| `failure_boundary_corrupt_codex_file` | 1095.4 | 返回成功、500 会话保留、SyncResult PARTIAL、`codex-session-invalid` |
| `failure_boundary_missing_git_path` | 6378.0 | 23/24 scope 刷新，SyncResult PARTIAL，Health AVAILABLE |

探针脚本运行时进程级总耗时 **99980 ms**（含 24 仓库／120 提交的 fixture 创建 37907.7 ms 和全部阶段），进程 CPU **10188 ms**，峰值工作集 **44.9 MiB**。这些是整个探针进程的数字，不是单个阶段；原始完整输出见 target 目录 `0034-probe-release.log`。

观察：最重的一次本地采集是 24 仓库 Git 初始刷新（9.6 秒），仍不到 5 分钟周期的 1/30；重复／有变化 Git 刷新约 6.5–6.8 秒，Scanner 重复约 6.5 秒，全部 Agent 首次／无变化刷新低于 1.1 秒。因此表 1 的 5 分钟／15 分钟周期有充分头部余量，且没有为了压低耗时跳过 Git 验证、历史或失败路径。

### 3.2 较大 Task／Activity 集和界面响应

| 页面 | 数据规模 | 3 次耗时 ms | 中位数 ms |
|---|---:|---|---:|
| Tasks | 1000 个 Task（六列全部渲染） | 931.1、3015.4、1914.8 | 1914.8 |
| Activity | 10000 行同一天 Activity | 7577.0、9978.5、9519.2 | 9519.2 |

界面探针是 Vitest + jsdom 的 list-to-DOM 渲染，包含 API 读取、React 渲染和真实 DOM 节点写入；**不是** WebView2 的布局／绘制或系统合成指标，不宣称等同于真实窗口的端到端帧耗时。它用于在相同机器上重复比较数据规模变化，并作为本轮界面响应基线。1000 Task 与 10000 单日 Activity 均完成渲染（没有崩溃／超时，三次重复一致），但后者约 9.5 秒表明未分页／未虚拟化的大 Activity 列表在 jsdom 基线中响应偏慢；这是本轮记录的 UI 规模边界，不用截断、隐藏数据或跳过测试来“优化”。后续若真实窗口也复现秒级响应，应单独立项评估分页／虚拟化，而不是在 TTL 校准中改变 Activity 语义。

### 3.3 数据库增长

| 测量点 | 逻辑大小 B | 磁盘大小 B |
|---|---:|---:|
| 24 个 migration 完成 | 389120 | 421888 |
| 大 Task／Activity 集插入前 | 1372160 | 1404928 |
| 1000 Task＋1000 原子 TASK Activity＋9000 合成 GIT Activity 后 | 4530176 | 4562944 |

`logicalBytes` 是 SQLite `page_count * page_size`；`diskBytes` 是主库加 `-wal`／`-shm` 的实际字节数（在测量点做 passive checkpoint）。大 Task／Activity 集增加 **3158016 B，约 3.01 MiB**，与 1000 条 Task、1000 条原子 TASK Activity 与 9000 条合成 GIT Activity 的预期规模相符；没有把数据库增长误报成错误，也没有删除任何历史来“优化”。

### 3.4 失败边界

- 在 500 个正常 Codex 会话之外加入 1 个 `not-json` 文件：刷新返回成功状态并持久化 **PARTIAL**，错误码 `codex-session-invalid`，原有 500 个会话仍在，未因单个坏文件丢弃已确认数据；见阶段表。
- 移除 24 个 Git 路径中的一个后刷新：**23/24** 个 scope 成功确认，结果 **PARTIAL**，Source Health 仍为 `AVAILABLE`；失败路径没有被删除或伪装成刷新成功。
- 目标规模（24 仓库、四个 Agent 各 500 会话、1000 Tasks、约 1 万 Activity）下没有崩溃或超时；没有外推到更大规模，也没有把“没失败”说成已证明无限容量。GitHub 真实网络失败／限流由既有 scope 测试覆盖，本探针只记录本地快照写入。

## 4. 时钟与回归测试

后端集成测试 `apps/desktop/src-tauri/tests/sources.rs` 覆盖：

- 注入 `now` 的 `UNVERIFIED`、`FRESH`（含 `age == ttl`）、`STALE`（`age == ttl + 1`），以及时钟落后于确认时间时不误判过期；
- 每个已 seed 的 Source 与惰性创建的 GitHub Source 使用表中的 `refresh_interval_ms` 与 `ttl_ms`，且 TTL 不等于周期；周期与 TTL 都由独立策略值提供；
- Git 有多个 scope 时，部分成功只推进成功 scope 的确认；另一个 scope 保留旧确认并独立变 STALE；Source 汇总取最弱 scope；
- 成功但未变化的再次确认推进最后成功时间与确认时间，不增加 Activity 行；之后用 `t_from + ttl` 仍 FRESH、`+ ttl + 1` 才 STALE；
- 同步失败只写 FAILED SyncResult 和未覆盖 coverage，保留 `AVAILABLE`、旧 `last_success_at` 与 TTL 内 FRESH，超过 TTL 才 STALE。

前端 `autoRefresh.test.tsx` 覆盖按各 Source 周期／最早 scope 确认到期、TTL 数值变化不改变到期结果、失败来源重试，以及设置页只读显示、没有 `textbox`／`spinbutton` 编辑项；原有启用／停用与手动刷新断言保留。迁移版本与硬编码 schema 断言已全局更新到 24，所有改动见任务提交。

## 5. 边界与后续

- 不新增可编辑设置、可配置高级项或新通知规则；任何建议轮询值都不是 SLA。
- GitHub 的真实网络耗时、rate limit 与 token 刷新由既有只读同步测试与后续真实连接验收覆盖；本探针不模拟或编造网络延迟。
- 无 ADR 变更：继续遵守 ADR-0009（三轴分离）、ADR-0019（唯一 Source 所有权）与 V1 只读边界；不补造历史、不跳过来源失败。

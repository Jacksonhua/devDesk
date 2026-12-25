# 跨来源故障、升级与恢复演练（0033）

- 日期：2026-12-25（Asia/Shanghai）
- 范围：在 DevDesk V1 的 Project／Git／Task／Agent／GitHub 数据同时存在时，验证来源隔离、写入原子性、版本升级、WAL 安全备份恢复与历史保留；不新增产品功能、不改变只读边界、不修改已发布 Migration。
- 结论：本轮系统级演练 **6／6 通过**，未发现需要修改产品代码的跨切片缺陷；现有分来源故障回归继续作为覆盖面证据。0035 可直接使用本文的矩阵与复现命令做人工验收输入。

## 1. 环境与脱敏 fixture

### 1.1 环境

- Windows 11 家庭版 10.0.26200，Intel Core i5-12400F（12 逻辑处理器），约 16 GB 内存。
- Rust 1.100.1，Cargo 1.100.1；Git 2.45.2（Windows）；SQLite 3.49.1（测试夹具用 Python 辅助检查 schema）。
- 每个实现／门禁使用独立 Cargo target：`F:/AI_space/devdesk-targets/0033`（不在 `%TEMP%` 下，不复用其他任务的可变 target）。
- 测试全部新建临时目录、临时 SQLite 数据库和临时 Git 仓库；不读取真实用户数据库、真实 Agent 会话、真实 GitHub 凭据或网络。

### 1.2 固定合成 fixture

新集成测试位于 [cross_source_drills.rs](../../apps/desktop/src-tauri/tests/cross_source_drills.rs)。fixture 只用虚构名称、占位哈希与 `example.invalid` 邮箱，不含令牌、私密对话或完整用户路径：

| 层 | 合成数据 |
|---|---|
| Project | 1 个 ACTIVE Project、1 个 ARCHIVED 合并别名、1 个 Git ProjectPath、1 个 Git 快照、1 个 ProjectRepo 关联 |
| Task | 活跃 Task、DONE Task（含 `completed_at`）、逻辑删除 Task（含 `deleted_at`）；4 条 TaskLink 分别指向 AgentSession、Issue、PR 与已删除 Task |
| Agent | `agent_codex` 元数据会话 1 条（仅有标题、来源引用、状态与时间，不含正文）；Source 状态为 UNAVAILABLE + `codex-not-installed` 的合成失败记录 |
| GitHub | 1 个 Repo 与选中记录、1 个 Issue、1 个 PR、Issue／PR 分页游标、详情缓存、PR 基线，以及仅保存引用名的合成连接行 |
| 来源状态与历史 | 7 个 Source（Scanner、Git、4 个 Agent、GitHub），分别带 AVAILABLE／UNAVAILABLE／PERMISSION_DENIED；3 条成功／部分／失败 SyncRecord 与 4 条 coverage（含“部分覆盖”未刷新 scope）；Git commit cursor、baseline anchor 与 change baseline |
| Activity | TASK、GIT（`is_backfilled = 1`）、GITHUB、AGENT 各 1 条事件，包含已知发生时间与未知字段形状 |
| 其它 | 1 条 `persistence_checks` 持久化探针 |

固定 v23 fixture 与 v24 fixture 使用同一份数据生成逻辑；v24 只比 v23 多 `sources.refresh_interval_ms` 列及校准后的 TTL／周期值，因此升级前后可以按表逐行比较。

## 2. 故障与覆盖矩阵

下表“证据”列是 Rust 测试函数名（同名的不同文件由上下文区分）；均为实际运行通过的测试。

| 编号 | 场景／注入 | 预期 | 实际 | 证据 |
|---|---|---|---|---|
| F-01 | **来源缺失**：Scanner 记住的根目录被移除，Git 仓库仍可读 | Scanner 变为 UNAVAILABLE 并记录 FAILED sync；Git 仍能成功刷新并产生新 commit 证据；根目录恢复后 Scanner 自动恢复 | 通过；两个来源状态互不覆盖 | `scanner_failure_does_not_block_git_and_both_sources_recover_without_duplicate_events`；`missing_sessions_directory_is_reported_without_inventing_sessions`；`unavailable_and_soft_removed_paths_keep_history_and_cursor_without_advancing` |
| F-02 | **权限拒绝**：GitHub 403；GitHub 连接权限被拒 | 只让对应 Repo／scope 失败，不撤销连接、不阻塞其他 Repo | 通过 | `permission_denied_stops_only_that_repository_and_continues_next`；`permission_denied_403_only_fails_that_repo_and_does_not_revoke_connection` |
| F-03 | **损坏单条记录**：截断／格式错误的 Agent 行、损坏的 OpenCode 数据库、非 SQLite／损坏备份 | 坏行仅使该记录不可用并标为部分完成，不丢有效元数据；损坏备份被拒且不改当前库 | 通过 | `malformed_or_truncated_lines_are_partial_but_do_not_drop_valid_metadata`；`corrupted_or_truncated_opencode_database_bytes_are_rejected_without_creating_tables`；`corrupt_non_app_and_incompatible_backups_are_rejected_without_touching_current_data` |
| F-04 | **版本／格式不支持**：DSH 未验证版本、Claude Code 不支持的记录版本 | 诚实报告 UNAVAILABLE／PARTIAL／UNSUPPORTED，不猜测、不写入 | 通过 | `detects_the_verified_dsh_version_and_rejects_unverified_ones`；`missing_metadata_and_unsupported_record_versions_are_handled_honestly` |
| F-05 | **网络 5xx**：GitHub 请求失败并带 `Retry-After` | 有限重试后保留旧快照与旧确认时间，不撤销凭据 | 通过 | `bounded_retries_for_transient_errors_but_no_limit_hammering`；`rate_limit_network_and_server_errors_do_not_revoke_credentials_or_connection` |
| F-06 | **429 限流** | 停止当前批次、记录失败覆盖与 retry hint，不误判授权失效 | 通过 | `rate_limit_stops_batch_and_reports_retry_hint`；`rate_limit_stops_remaining_requests_and_marks_all_remaining_scopes` |
| F-07 | **401／403 授权失效** | 401 标记需重新授权并停止批次；403 只影响相应 Repo；授权状态、凭据与历史按既有规则保存／清理 | 通过 | `unauthorized_on_first_request_marks_all_pages_and_returns_revoked`；`unauthorized_stops_batch_keeps_auth_authoritative`；`unauthorized_after_an_earlier_refresh_keeps_permission_denied_for_the_batch` |
| F-08 | **刷新失败** | 刷新失败只写 Sync Result，不清空已确认数据；重试可恢复 | 通过 | `failed_sync_does_not_rewrite_health_or_freshness_within_ttl`；`rate_limit_network_and_server_errors_do_not_revoke_credentials_or_connection` |
| F-09 | **一个来源失败不阻塞其余来源／不崩 UI** | 每路刷新独立捕获失败；后续来源与 GitHub 同步仍执行，页面可继续显示真实状态 | 通过 | `isolates a failed source/sync so the remaining refresh work still runs`（前端 `autoRefresh.test.tsx`）；`scanner_failure_does_not_block_git_and_both_sources_recover_without_duplicate_events`（后端集成） |
| F-10 | **Git 批次中途写失败**：事件／游标／同步记录插入失败 | 整批原子回滚，游标仅在数据持久化成功后推进；重试不丢不重 | 通过 | `event_insert_failure_rolls_back_a_partial_batch_cursor_anchors_and_sync_then_retry_is_exact`；`cursor_insert_failure_rolls_back_events_anchors_and_sync_before_retry`；`sync_record_insert_failure_rolls_back_events_cursor_anchors_and_coverage` |
| F-11 | **GitHub 分页中途失败／覆盖写入失败／304 确认失败** | 已写的旧页、分页游标、快照与活动一并回滚；旧确认保留；修复后重试一次成功 | 通过 | `second_page_failure_rolls_back_earlier_snapshot_and_page_state`；`batch_transaction_rolls_back_everything_on_coverage_failure`；`issue_activity_insert_failure_rolls_back_snapshot_page_state_and_sync_then_retry_succeeds`；`health_update_failure_rolls_back_304_confirmations_and_page_cursor_updates` |
| F-12 | **应用关闭**：事务写入后、COMMIT 前连接被中止 | 不留下 Activity、游标推进或 SyncRecord；关闭重开后仍为旧状态；同一重试只提交一次 | 通过 | `interrupted_uncommitted_batch_is_rolled_back_and_the_same_retry_is_exact`（新） |
| F-13 | **从上一 Migration（v23）升级到当前 v24** | 所有 Project／Task／AgentSession／GitHub 快照／ActivityEvent／链接／来源健康与历史逐行保留；Migration 记录为连续 1…24 且 success；再次打开为 no-op | 通过；除 `sources` 校准列外所有表指纹相同；7 个 Source 身份与健康列相同；Scanner／GitHub 与 Git／Agent 的新周期和 TTL 正确 | `v23_database_upgrades_to_v24_with_every_source_entity_and_history_preserved`（新） |
| F-14 | **升级故障**：v24 已执行 `ALTER TABLE` 后更新失败（注入 ABORT 触发器） | 不能报 Ready；不留下不可启动／半升级库；临时修复故障后 `retry_startup` 成功，旧数据完整 | 通过；失败后 schema 仍为 v23（无新列）、`_sqlx_migrations` 仍为 1…23、`integrity_check = ok`；重试后 v24 且数据一致 | `failed_v24_upgrade_rolls_back_completely_and_retry_preserves_the_v23_database`（新） |
| F-15 | **恢复故障**：旧版合法备份在交换后升级失败 | 原当前库完整回滚并重新打开；备份文件不被移动或消耗；不残留 `.restore-*`／`.pre-restore-*` | 通过；返回 `restore-failed`，当前库恢复为原 v24 数据且可重启 | `failed_upgrade_during_restore_rolls_back_to_the_original_live_database`（新） |
| F-16 | **0032 WAL 安全备份在隔离实例恢复** | `VACUUM INTO` 快照包含 WAL 中已提交数据；在全新 app-data 实例恢复后所有持久表逐行一致；当前实例里备份后的变更被替换 | 通过；恢复后 Project、Task、AgentSession、GitHub Issue／PR 及分页、Activity、4 条链接、来源健康／覆盖均与快照 fingerprint 相同；重启后仍相同 | `wal_backup_restores_every_source_entity_in_an_isolated_instance`（新） |
| F-17 | **未变化成功扫描不生成事件** | 只推进确认时间／游标成功时间，不产生 Activity | 通过 | `unchanged_refresh_emits_nothing_and_only_advances_confirmation_and_cursor_success_time`；`repeated_unchanged_scanner_scan_advances_only_confirmation`；新 Git 集成中的第二次刷新 |
| F-18 | **未发现不被当作删除** | 缺失行保留并标 missing；缺失路径保留历史与游标 | 通过 | `missing_rows_are_retained_marked_and_can_return`；`unavailable_and_soft_removed_paths_keep_history_and_cursor_without_advancing` |
| F-19 | **历史导入不伪装实时** | 首次 Git 回填以 committer 时间作为 `occurred_at`、显式 `is_backfilled`、`time_source = git_committer`，不回填为当前时间 | 通过 | `first_refresh_backfills_only_in_window_commits_with_committer_time_and_explicit_markers`；`new_commits_use_reachability_not_a_wall_clock_window_and_are_non_backfilled_once` |
| F-20 | **逻辑删除／合并／归档不丢关联历史** | 删除隐藏链接与活动、恢复后同一行回来；合并保留 Task 与历史；归档别名保留归因 | 通过；备份恢复后仍保留已删除 Task 的链接，恢复 Task 后同一链接可见 | `deleted_task_hides_links_and_restore_keeps_the_same_link`；`visible_activity_hides_deleted_task_history_and_restore_brings_back_the_same_rows`；`merge_moves_all_relations_preserves_tasks_history_and_marks_alias`；`archived_project_keeps_its_link_and_merge_moves_auto_and_user_sessions_to_keeper` |

## 3. 新增系统级演练的细节

### 3.1 v23 → v24 升级与回滚

- 先只运行内嵌 migration 的 1…23 构建合法 v23 库，写入第 1.2 节全部实体与历史。
- 正常升级：`initialize_database` 后检查 `inspect_health` 为 Ready、版本 24、24 条 migration 全 success；除 `sources` 外所有表逐行 `quote()` 指纹相等；`sources` 的 id／类型／显示名／enabled／health／原因／checkedAt／config／createdAt／updatedAt 全部不变；`project_scanner`、`github` 为 TTL 1800000／周期 900000，`git` 与 4 个 Agent Source 为 TTL 900000／周期 300000。
- 失败升级：在 v23 库上创建 `BEFORE UPDATE ON sources` 的 ABORT 触发器，使 v24 的 `ALTER TABLE ... ADD COLUMN` 已执行、后续 `UPDATE sources` 失败。断言 `startup::initialize` 返回 `StartupFailure{code: migration-failed, stage: migrate}`、不交出数据库；直接只读检查仍为 v23 schema、24 不在 `_sqlx_migrations` 中、所有行指纹不变、integrity ok；删除触发器后同一 `AppState.retry_startup()` 升级成功，v23 数据完整。
- 恢复失败：构造合法 v23 备份并加入同一注入触发器，`validate_backup` 仍认可为旧版兼容备份；`restore_backup` 返回 `restore-failed` 后当前实例恢复原 v24 数据指纹、健康 Ready、无临时文件残留、备份文件仍在；重启当前实例仍为原数据。

### 3.2 全来源 WAL 安全备份恢复

- 在 v24 真实 SQLite 数据库中写入 fixture 后，启用 WAL 并确认保存了全部实体；调用 `AppState::create_backup` 生成备份，验证 `integrity_check = ok`、schema 24、SHA-256 长度 64。
- 备份后在当前实例创建新 Task、改 Project 名、删一条 TaskLink，使当前状态不同于备份。
- 在当前实例恢复：结果为 Ready／v24，全部应用表 fingerprint 与备份前完全相同（恢复抹掉备份后变更）。
- 在全新 app-data 实例（其中先写入一条 isolated-only Task）再恢复同一备份：fingerprint 同样等于备份前快照，isolated-only 消失；通过正常视图读取 Project、Task／删除 Task、TaskLink、AgentSession、GitHub Issue／PR 与 Source 均成功。
- 关闭并重新打开后再次核实 fingerprint，确认恢复结果持久。

### 3.3 中断事务与来源隔离

- 测试在一个持有写事务的任务写入新 ActivityEvent、更新 Git commit cursor `last_success_at`、插入 SyncRecord 后中止任务（等价于进程在 COMMIT 前退出）。重新取得连接后 fingerprint 与中止前完全相同；关闭重开后仍相同；随后在同一事务重做三项写入只得到一条事件、一条同步记录、游标一次推进且 generation 不变。
- 用真实临时 Git 仓库验证：Scanner 上次根目录被删后 `refresh_source(project_scanner)` 记录 UNAVAILABLE + FAILED，但 `refresh_source(git)` 仍成功并读到新 commit 形成历史回填；再次未变化刷新不新增事件且确认时间为 Fresh；重新创建 Scanner 根目录后两个来源都恢复成功，Git 事件数不重复。

## 4. 缺陷、修复与复测

- **产品代码缺陷：本轮未发现。** 没有修改 `src/` 或已发布 migration；升级回滚、恢复回滚及多来源隔离按既有设计成立。
- **harness 自检发现并修正（非产品缺陷）**：
  - v23 fixture 首次在 GitHub Source 行之前插入了引用它的 SyncRecord，触发真实外键约束（`FOREIGN KEY constraint failed`）；把 GitHub Source 行提前插入后通过。这说明 fixture 使用真实 FK 校验而非绕过约束。
  - 仅含 PARTIAL 的 GitHub Source 的鲜度预期最初写成 STALE；按产品规则从未有完整成功确认的 Source 应为 UNVERIFIED，修正断言后通过。
- **复测**：`cargo test --test cross_source_drills -- --test-threads=1` = **6 passed; 0 failed**。

## 5. 复现命令与门禁

```powershell
$env:CARGO_TARGET_DIR='F:\AI_space\devdesk-targets\0033'
cargo test --test cross_source_drills -- --test-threads=1

# 矩阵中引用的分来源回归（一次运行 19 个受影响的旧测试二进制）
cargo test --test sources --test git_commit_history --test git_change_activity `
  --test backup_restore --test diagnostics --test tasks --test task_links `
  --test task_links_github --test project_merge_split --test agent_projects `
  --test projects --test github_auth --test github_sync --test github_repos `
  --test github_issues --test github_pull_requests --test claude_code_adapter `
  --test opencode_adapter --test dsh_adapter -- --test-threads=2

cargo fmt --all -- --check
cargo clippy --all-targets -- -D warnings

pnpm --dir apps/desktop exec vitest run src/autoRefresh.test.tsx --maxWorkers=2 --testTimeout=20000
pnpm --dir apps/desktop build
```

实际结果记录（2026-12-25）：

| 命令 | 结果 |
|---|---|
| 新增 `cross_source_drills` | 6 passed; 0 failed（6.12s） |
| 聚焦旧回归（19 个测试二进制） | **234 passed; 0 failed**（19 个二进制全部 ok） |
| 前端 autoRefresh 聚焦（合并 main 前） | 17 passed; 0 failed（`src/autoRefresh.test.tsx`） |
| `cargo fmt --all -- --check` / `cargo clippy --all-targets -- -D warnings` | 均退出 0（fmt check 无输出；clippy 含全部 test target，耗时 1m45s） |
| 合并 main（含 0068）后最终树全量 Rust | **397 passed; 0 failed**（30 个 `test result` 组，包含 6 个新演练） |
| 合并后最终树前端全量 test | **551 passed; 1 skipped**（42 个文件通过、1 个文件跳过；`performance.test.tsx` 按设计在未设置性能探针环境变量时跳过） |
| 合并后最终树 build | 退出 0；仅既有 Vite “chunk > 500 kB” 提示（`tsc --noEmit` 通过，2315 modules transformed） |

> 门禁原始日志保存在 worktree 外的 `F:/AI_space/devdesk-artifacts/0033/`；日志只做计数与失败名摘要，不提交个人路径或完整输出。

## 6. 给 0035 人工验收的输入

- 可直接引用本文第 2 节矩阵作为“故障与恢复”覆盖证据；重点抽查 F-01、F-09、F-13、F-14、F-15、F-16、F-20。
- 可在任意干净工作树的 `apps/desktop/src-tauri` 下运行上面的新增测试命令复现 6 个系统级演练；不依赖真实 GitHub 账号或真实 Agent 会话。
- 仍需 0035 在真实窗口人工确认的边界：实际窗口对来源失败提示的可读性、手动备份／恢复确认弹窗的可见反馈，以及真实用户数据目录上的备份体验。本轮没有替代这些人工验收项。
- 本轮未发现需要产品新决定的问题；未扩大 V1 范围，也未修改 0032 已声明的恢复崩溃窗口限制（强杀在文件交换窗口内不保证自动回滚）。

## 7. 已知限制

- 这些演练证明 SQLite 事务、迁移与备份恢复语义在合成 fixture 下成立；不等同于对所有可能的操作系统磁盘故障或断电做形式化证明。
- “应用关闭”用中止持有未提交写事务的连接来模拟，未在真实 GUI 同步途中强杀进程；0035 若需要实测，可按本文的 F-12 场景做一次人工演练。
- 全部证据为合成数据，不应被解读为真实 GitHub／Agent 授权的可用性证明；真实授权路径由 0023–0031、0034 的记录覆盖。

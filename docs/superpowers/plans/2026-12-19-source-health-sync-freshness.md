# Source 健康、同步结果、覆盖与鲜度实施计划（0011）

> **面向执行者：** 按 TDD 逐项写失败测试、最小实现、跑测试、提交。任务在 `feature/M1/0011-source-health-sync-freshness` worktree 中完成；不看板外文件、不直接改 main。

**Goal:** 为 Project Scanner 和 Git 两个独立采集身份建立唯一 Source 运行实例，提供可注入时钟的鲜度判定、同步历史与覆盖、健康检查、启用／停用、手动刷新和 Settings 诊断界面，并交付可复用的模型。

**Architecture:** 新增 `sources`、`source_sync_records`、`source_sync_coverage` 三张表；Source 持有配置、健康与内部 TTL，SyncRecord 与 Coverage 同事务写入。`sources.rs` 是应用服务和领域 DTO，`source_repository.rs` 是 SQLx 持久化。现有 `projects::scan_directory`、`refresh_project` 作为采集入口记录批次；`refresh_source` 负责先健康检查、再按来源执行采集。UI 在 Settings 增加独立 `SourcesPanel`，不改主导航、不提供 TTL／频率编辑。

**Tech Stack:** Rust 2021、SQLx SQLite、Tauri 2 commands、React 19 + TypeScript + Vitest + Testing Library。

## Global Constraints

- 只读外部语义；不新增外部写操作。
- 健康枚举仅 `AVAILABLE`／`UNAVAILABLE`／`PERMISSION_DENIED`／`UNSUPPORTED`／`ERROR`／`UNKNOWN`；`DETECTED`、停用均不入健康列。
- 鲜度仅 `UNVERIFIED`／`FRESH`／`STALE`；`age <= ttl` 为 `FRESH`，`age > ttl` 为 `STALE`。
- 满成功、部分完成、失败、取消统一进 `SyncResult`，失败不自动改健康或立即改鲜度。
- V1 只有启用／停用与手动刷新；不出现可编辑 TTL／频率；TTL 是内部固定值，与轮询建议无关。
- 全部新增 UI 使用现有 `ui.tsx` 组件、`styles.css` tokens，无远程字体／脚本。
- 不提交凭据、不写入外部状态。

## 文件结构

- 新增 `apps/desktop/src-tauri/migrations/0005_sources.sql`：三张表、唯一身份索引、Project Scanner／Git 种子行。
- 新增 `apps/desktop/src-tauri/src/sources.rs`：领域枚举／DTO、`evaluate_freshness`、`list_sources`、`get_source`、`set_source_enabled`、`refresh_source`、健康检查、记录 scan／git 批次。
- 新增 `apps/desktop/src-tauri/src/source_repository.rs`：SourceRow、读写事务、历史／覆盖查询、活跃 Git scope 查询。
- 修改 `projects.rs`：`validate_confirmed_path` 返回 `PathValidationOutcome`；`scan_directory`／`refresh_project` 记录 Git 批次和 Scanner 批次。
- 修改 `commands.rs`、`lib.rs`：`list_sources`、`set_source_enabled`、`refresh_source` 三个 command。
- 修改 `api.ts`：`Source` 等类型与三个 IPC 方法。
- 新增 `apps/desktop/src/pages/SourcesPanel.tsx`：来源卡片、开关、健康、鲜度、最近同步、覆盖缺口、历史与手动刷新。
- 修改 `DiagnosticsPage.tsx`、`styles.css`：在 Settings 嵌入 SourcesPanel 并加样式。
- 更新所有前端测试 `makeApi` fixtures、既有 migration 版本断言；新增 `SourcesPanel.test.tsx` 与 Rust `tests/sources.rs`。
- 新增 `docs/design/sources-0011.md`，更新 `README.md` 导航与 `DATA_MODEL.md` 实现说明。

## Task 1：Schema、领域枚举与鲜度边界

- [ ] 写 `tests/sources.rs` 的 `freshness_boundaries_follow_injected_clock`：`None → UNVERIFIED`；`age=0`、`age=ttl` → `FRESH`；`age=ttl+1` → `STALE`。
- [ ] 运行 `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --test sources freshness_boundaries_follow_injected_clock`，确认因 `sources` 模块缺失失败。
- [ ] 新增 `0005_sources.sql`：`sources`（`id` PK、`source_type`、`provider_key`、`display_name`、`enabled`、`health` 六值 CHECK、`health_reason_code/message`、`health_checked_at`、`config_json`、`refresh_ttl_ms > 0`、`created_at`、`updated_at`；`UNIQUE INDEX (source_type, COALESCE(provider_key, ''))`）；`source_sync_records`（`id`、`source_id` FK、`started_at`、`finished_at`、`result` CHECK 四值、error code/message）；`source_sync_coverage`（`id`、`sync_id` FK CASCADE、`position`、`scope_key`、`scope_label`、`refreshed`、`confirmed_at`、reason code/message；仅 refreshed=1 时 confirmed_at 非空）。
- [ ] 种子行：`project_scanner`（`PROJECT_SCANNER`，TTL 900000ms）与 `git`（`GIT`，TTL 300000ms），`enabled=1`、`health=UNKNOWN`。
- [ ] 在 `sources.rs` 实现枚举与 `pub fn evaluate_freshness(now: i64, last_success_at: Option<i64>, ttl_ms: i64) -> DataFreshness`；在 `lib.rs` 注册模块。运行测试转绿。

## Task 2：Source Repository 与查询视图

- [ ] 新增测试 `seeded_sources_are_unique_and_hold_separate_state`：新库 `list_sources(db, t0)` 返回两个来源，健康 `UNKNOWN`、鲜度 `UNVERIFIED`、无同步历史；直接插入重复身份被唯一索引拒绝。
- [ ] 实现 `SourceRepository`：`list_rows`、`get_row`、`set_enabled`、`record_health`、`insert_sync`、`record_scanner_success`（同事务写 sync+coverage+config+health）、`list_history`、`scope_confirmations`、`last_success_at`、`active_git_scopes`。
- [ ] 实现 `SourceView` DTO（serde `camelCase`）：`id, sourceType, providerKey, displayName, enabled, health{status,reason,checkedAt}, ttlMs, freshness, lastSuccessAt, latestSync, history, scopes`；`SyncRecordView{id, sourceId, startedAt, finishedAt, result, error, coverage}`；`SyncCoverageView{scopeKey, scopeLabel, refreshed, confirmedAt, reason}`；`SourceScopeView{scopeKey, scopeLabel, lastConfirmedAt, freshness, refreshedInLatest, reason}`。
- [ ] `list_sources`／`get_source` 按来源构造视图：Git 当前 scope 来自活跃 Git ProjectPath（label=`Project 名 · root_path`，key=`project_path:<id>`）；Project Scanner 当前 scope 来自 `config_json.lastScanRoot`；每 scope 鲜度用 `evaluate_freshness(now,last_confirmed,ttl)`；整体鲜度取当前 scope 的最差（任一 UNVERIFIED→UNVERIFIED；否则任一 STALE→STALE；否则 FRESH），没有 scope 时用 `last_success_at` 兜底。
- [ ] 历史默认最近 10 条，含 coverage；取消结果可被存储并读回。

## Task 3：启用、停用、健康检查与手动刷新

- [ ] 测试 `disabled_source_keeps_health_and_history_and_rejects_refresh`：先刷新 Git 得到历史与健康；`set_source_enabled(db,"git",false,t1)` 后健康仍为上次值、历史保留、无 `DISABLED` 健康值、`refresh_source` 返回 `source-disabled` 且不新增同步；再启用可刷新。
- [ ] 实现 `set_source_enabled`：只更新 `enabled` 与 `updated_at`；返回新视图。
- [ ] 实现来源健康检查：Git 运行只读 `git --version`（超时、spawn 错误分类；NotFound→UNAVAILABLE，PermissionDenied→PERMISSION_DENIED，其余 ERROR）；Project Scanner 读取 `lastScanRoot` 并做文件系统可访问性检查（未配置→UNKNOWN+原因，缺失→UNAVAILABLE，拒绝→PERMISSION_DENIED）。
- [ ] 实现 `refresh_source`：缺来源→`source-not-found`；停用→`source-disabled`；先健康检查并持久化；健康不是 AVAILABLE 时写入 FAILED 同步与缺口（不改鲜度）；Git 健康时遍历所有活跃 Git path 调 `validate_confirmed_path` 并写一个 Git 批次；Scanner 健康时用 `lastScanRoot` 调 `scan_directory`。返回最新 `SourceView`。
- [ ] 测试 `scanner_refresh_reuses_last_root_and_marks_unavailable`：成功 scan 后 refresh 走上次根；删除根后 refresh 健康变 UNAVAILABLE 并附原因，TTL 内鲜度保持 FRESH；无配置的新库健康 UNKNOWN 而不是 AVAILABLE。

## Task 4：把扫描／刷新批次记录为 SyncRecord

- [ ] 测试 `scanner_scan_records_success_partial_and_failure`：成功扫描写 SUCCEEDED + root coverage；存在损坏 `.git` 标记时写 PARTIAL 且未覆盖项含原因；对不存在目录扫描写 FAILED + 错误，健康不被这次失败改写。
- [ ] 测试 `git_refresh_records_full_success_and_partial_coverage`：两个 Git path 中一个删除后刷新，结果为 PARTIAL，成功 scope confirmed_at=now，失败 scope 保留旧确认并显示原因；到了旧确认的 `ttl+1` 后该 scope 为 STALE 且整体鲜度不为 FRESH。
- [ ] 修改 `validate_confirmed_path` 返回 `PathValidationOutcome{success, issue}`；保留现有刷新成功／失败对 ProjectPath 与快照的语义。
- [ ] `scan_directory` 包装内部执行：成功记录 Scanner 批次（refreshed root，warnings/truncated 为未覆盖 gap；warnings 或 truncated ⇒ PARTIAL），同批次更新 config 的 lastScanRoot 与 health AVAILABLE；有 Git path 被重新验证时另记 Git 批次；失败记录 FAILED 且不改健康。`refresh_project` 同样记录本次验证的 Git 批次。全部 sync+coverage 用同一事务。
- [ ] 测试 `successful_unchanged_refresh_advances_confirmation_without_activity`：无内容变化连续刷新只新增成功历史、推进 confirmed_at（覆盖重置），ProjectPath 快照不变；没有 ActivityEvent 写入。

## Task 5：IPC、前端类型与 Settings 界面

- [ ] 先在 `api.ts` 增加类型与 `DesktopApi` 方法：`listSources(): Promise<Source[]>`、`setSourceEnabled(sourceId, enabled): Promise<Source>`、`refreshSource(sourceId): Promise<Source>`；`commands.rs` 增加三个 `#[tauri::command]` 并注册 `lib.rs`。
- [ ] 写 `SourcesPanel.test.tsx`（mock `DesktopApi`）：加载后显示两个来源；初始 UNKNOWN／UNVERIFIED 不显示正常或最新；完整展示 HEALTH、FRESHNESS、SYNC RESULT、覆盖范围、未覆盖原因、last success 与历史；PARTIAL fixture 同时显示已刷新与未覆盖范围；`setSourceEnabled` 调用与更新；`refreshSource` 调用、禁用态、错误保留旧数据；listSources 失败显示独立错误且数据库健康仍显示；无 TTL／频率输入。
- [ ] 实现 `SourcesPanel.tsx`：独立 `loading/error/empty` 状态；卡片头（名称、启用 checkbox、内部 TTL 只读）、健康徽章+原因+检查时间、鲜度徽章+最后成功时间、最近同步结果+错误、当前 scope 鲜度列表、最近同步覆盖已刷新／未覆盖原因、同步历史（最近 N 条）、手动刷新按钮与 busy 状态、`role=alert` 行内错误。
- [ ] 在 `DiagnosticsPage` 的数据库诊断区域后渲染 `<SourcesPanel api={api} />`；样式加到 `styles.css`，沿用 tokens，响应式单列；不建立第二套导航或设计变量。
- [ ] 更新 `App.test.tsx`、`App.navigation.test.tsx`、`Projects.test.tsx`、`StartupRecovery.test.tsx` 的 `makeApi` 必须字段；更新 migration 版本断言为 5。

## Task 6：文档、完整验证与提交

- [ ] 新增 `docs/design/sources-0011.md`：Source 身份、三张表、健康/同步/鲜度三轴、TTL 值（Scanner 15 分钟，Git 5 分钟，内部固定只供 0034 校准，不是 SLA）、scope 键、部分覆盖、启用/停用、UI 文案与已知边界（当前只有手动刷新，无自动调度、无 credential）。
- [ ] 更新 `README.md` 文档导航，更新 `DATA_MODEL.md` 的 Source/SyncRecord 段为已实现说明并链接设计文档。
- [ ] 运行：`cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml -- --check`、`cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml`、`pnpm --dir apps/desktop test`、`pnpm --dir apps/desktop build`、`pnpm test:board`。
- [ ] 手工检查 Rust warning 为空、无原始路径／凭据泄露；检查 `git status --porcelain`、worktree clean；提交实现到 feature 分支；不直接推送 main。
- [ ] 回 main 用 `git merge --no-ff` 合入并仅通过看板逐项按真实测试证据勾选 0011 验收并完成；**不执行 `git push origin main`**。

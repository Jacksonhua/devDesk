# Project 非破坏性合并与拆分实施计划（0014）

**Goal:** 用户可以显式选择保留者合并误分的 Project：被合并 Project 成为可解析的归档别名；其 active ProjectPath／ProjectRepo 与全部 Task 迁入保留者（重复关联去重不产生重复），历史 ActivityEvent 原始 `project_id` 绝不改写且可从保留者经别名访问。拆分只移动用户勾选的路径／仓库关联／Task，未选项保持原归属；支持拆回当前合并树中的归档别名（该别名恢复为活跃 Project）。全部写操作单事务校验并提交，失败回滚；别名链可解析，归档／别名状态一致。

**Architecture:** 复用 `projects.merged_into_project_id` 与 `status`（0002 已有列，不新增 migration）。新增 `project_grouping.rs` 应用服务（合并／拆分／别名解析）与 `ProjectRepository` 的少量事务内 helper（或 grouping 直接用 `&mut SqliteConnection` SQL）；`Project` 读模型增加 `mergedIntoProjectId: Option<String>`（原始直接指针；不自动展开链）。新增 Tauri 命令 `merge_projects`、`split_project`，返回 `ProjectMergeOutcome`/`ProjectSplitOutcome`。前端 Project 页面新增合并／拆分入口、确认弹窗（列出将迁移的关联）、归档别名展示、保留者下跨别名活动历史区；`set_project_archived` 拒绝直接“恢复”一个已合并别名。

**Tech Stack:** Rust 2021、SQLx SQLite、Tauri 2、React 19 + TypeScript + Vitest。无新依赖、无新 migration。

## Global Constraints

- **不新增 migration、不改 0001–0013**：`projects.merged_into_project_id` 与 `status` 已存在。若实现中真遇到无法绕开的 schema 需求，先停下报告并与 controller 协调版本（不能占用 0014 或并行分支版本）。
- 不物理删除任何 Project、ProjectPath、ProjectPath Git snapshot、Git commit cursor/anchor、ProjectRepo、Task、ActivityEvent、TaskLink（当前无 TaskLink／AgentSession 表）。没有硬删除入口。归档只是状态；别名只是 `status='ARCHIVED'` + `merged_into_project_id` 指针。
- **别名与归档一致性：**
  - 合并后 source：`status='ARCHIVED'`、`merged_into_project_id=keeper.id`、`updated_at=now`；keeper：`status='ACTIVE'`、`merged_into_project_id=NULL`、`updated_at=now`。source 的名字／description 不改。source 的 active paths／repos／tasks 清空（见迁移／去重）。
  - 只允许 **ACTIVE 且未合并** 的 Project 作为合并 source 与 keeper；self／missing／archived／已是 alias → 明确 ProjectError。合并期间不修改既有别名指针，所以可形成链 X→source→keeper；解析必须沿链到最终根并检测循环／悬空。
  - `set_project_archived`（`projects::set_project_archived`）对 `merged_into_project_id IS NOT NULL` 的 alias 调用 `archived=false` 必须返回 `ProjectError code="project-merged-alias"`，message `这个 Project 是已合并的归档别名，不能直接恢复为活跃 Project。请从保留的 Project 中拆分需要移回的关联。`，不改变任何行。`archived=true` 的 alias 保持 no-op 语义；active root 的普通归档／恢复行为保持（归档 keeper 后 alias 链仍指向它可解析；恢复 keeper 正常）。UI 对 alias 不显示“恢复为活跃 Project”按钮，只显示别名说明／去保留者链接。
  - 拆分 target 若是一个 archived alias 且其解析根等于 source：拆分把它“拆回”——`status='ACTIVE'`、`merged_into_project_id=NULL`、`updated_at=now`（其下若有更低层别名，此后解析到它）。其它 archived／alias（根不是 source）不可作 target。source 必须是 ACTIVE 且未合并的 root；不可 self。
- **合并迁移规则（全部在一个 `BEGIN IMMEDIATE` 事务）：**
  - ProjectPath：只处理 source 的 `removed_at IS NULL` 行。若 keeper 已存在相同 `canonical_path_hash` 的任何行（active 或 removed；因 `UNIQUE(project_id, canonical_path_hash)` 是全表唯一）：把 source 该 active 行软移除（`removed_at=now, is_primary=0`），不移动到 keeper（历史 snapshot/cursor/anchor 仍在该 path id 上保留）。否则把该行 `project_id` 改为 keeper，并先 `is_primary=0`。全部移动／去重后：若 keeper 有任何 active path 但没有 active primary，选 keeper 最早 active path（`created_at ASC, id ASC`）置 `is_primary=1`；keeper 原有 active primary 保留。source 合并后 active paths 数为 0（已移动或软移除），其 removed 历史行保留。
  - ProjectRepo：只处理 source `removed_at IS NULL` 行。若 keeper 有相同 `(locator_kind, normalized_repo_url)` 的 active 行：soft-remove source 行（`removed_at=now, updated_at=now`），保留其 id／历史字段。若 keeper 该重复 active 行 `provider != 'github'` 而 source 行 `provider='github'` 且 `external_repo_id` 非空，则把 keeper 行 `provider='github', external_repo_id=source.external_repo_id, updated_at=now`（保留已确认 GitHub 链接，不新建行）；若 keeper 已有其它 github 链接则保留 keeper 的。否则把 source 行 `project_id=keeper, updated_at=now`（保留 provider／external_repo_id 等）。keeper 内不产生重复 active repo。
  - Task：`UPDATE tasks SET project_id=keeper WHERE project_id=source`（**全部** Task，包括逻辑删除的；只改 project_id，绝不改 status／priority／due_date／completed_at／deleted_at／updated_at／description／title，不重开 completion）。计数 `moved_tasks`（rowcount）。不写/不改 TASK_* ActivityEvent。
  - 不修改任何 `activity_events.project_id`（TASK/GIT/GITHUB 都保持操作时历史归因）。不修改 `project_path_git_snapshots`、`project_path_git_commit_cursors`、`project_path_git_commit_baseline_anchors`、`github_*`、`sources`、`source_sync_*`：path row 移动后其附属行仍按 path id 指向同一行；source alias 可解析到 keeper。
  - 关于 AgentSession：当前仓库尚无 AgentSession/TaskLink 表与模型（0017–0020 未做），不存在可迁移／可删除的 session 行。不得创建占位表；在文档中记录：等 AgentSession／TaskLink 落地时必须把“当前直接 Project 归属”迁入保留者并保持历史归因／别名解析，本次测试验证所有当前表计数不丢失，并为未来预留 `resolve_project_root` 服务 helper。
- **拆分迁移规则（全部在一个 `BEGIN IMMEDIATE` 事务）：**
  - 输入 `source_project_id`、`target_project_id`、`path_ids: Vec<String>`、`repo_ids: Vec<String>`、`task_ids: Vec<String>`。去重 id 后若非空选择总和为 0 → `project-split-empty`（无写）。source≠target；source 必须 ACTIVE 且未合并（`project-split-source-not-active`）。target 必须是：(a) ACTIVE 且未合并的另一个 Project；或 (b) 解析根等于 source 的 archived alias（拆分后把该 alias 置 ACTIVE、merged_into=NULL）；其它（手动归档非 alias、别的树的 alias、缺失）→ `project-split-target-not-allowed`；缺失 Project → `project-not-found`；self → `project-split-self`。
  - 逐项校验归属（在写之前）：每个 selected path id 必须是 source 的 active path（`removed_at IS NULL`），否则 `project-split-path-not-found`；每个 selected repo id 必须是 source 的 active repo，否则 `project-split-repo-not-found`；每个 selected task id 必须 `project_id=source`（含已逻辑删除的 Task 也可拆，合法），否则 `project-split-task-not-found`。任何 id 不属于／已移除都使整个事务失败且 0 写入。
  - 冲突：对每个选中 path，若 target 有任何 path 行同 `canonical_path_hash` → `project-split-path-conflict`（整批回滚）；对每个选中 repo，若 target 有 active repo 同 `(locator_kind, normalized_repo_url)` → `project-split-repo-conflict`（整批回滚）。不自动跳过用户明确勾选的项。
  - 写入：selected paths `project_id=target, is_primary=0`；然后 source 与 target 各自：若存在 active paths 但没有 active primary，选最早 active path 置 `is_primary=1`（target 原来有 primary 则保留，不会出现两个 primary；source 失去 primary 时由剩余最早路径接任；若没有剩余 active path 则无 primary）。selected repos `project_id=target, updated_at=now`（locator/provider/external link 原样保留）。selected tasks 仅 `project_id=target`（所有其他字段含 updated_at/status/deleted_at/completed_at/priority/due_date 保持不变；不写 ActivityEvent）。更新 source.updated_at=now / target.updated_at=now；若 target 为 alias 则同时置 ACTIVE + merged_into=NULL。返回移动计数。未选中项一律保持原 `project_id`。
  - 任何 DB 错误（含触发器注入）回滚整个事务：路径、仓库、任务、primary、alias 状态与 updated_at 都恢复原样。
- 不修改 Task TASK_* ActivityEvent 归因；不修改 Git/GitHub 事件的 `project_id`。不生成新事件（合并／拆分是内部元数据操作，本任务不定义新的 Activity type）。
- 不修改并行 0012 的 Overview 文件；等 controller 合并 0012 后统一适配别名解析（见 Task 3）。不推送 main；实现提交到 `feature/M1/0014-project-merge-split`，不提交 `.sdd` 报告／临时文件。

## 后端接口契约（Rust ↔ TS 必须一致）

新增 `apps/desktop/src-tauri/src/project_grouping.rs`：

```rust
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectMergeOutcome {
    pub source: crate::domain::Project,   // refreshed source (ARCHIVED alias)
    pub keeper: crate::domain::Project,   // refreshed keeper
    pub moved_paths: usize,
    pub deduplicated_paths: usize,
    pub moved_repos: usize,
    pub deduplicated_repos: usize,
    pub moved_tasks: usize,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSplitOutcome {
    pub source: crate::domain::Project,
    pub target: crate::domain::Project,
    pub moved_paths: usize,
    pub moved_repos: usize,
    pub moved_tasks: usize,
}

pub async fn merge_projects(database: &Database, source_project_id: &str, keeper_project_id: &str, now: i64) -> Result<ProjectMergeOutcome, ProjectError>;
pub async fn split_project(database: &Database, source_project_id: &str, target_project_id: &str, path_ids: &[String], repo_ids: &[String], task_ids: &[String], now: i64) -> Result<ProjectSplitOutcome, ProjectError>;
/// Follow merged_into_project_id until a root (merged_into NULL). Unknown id → Err project-not-found; dangling/cycle → synthetic error, never panic.
pub async fn resolve_project_root_id(database: &Database, project_id: &str) -> Result<String, ProjectError>;
```

`resolve_project_root_id`：iterate/loop with visited set; target missing → `ProjectError code="project-alias-invalid"` message `Project 别名链损坏或指向不存在的 Project。`; cycle → `project-alias-cycle` `Project 别名链存在循环。`；root 可 archived（手动归档）也可以是 active；root id 返回。merge/split 内部也要用同样 cycle guard（虽然规则应阻止循环）。

Tauri commands（`commands.rs`，`lib.rs` 注册）：
```rust
#[tauri::command] pub async fn merge_projects(source_project_id: String, keeper_project_id: String, state: State<'_, AppState>) -> Result<ProjectMergeOutcome, ProjectError>;
#[tauri::command] pub async fn split_project(source_project_id: String, target_project_id: String, path_ids: Vec<String>, repo_ids: Vec<String>, task_ids: Vec<String>, state: State<'_, AppState>) -> Result<ProjectSplitOutcome, ProjectError>;
```
均用 `application::unix_time_ms()` 与既有 `state.database().map_err(...)` 模式。`ProjectError` 用新错误码：`project-merge-self`、`project-merge-not-active`、`project-split-empty`、`project-split-self`、`project-split-source-not-active`、`project-split-target-not-allowed`、`project-split-path-not-found`、`project-split-repo-not-found`、`project-split-task-not-found`、`project-split-path-conflict`、`project-split-repo-conflict`、`project-merged-alias`、`project-alias-invalid`、`project-alias-cycle`。消息为清晰固定中文（不得含 token 等）；可用 `ProjectError::new(code,msg)`。现有 `not_found()` code 保持 `project-not-found`。

`domain.rs::Project` 新增字段（放在 `status` 后）：
```rust
pub merged_into_project_id: Option<String>,
```
`ProjectRepository::list_projects` SELECT 加入 `merged_into_project_id` 并 map；`Project` 序列化自动 camelCase ⇒ `mergedIntoProjectId: string | null`。`ProjectsPage` 现有 `status` 仍 active/archived；alias 靠此字段识别。其它 Rust 读模型不变。`projects::enrich_project` 已复制结构字段会自动保留（检查）。

`set_project_archived`（最终实现见 34d1225）：不做“事务外先读 guard 再单独写 status”；`ProjectRepository::set_project_archived_state` 在单个 `BEGIN IMMEDIATE` 中读取 `status`/`merged_into_project_id` 并更新状态，alias 的 `archived=false` 原子返回 `project-merged-alias`（rollback、无写入），alias 的 `archived=true` 为 no-op，普通归档／恢复保持既有行为。

## Task 1（后端）— 文件与测试

**Files：** Create `src/project_grouping.rs`、`tests/project_merge_split.rs`；Modify `src/domain.rs`、`src/project_repository.rs`（read `merged_into_project_id`；可加 grouping 用的事务 helper）、`src/projects.rs`（alias 恢复 guard）、`src/commands.rs`、`src/lib.rs`；更新既有 Rust 测试因 `Project` 新字段/JSON 形状可能需调整的断言（若直接比较 `Project` 字面或 serde 键列表；不要删除有意义断言）。不改前端/docs/tracker；不新增 migration／依赖。

**测试（`tests/project_merge_split.rs`，紧凑独立 fixture 直接 SQL seed projects/project_paths/project_path_git_snapshots/project_repos/tasks/activity_events（可加 git cursor/anchor 行），通过 service 调用验证，无需真实 Git 扫描）：**
1. `merge_moves_all_relations_preserves_tasks_history_and_marks_alias`：source 有 2 active paths（含 primary）、2 active repos（含 github link/ordinary）、3 tasks（OPEN/DONE/soft-deleted，含 priority/due_date/completed_at/deleted_at）＋1 removed path 历史、snapshots/cursors/anchors；keeper 有自己的 path/repo/task；未参与 project 有数据。merge → source archived+merged_into=keeper+updated_at=now；keeper active；paths moved（非冲突），source active path count 0；primary 规则（keeper 无 active path 时最早 moved 成为 primary；keeper 已有 primary 保持）；repos moved；tasks 全迁但 status/priority/due_date/completed_at/deleted_at/updated_at 不变；removed 历史行保留；snapshots/cursors/anchors 按 path id 仍在；其他 project 不动；返回计数正确；读取 `Project` 的 `merged_into_project_id`。
2. `merge_deduplicates_paths_repos_and_preserves_github_link`：source 与 keeper 各有相同 canonical_path_hash（active-active；另测 keeper 为 removed 行同 hash 时 source active 被软移除未移动）；各有相同 active locator repo，source github-linked 而 keeper local → source dup 软移除、keeper 获 provider='github'/external_repo_id；source 另一个非重复 repo 移动。断言 keeper active paths/repos 无重复、唯一 active primary、rows 未物理删除、GitHub link 保留。
3. `merge_alias_chain_resolves_and_guards_archived_state`：A merge→B；B merge→C（B active root 时）；`resolve_project_root_id(A)=C`、B→C、C→C；A.status archived merged_into B、B archived merged_into C（链一致）；C active。self merge、source/keeper archived 或 alias、missing id、keeper 为 alias 均返回对应错误且无写入；`set_project_archived(A,false)` 返回 `project-merged-alias` 且 A 仍 archived/alias；A archived=true no-op；正常 non-alias 归档/恢复仍通过（可复用现有 projects tests）。
4. `merge_rolls_back_all_writes_on_failure`：seed source/keeper；建触发器让最后更新 projects（或 tasks）失败；assert 路径/仓库/task/primary/alias/updated_at 全部原样；删除 trigger 重试成功。非空证（失败点应在部分 path/repo/task 写入之后）。
5. `split_moves_only_selected_items_and_preserves_other_fields`：source 有 2 paths（含 primary）、2 repos、3 tasks（含 DONE/soft-deleted）、另一 keeper 目标已有 primary path/其他条目；只选 1 path、1 repo、2 tasks（最多含 deleted/DONE）→ selected 移入 target，未选项全留在 source；source 的 primary 被移后最早剩余 active 升 primary；target 保留原 primary 且无重复；被移 tasks 所有字段（除 project_id）不变；`updated_at` 对 path 无，tasks 不变；ActivityEvent 的 project_id 不变、行数不变；计数正确；目标为 active 另一 Project 情形；未选择项全部原归属；`ProjectSplitOutcome` Project 读模型正确。
6. `split_to_alias_reactivates_it_and_respects_aliases`：merge A→B；split B 选部分 path/repo/task → target A：A.status ACTIVE merged_into NULL；B 仍 ACTIVE；selected 移入 A，unselected 留在 B；primary 在两边都恰好至多 1；另一个 alias 或别的树的 alias／手动归档/已删? target 拒绝 `project-split-target-not-allowed`；source 是 alias 或 archived 拒绝 `project-split-source-not-active`；self `project-split-self`；空选择 `project-split-empty`；未知项目 `project-not-found`。若存在 X→A 链可在 test 中验证解析变化（可选）。
7. `split_validation_conflicts_and_atomic_rollback`：不属于 source／removed path、repo、task 的 id → 对应 not-found，整批 0 写；选中 path 与 target 同 hash（target removed row 也算）→ `project-split-path-conflict`；repo 同 locator active → `project-split-repo-conflict`；均不改任何行；另用 trigger 让后半写入失败（如 tasks update）断言已移动的 path/repo/primary/source updated_at 全部回滚；移除 trigger 后重试成功。
8. `resolve_and_read_model_contract`：`resolve_project_root_id` 缺 id `project-not-found`；悬空 alias（SQL 直接指向不存在 impossible FK; use PRAGMA? instead create cycle via direct SQL update after disabling? FK maybe allow cycle A→B,B→A via SQL updates then resolver returns `project-alias-cycle`）—测试 cycle guard；`Project` JSON 序列化含 `mergedIntoProjectId`（null/alias id）且既有 camelCase 字段保持；原 `listProjects` 仍返回 archived/active 全部字段；调用 `projects::set_project_archived` 普通路径保持。
9. 现有测试回归：`cargo test` 既有 projects / project_path_lifecycle / project_repo_associations / tasks / activity / github_matching 等不得回归（`Project` 新字段可能需补测试结构体/JSON 断言；controller 最后跑全量，实现者只跑受影响聚焦测试 + 新测试 + `--lib`）。

**验证（实现者聚焦，不跑全量）：** `CARGO_TARGET_DIR` 使用本任务独立目录 `C:/Users/asd11/AppData/Local/Temp/devdesk-targets/0014`（不要用共享 0024 target；首次编译会慢，属正常；本任务尤其不得同时与其他任务共用一个 target）。`cargo fmt`；`cargo test --manifest-path <wt>/apps/desktop/src-tauri/Cargo.toml --lib -j 4`；`cargo test --manifest-path ... --test project_merge_split --test projects --test project_path_lifecycle --test project_repo_associations -j 4`；必要时再加受影响测试二进制；`cargo clippy --all-targets`。时间盒：实现者首个检查点 ≤ 15 分钟，超过 30 分钟未完成就停下汇报可提交进度。增量提交：每完成服务+核心测试一小片即提交（`git add <明确路径>`）；不得 `git add -A`、不得改 tracker/docs/frontend。报告 `.sdd/reports/0014-task1-implementer.md`。

## Task 2（前端）— API/类型、Project 页面、弹窗、别名展示、活动历史与测试

**Files（仅 `apps/desktop/src/**`）：** Modify `api.ts`（`Project.mergedIntoProjectId: string | null`；`ProjectMergeOutcome`、`ProjectSplitOutcome` 类型；`DesktopApi`/`tauriApi` 加 `mergeProjects(sourceProjectId, keeperProjectId)`, `splitProject(sourceProjectId, targetProjectId, selection: { pathIds: string[]; repoIds: string[]; taskIds: string[] })`）。Create `pages/projectAlias.ts`（resolve root chain helpers：DFS/visited；返回 root id / 未知或 cycle 时保守 fallback，UI 不崩）或放进 `projectFormat`；新增 merge/split UI（可拆新文件 `pages/ProjectGroupingModals.tsx` 或每 modal 一文件）；Modify `pages/ProjectDetailPage.tsx`、`pages/ProjectsPage.tsx`、`styles.css`；可选新 `pages/ProjectActivityHistory.tsx`。Create `ProjectGrouping.test.tsx`（或 `ProjectMergeSplit.test.tsx`）。更新所有 Project fixture 加 `mergedIntoProjectId: null`（grep `repoCandidates: []`/`status: 'active'` 的 makeProject 与对象字面，包括 `Activity.test.tsx`、`GitHubRepoMatching.test.tsx`、`Projects.test.tsx`、`Tasks.test.tsx` 等；不要漏掉 inline Project fixtures）；更新所有完整 `DesktopApi` mock 加 2 个新方法默认为 `vi.fn()`（grep `removeProjectRepo:`/`syncGithubIssues:` across `src/**/*.test.tsx`；只加不改旧断言）。若 0012 的 Overview 文件已在 main 出现，按 Task 3 的适配要求合并后处理（并行期间不要先动 0012 文件，冲突时由 controller/你按计划处理）。

**UI 行为：**
- **读取与别名模型：** `Project.mergedIntoProjectId` 是直接指针；前端 helper 沿链解析最终 root（防 cycle/missing，未知则 fallback 不强崩）。`ProjectsPage` 项目卡：若项目是 alias（`mergedIntoProjectId !== null`），显示 `归档别名` badge 与 `已合并至「<最终保留者名称>」`（能解析时；否则显示 `已合并的归档别名`），不进入“活跃项目”筛选（它本来就是 ARCHIVED）；归档筛选可见，不消失；非 alias 的归档项目保持原恢复行为。若 0014 添加新的合并后数据在列表文字中不要破坏既有 39 个 Projects 测试（fixture default null）。
- **ProjectDetailPage 活跃 Project（非 alias）：**
  - 新增 `合并 Project…` 按钮／入口；弹窗（modal 具 accessible name、focus 可见、Esc/关闭；沿用现有 Modal/Button/SelectField 等 `ui.tsx` 组件和 tokens）：选择保留者（其他 ACTIVE 且非 alias 的 Project，显示名称；默认无选择，必须显式选择）。显示“被合并的 Project「<当前名>」将成为归档别名，保留者为「<keeper>」；关联将转入保留者”。列出将迁移的当前 active paths（rootPath / path kind）、repos（repoUrl / provider 或 GitHub 标记）、Tasks（从 `listTasks()` + `listDeletedTasks()` 筛选 `projectId===project.id`；标出 DONE/CANCELLED/已删除等不改变状态）；对 keeper 已有相同 canonicalPathHash 或 active repo 同 locatorKind+normalizedRepoUrl 的项显示 `重复，合并时去重（不新增）` 提示（可选但推荐）；明确显示 Activity 历史原始归因保留的说明。确认按钮仅在选中 keeper 且不在 busy 时可用；调用 `api.mergeProjects(project.id, keeperId)` 一次；busy 禁用/文本；成功用 `outcome.source` 调 `onProjectUpdated`（当前页成为归档别名）、关闭 modal，notice 包含 `已合并到「keeper.name」；被合并 Project 保留为归档别名` 及移动/去重计数；失败 `role=alert` 显示真实 `errorMessage`，模态保持／不丢当前 Project，不重试。合并请求数据加载失败（tasks）要给可重试／不能误确认。
  - 新增 `拆分…` 按钮／入口（仅 ACTIVE 且非 alias 的 Project）：弹窗选目标 Project：其他 ACTIVE 非 alias Project，以及 `mergedIntoProjectId` 解析根为当前 Project 的归档 alias（标 `别名 · 拆分后恢复为活跃`）；目标选择必须显式。展示当前 Project 的 active paths、repos、Tasks（`listTasks` + `listDeletedTasks` 筛选 projectId）为 checkbox 列表（默认全不选）；每项可访问 label；至少选 1 项才能确认（否则禁用或 alert）。可选冲突提示（target 与选中 path hash / repo locator 冲突可标 `目标已有相同关联`；最终以后端错误为准）。确认调用 `api.splitProject(project.id, targetId, { pathIds, repoIds, taskIds })` 恰一次、仅包含已勾选 IDs；busy 禁用。成功用 `outcome.source` 调 `onProjectUpdated`；关闭 modal；notice 显示 `已移动 N 个路径、N 个仓库关联、N 个 Task 到「target.name」`；若 target 是 alias 并在结果里变为 active，提示 `别名已恢复为活跃 Project`；不修改未选项。失败 `role=alert` 真实消息、保留勾选与 Project 状态；不重试。
  - alias 详情（`mergedIntoProjectId !== null`）：显示明显的归档别名 banner：`此 Project 已合并至「<keeper name>」；它作为归档别名保留，关联与当前工作项已转入保留者，历史归因仍保留。` 提供 keeper 链接（`/projects/<keeperId>`；能解析时）。**不显示** `恢复为活跃 Project` 按钮、`合并…`、`拆分…` 操作（隐藏或禁用并说明）；不调用恢复。非 alias 的 archived 仍显示恢复按钮且行为不变。若 alias 的名称/数据无法解析 keeper，保守显示 id 并禁用链接，不崩。
  - 详情页新增 `活动历史` 区（通过别名树访问全部历史）：加载 `api.listActivityEvents()` + 如有需要 `api.listProjects()`（可独立 `allSettled`，失败显示局部 `role=alert`+重试，不阻塞 Project 主体）。计算当前 Project 的 root 与所有 `resolved root == 当前 root` 的 Project ids（含 keeper + 各级 alias）；显示所有 `projectId` 属于该集合的 ActivityEvent（保持后端既有排序；含已知 occurred 与 unknown；不修改事件归属）。每项展示 `describeActivityEvent(event).headline`、source、原始归因 `原归因：<event.projectId 对应 Project 名称>`（若该事件不是当前 root 的，标注 `（已合并别名）` 或 `原归因 Project「oldName」`，绝不改成当前 keeper 名称），发生时间（未知则显示 `发生时间未知 · 仅检测到`）与确认时间、原始 `eventType`/可读描述；空态诚实 `尚无活动历史`。选择一条事件不要有写操作。注意 `listActivityEvents` 只返回默认可见事件（已删除 Task 的 TASK 事件已被 0008 隐藏），沿用即可。History 区需测试；不得泄漏 token。
  - Loading/error：项目自身 loading/error 行为保持；新增操作各自错误不覆盖整个页面已有数据；成功 action 后重新加载活动历史（若调用 API 成本低）或使用已有事件；不要把失败提示清空。
- **测试（`ProjectGrouping.test.tsx` 或类似，MemoryRouter + mock DesktopApi，可复用 `Projects.test.tsx` fixtures/helpers）：** 至少覆盖：合并 modal 选 keeper 后展示源路径/repo/tasks（含不同状态/删除）且默认无 keeper 不可确认；确认准确调用 `mergeProjects(sourceId, keeperId)` 一次，成功后详情变别名 banner（无恢复/合并/拆分按钮）与 notice；失败 alert 保留；别名卡片在归档筛选显示别名+keeper 名，活跃列表不显示；普通归档恢复仍正常。拆分 modal 目标选项只含 active 其他项目 + 当前树 alias；勾选部分 path/repo/task（仅选中 IDs）调用 `splitProject` 精确载荷，成功后当前 project 更新、notice 计数、未选项未传；空选择禁用/报错；目标为 alias 的提示/成功后恢复活跃；后端冲突错误 alert 不丢选择；取消 modal 无调用。活动历史：keeper 详情展示 keeper 自身和 alias 历史事件、原归因标注正确、无关 Project 事件不出现、发生/检测显示保持、空态；alias 详情也能看到 root 历史并可跳 keeper。既有 `Projects.test.tsx` 39 个测试与其 ProjectRepo/matching/GitHub 测试保持通过；`pnpm --dir <wt>/apps/desktop test` 全量 + `build` 通过。TDD 先红后绿。计时：前端子任务约 20–25 分钟，10–15 分钟检查点，分小步提交。报告 `.sdd/reports/0014-task2-implementer.md`。

## Task 3（controller）：文档、与 0012 协调、整合、验收

- controller 在实现期间写 `docs/design/project-merge-split-0014.md`（列数据规则、别名链、去重、primary 规则、Task 字段保留、Activity 原始归因 & 保留者下活动历史区、错误码、UI、测试；注明 AgentSession/TaskLink 未实现及未来约定），更新 README 导航、`DATA_MODEL.md` 追加 0014 实现段（§2.1 Project 后或文档末尾现有 0029/0030 实现段之后）、ADR-0013 不改（Accepted），必要时 `docs/design/ui-foundation.md` 不强制。
- **与并行 0012 的协调：** 0012 当前仅改 `OverviewPage.tsx`、`overviewModel.ts`、`App.tsx`、`navigation.ts`、`styles.css`、对应测试；0014 的 `Project` DTO 新增 `mergedIntoProjectId` 不会自动让 Overview 的别名/归档逻辑生效。controller 在 0014 实现期间/完成后检查 main 是否合入 0012：
  - 若 0012 已合入 main，merge main 到 0014 branch，解决 styles/test fixture 冲突；随后补充 0014 的 Overview 适配（可交给 review/controller 小改）：overviewModel 解析 `mergedIntoProjectId` 链——最近项目只显示 ACTIVE 非 alias（aliases 已归档不计活跃）；最近活动若事件 `projectId` 是 alias，应通过 root 关联到保留者项目（或在活动上下文明确显示原归因/keeper 关系），且不伪造原始归因；更新/新增 overview 测试以覆盖“合并后 alias 事件可从 keeper 的 Overview 证据访问、alias 不在最近项目活跃列表”。保持 0012 原测试通过。若 0012 尚未合入，则在 0014 完成后优先等待/合并 0012，再做同一适配；不能只合并成功就宣称完成。
  - 共享 `styles.css` / DesktopApi fixtures：0014 加 `mergeProjects`/`splitProject` 与 `Project` 字段会要求 0012 的 `Overview.test.tsx` 等 fixtures 补齐；合并后必须 `pnpm --dir apps/desktop build` 与全量 test。遵循 AGENTS 并行规则：实现者只跑前端全量 test/build（quick）与聚焦 Rust；controller 最终树跑一次全量 Rust；时间盒/检查点/小步提交；如子 agent 失败立即从 WIP 恢复。
- 独立 reviewer 审查后端（数据规则/事务/去重/别名/测试）与前端（modal 载荷/别名展示/history/无障碍/测试），Critical/Important 修复并重审；最后全分支 review（含 0012 合并后的 Overview 适配）。
- 最终合并前：worktree clean、merge main（或无需）、全量 Rust（一次）、前端 test/build、fmt check；`git merge --no-ff feature/M1/0014-project-merge-split`；通过 main 看板 API 逐项勾 0014 的 7 条并 complete；**绝不 push main**；清理 `.sdd` 与 exclude 残留后验证 main/worktree clean、tracker done。

# Project 非破坏性合并与拆分（0014）

0014 让用户纠正误分的 Project：合并时明确选择保留者，被合并 Project 成为可解析的归档别名；路径、仓库关联与当前 Task 转入保留者，重复关联去重；历史 ActivityEvent 的原始 `project_id` 不改写，可从保留者经别名访问。拆分只移动用户明确勾选的路径／仓库关联／Task，未选项保持原归属；可拆回当前合并树中的归档别名（该别名恢复为活跃 Project）。全部写操作在一个 SQLite 事务中校验并提交，失败回滚；不物理删除 Project、路径、快照、仓库关联、Task 或活动历史。

## 1. 数据模型与别名

复用既有 `projects.status` 与 `projects.merged_into_project_id`（0002 已存在），**不新增 migration、不改 0001–0013**：

- 活跃保留者：`status='ACTIVE'`、`merged_into_project_id=NULL`。
- 归档别名（被合并 Project）：`status='ARCHIVED'`、`merged_into_project_id=<保留者 id>`；保留原 id、名称、description。`merged_into_project_id` 是**直接**指针，可形成链 `X → A → B`（先把 X 合并到 A，再把 A 合并到 B）；解析沿链到最终根 `resolve_project_root_id`，有 visited 集合，悬空 → `project-alias-invalid`，循环 → `project-alias-cycle`，不 panic。
- `Project` 读模型新增 `mergedIntoProjectId: string | null`（camelCase），仅原始直接指针，不自动展开链；前端沿链解析最终根。普通手动归档的 Project `mergedIntoProjectId=null`，可正常恢复。
- **归档／别名状态一致**：只有 ACTIVE 且未合并的 Project 可作合并的 source／keeper；不允许把 alias 直接“恢复为活跃 Project”——`projects::set_project_archived(alias, false)` 返回 `ProjectError code="project-merged-alias"`（不写任何行）；该 guard 读取与状态写入在同一个 `BEGIN IMMEDIATE` 事务中原子完成（`ProjectRepository::set_project_archived_state`），因此并发合并后恢复不会留下 ACTIVE+merged_into 指针的矛盾状态；alias 的 `archived=true` 仍为已有归档状态 no-op；手动归档／恢复 active root 正常。拆分到“根等于 source 的归档别名”时，该别名在同一事务内恢复为 ACTIVE 并清空 `merged_into_project_id`（其下更低层别名此后解析到它）。
- 当前仓库尚无 AgentSession／TaskLink 表（0017–0020 未实现），本切片没有可迁移的 session 行；不创建占位表。等这些模型落地时，必须把当前直接 Project 归属迁入保留者并保留历史归因／别名解析，复用 `resolve_project_root_id` 与本文规则。

## 2. 合并规则（`merge_projects`, 单 `BEGIN IMMEDIATE` 事务）

`source` 与 `keeper` 均须存在、ACTIVE 且 `merged_into_project_id IS NULL`；`source≠keeper`。错误码：缺失 → `project-not-found`；self → `project-merge-self`；非活跃／已合并 → `project-merge-not-active`。全部校验先于写入。

- **ProjectPath：** 只处理 source 的 active 行（`removed_at IS NULL`）。
  - 若 keeper 已存在相同 `canonical_path_hash` 的**任何**行（active 或 removed；`UNIQUE(project_id, canonical_path_hash)` 为全表唯一）：把 source 该 active 行软移除（`removed_at=now, is_primary=0`），不迁入 keeper；其 `project_path_git_snapshots`、`project_path_git_commit_cursors`、`project_path_git_commit_baseline_anchors` 仍按同一 path id 保留。
  - 否则将该行 `project_id=keeper, is_primary=0`；快照／Git 提交游标与 anchors 不搬不改，随 path id 继续有效。
  - 移动／去重后：若 keeper 有 active path 但没有 active primary，选 `created_at ASC, id ASC` 最早的 active path 置 `is_primary=1`；keeper 原 primary 保留，所以不会出现两个 primary。source 合并后 active paths 为 0（移动或软移除），removed 历史行仍保留。
- **ProjectRepo：** 只处理 source 的 active 行（`removed_at IS NULL`）。若 keeper 有相同 `(locator_kind, normalized_repo_url)` 的 active 行：soft-remove source 行（`removed_at=now, updated_at=now`），保留其 id／历史字段；若 keeper 该重复行 `provider != 'github'` 而 source 行 `provider='github'` 且 `external_repo_id` 非空，则把 `provider='github', external_repo_id=<source 的>` 复制到 keeper 行（`updated_at=now`），保留已确认 GitHub 匹配；若 keeper 已有其它 GitHub 链接则保留 keeper 的。keeper 没有重复时，把 source 行 `project_id=keeper, updated_at=now`，保留 `provider`／`external_repo_id`／locator 字段。keeper 内不产生重复 active repo（`idx_project_repos_active_locator` 部分唯一索引）。
- **Task：** `UPDATE tasks SET project_id=keeper WHERE project_id=source`，包括逻辑删除的 Task。**只改 project_id**；绝不改 `status`、`priority`、`due_date`、`completed_at`、`deleted_at`、`updated_at`、标题／描述；DONE 保持完成、CANCELLED 不重开、已删除保持 `deleted_at` 与隐藏。
- **Project 状态：** source → `status='ARCHIVED', merged_into_project_id=keeper, updated_at=now`；keeper → `updated_at=now`（保持 ACTIVE）。不修改 source 名称／description，不其他改别名指针。
- **历史归因不变：** 不执行任何 `UPDATE activity_events`；TASK／GIT／GITHUB 事件的 `project_id` 保持发生／操作时归因。不修改 `project_path_git_snapshots`、`project_path_git_commit_cursors`、`project_path_git_commit_baseline_anchors`、`github_*`、`sources`、`source_sync_*`。合并／拆分本身不产生 ActivityEvent（不定义新 event_type）。
- 返回 `ProjectMergeOutcome { source, keeper, moved_paths, deduplicated_paths, moved_repos, deduplicated_repos, moved_tasks }`（`source` 为归档别名、`keeper` 为活跃保留者的最新 enriched Project）；路径／仓库／Task 行数不丢失（仅 `project_id`／`removed_at`／primary 等指定字段变更；软移除行继续存在）。

## 3. 拆分规则（`split_project`, 单 `BEGIN IMMEDIATE` 事务）

输入 `source_project_id`、`target_project_id`、`path_ids`、`repo_ids`、`task_ids`（去重后至少选择一项，否则 `project-split-empty` 无写）。

- **来源：** 存在且 `status='ACTIVE'`、`merged_into_project_id IS NULL`（否则 `project-split-source-not-active`）；target 缺失 → `project-not-found`；`source==target` → `project-split-self`。
- **目标：** 可以是另一 ACTIVE 且未合并的 Project（普通移动），或一个 `resolve_project_root_id(target)==source` 的归档别名。后者在事务内变为 `status='ACTIVE'、merged_into_project_id=NULL、updated_at=now`（“拆回”为活跃 Project）。手动归档的非 alias、其他合并树的别名 → `project-split-target-not-allowed`；悬空／循环别名链透传 `project-alias-invalid`／`project-alias-cycle`。
- **归属校验（写入前一次性）：**
  - 每个选中的 path id 必须是 source 的 active path（`removed_at IS NULL`），否则 `project-split-path-not-found`；
  - 每个选中的 repo id 必须是 source 的 active repo，否则 `project-split-repo-not-found`；
  - 每个选中的 task id 必须当前 `project_id=source`（包括已逻辑删除的 Task 可被选中／移动），否则 `project-split-task-not-found`。
  - 冲突：选中 path 若 target 有**任何**行同 `canonical_path_hash`（含 target removed 行，因全表唯一）→ `project-split-path-conflict`；选中 repo 若 target 有 active repo 同 `(locator_kind, normalized_repo_url)` → `project-split-repo-conflict`。冲突使整批回滚，不自动跳过用户勾选项。
- **写入：** 选中 paths `project_id=target, is_primary=0`；选中 repos `project_id=target, updated_at=now`（保留 locator／provider／external_repo_id 等）；选中 tasks 仅 `project_id=target`（**其余字段全部不变**，包括 `status/priority/due_date/completed_at/deleted_at/updated_at`）；更新 source/target `updated_at=now`；target 若为 alias 则恢复 ACTIVE 并清空 `merged_into_project_id`。随后对 source、target 分别：若存在 active path 但无 active primary，选最早 active path（`created_at ASC, id ASC`）置 `is_primary=1`；已有 primary 保留。未选中项保持原 `project_id`（及其他字段）不动；不删除任何行、不修改 ActivityEvent 原归因。
- 返回 `ProjectSplitOutcome { source, target, moved_paths, moved_repos, moved_tasks }`（刷新后的 enriched Project）。任意 SQL 错误（含触发器注入失败）回滚整个事务：路径、仓库、Task、primary、alias 状态、Project updated_at 全部恢复原样。

## 4. 接口、读取与 Activity 历史

- 新模块 `project_grouping.rs`：`merge_projects(db, source_id, keeper_id, now)`、`split_project(db, source_id, target_id, &path_ids, &repo_ids, &task_ids, now)`、`resolve_project_root_id(db, project_id)`。
- Tauri 命令（`commands.rs` 注册于 `lib.rs`）：`merge_projects(source_project_id, keeper_project_id)` → `ProjectMergeOutcome`；`split_project(source_project_id, target_project_id, path_ids, repo_ids, task_ids)` → `ProjectSplitOutcome`；时间 `application::unix_time_ms()`，错误经 `ProjectError` code/message。前端 `api.ts`：`mergeProjects(sourceProjectId, keeperProjectId)`、`splitProject(sourceProjectId, targetProjectId, { pathIds, repoIds, taskIds })`。
- `ProjectRepository::list_projects` 读取 `merged_into_project_id`（`Project.mergedIntoProjectId`）；`set_project_archived` 的 alias 恢复 guard 同 §1。既有 `Project` JSON 字段保持，仅新增字段。
- **活动历史（保留者下经别名访问）：** 不提供新的后端查询／不修改 `activity_events`。前端 `ProjectDetailPage` 的活动历史区使用既有 `listActivityEvents()` 与 `listProjects()`：按 `resolved root` 计算当前项目所在别名树（keeper + 所有 root 相同的 alias，含链），筛选 `event.projectId` 属于该树的全部默认可见事件（沿用后端排序与 0008 对已删除 Task 的可见性）。每条事件显示存储标题／描述、来源与 `eventType`、发生／仅检测到和 collected 时间，并标出**原始归因** `原归因：<event.projectId 对应的 Project 名>`（非 root 事件再加 `（已合并别名）`），绝不把历史行 `project_id` 改成 keeper，也不展示为“一直属于保留者”。alias 详情页也解析到同一 root、可访问树内全部历史并可链接到 keeper；普通 archived Project 行为不变。
- **UI：** `ProjectsPage` 归档筛选中 alias 卡片显示 `归档别名` 与 `已合并至「<root name>」`，活跃列表不出现别名；普通归档仍可恢复。`ProjectDetailPage`（ACTIVE 非 alias）提供 `合并 Project…` 与 `拆分…` 两个显式确认 modal：
  - 合并：必须选择保留者（其他 ACTIVE 非 alias），列出将迁移的当前 active paths／repos／Tasks（`listTasks` + `listDeletedTasks` 过滤；DONE／CANCELLED／已删除如实显示不改变）；显示重复的路径／仓库将在合并中去重；说明 Activity 历史原归因保留。确认调用 `mergeProjects`，成功后当前页用返回的 `source` 更新为归档别名并显示 keeper／计数 notice；失败 `role=alert` 显示真实错误，状态保留。
  - 拆分：必须选择目标（其他 ACTIVE 项目，或 root 为当前项目的归档别名并标注“拆分后恢复为活跃”）；checkbox 仅列当前 active paths／repos／Tasks，默认全不选；只把勾选 IDs 传给 `splitProject`，未选项不传、不移动；成功后用返回的 `source` 更新并显示移动计数（若别名恢复为活跃也说明）；空选择不可确认；后端冲突／错误 `role=alert` 保留选择，不自动重试。
  - alias 详情显示归档别名 banner、保留者链接（能解析时）；**不显示**恢复为活跃／合并／拆分操作；普通 archived 仍显示恢复。活动历史区独立 loading／error／retry，不阻塞主体，失败不伪造数据；不泄漏 token。样式复用 `ui.tsx`／tokens，响应式、focus 可见、状态不只靠颜色。
- **Overview 协调：** 0012（Overview）在并行分支实现时尚未感知 `mergedIntoProjectId`；0014 与 0012 都合入后由 controller 适配 Overview：最近项目只包含 ACTIVE 非别名（归档别名不显示为活跃）；活动证据与上下文通过别名 root 将 alias 历史归到保留者（保留原归因／不重复计数）；合入后跑 Overview 测试与全量前端 build/test。TaskLink／AgentSession 未来落地时同样必须按别名 root 解析当前归属并保留事件原始归因。

## 5. 测试与边界

- 后端：新增紧凑 `tests/project_merge_split.rs`（直接用 SQL seed projects／project_paths／快照／Git cursor／anchor／project_repos／tasks／activity_events，再调用应用服务；不复制庞大 Git 扫描 harness）：合并全量迁移 + Task 字段与 removed 历史保留 + primary 规则；路径／仓库去重（含 removed keeper path 同 hash、GitHub link 转移）；别名链解析与 merge／restore guard；合并中段失败整体回滚（trigger）并重试；拆分仅移动勾选、Task 删除／完成字段与 Activity 原归因不变、primary 两边修正；拆回 alias 恢复活跃与 invalid target；归属校验／冲突／空选择／trigger 回滚；`resolve_project_root_id` 缺失／悬空／循环与 `Project` JSON `mergedIntoProjectId` 契约。现有 projects／path／repo／tasks／activity 测试通过，`Project` 新字段的旧断言只做机械补齐。
- 前端：`ProjectGrouping.test.tsx`（或等价）覆盖合并 modal 选择／预览／确认精确调用／成功 alias banner／失败保留；拆分 modal 目标选项（active＋当前树 alias）、仅勾选 IDs 精确 payload、空选择、冲突错误、成功 notice 与 alias 恢复；ProjectsPage 别名卡片／活跃过滤／普通归档恢复；活动历史 keeper＋alias 树事件、原始归因、无关项目过滤、known/unknown 显示、空态/错误；alias 详情无恢复／合并／拆分、keeper 链接；既有 Projects 等 39+ 测试保持。
- **不做**：不新增迁移或硬删除／清空历史；不改写 ActivityEvent 的 `project_id`；不创建 AgentSession／TaskLink 表；不生成合并／拆分 ActivityEvent；不跨 Project 自动合并（必须显式确认）；不改外部 Git／GitHub；不实现 Overview 以外的未来查询；真实窗口/人工验收留给后续。已知 0012 并行期间的 styles／fixtures／Overview 适配按 Task 3 处理。

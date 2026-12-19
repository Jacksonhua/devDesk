# ProjectRepo ↔ GitHubRepo 匹配和确认实施计划（0027）

**Goal:** 用本地 remote／已确认 ProjectRepo 的 locator 与已同步 GitHubRepo 的规范化 GitHub URL 生成候选，由用户逐个确认匹配；已确认关系通过 GitHub 外部 Repository ID 持久化，支持多 Project／多 ProjectRepo 共用同一 GitHubRepo、改名／转移后保持、显式修正与解除；只做 DevDesk 内部元数据，不访问或改变 GitHub。

**Architecture:** 复用 0004/0005 预留的 `project_repos.provider` 与 `project_repos.external_repo_id` 列：`provider='github'` + `external_repo_id=<github_repos.repository_id>` 表示用户确认的匹配，无需新表（`external_repo_id` 是应用层引用，目标必须存在于 `github_repos` 才可写入）。新增 `github_matching.rs` 应用服务：读取 active ProjectRepo 与 `GitHubRepoStore` 的已同步仓库，按规范化 GitHub URL 产生候选；显式 link／unlink 命令更新关联字段并返回带候选视图的 Project。前端在 ProjectDetail 的 ProjectRepo 卡片内显示状态、候选、确认／改配／解除控件。

**Tech Stack:** Rust 2021、SQLx SQLite、Tauri 2、React 19 + TypeScript + Vitest + Testing Library；沿用现有 `git::normalize_remote_locator` 与 `github_repo_repository::GitHubRepoStore`。

## Global Constraints

- 不修改本地 remote、Git 配置、GitHub 仓库或 Project 名称；没有 GitHub API 调用（无写、也无需读网络）。
- 候选仅由本地 remote／已确认 ProjectRepo 的 locator 与**已同步** `github_repos` 的规范化 `github.com` URL（大小写不敏感、去 `.git`／默认端口／userinfo）匹配得到；URL 字符串相等只产生候选，不是身份，也绝不自动写入匹配。
- 正式匹配只接受 `github_repos` 中存在的 `repository_id`；未选中或仅存在于 `github_sync_repositories`、未同步快照的仓库不可匹配。`external_repo_id` 以外部 Repository ID 为身份；不使用 URL 作外键或主键。
- 多个 ProjectRepo／不同 Project 可匹配同一个 GitHubRepo；不建唯一约束。
- 已确认关系在 GitHubRepo 改名／转移（`github_repos.full_name/html_url` 更新）后仍通过同一 `external_repo_id` 保持；用户修正 ProjectRepo 的 locator URL 不得清掉已确认匹配（修正现有 `update_repo` 行为）；解除匹配只清匹配、保留 ProjectRepo、GitHubRepo 和历史。
- 一个 ProjectRepo 同一时刻至多一个已确认 GitHubRepo（`external_repo_id` 单值）；重新 link 是显式改配，不新建 ProjectRepo 行。
- 不新增迁移、不改已发布 migration；`provider`／`external_repo_id` 是既有预留列。无 ActivityEvent 新写入；不引入 Review／远端 Branch／未同步仓库。
- 不推送 main；实现提交到 `feature/M3/0027-project-repo-github-repo-matching`；不提交 `.sdd/` 报告。

## 接口契约（后端↔前端必须一致）

新增 Rust 模块 `apps/desktop/src-tauri/src/github_matching.rs`：

```rust
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ProjectRepoGithubMatchState { Unlinked, Candidates, Confirmed }

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubRepoMatchInfo {
    pub repository_id: String,
    pub owner_login: String,
    pub name: String,
    pub full_name: String,
    pub html_url: String,
    pub private: bool,
    pub archived: bool,
    pub last_confirmed_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRepoGithubMatch {
    pub project_repo_id: String,
    pub state: ProjectRepoGithubMatchState,
    pub linked_repo: Option<GitHubRepoMatchInfo>,
    pub candidates: Vec<GitHubRepoMatchInfo>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRepoGithubMatchesView {
    pub project: crate::domain::Project,
    pub matches: Vec<ProjectRepoGithubMatch>,
}

pub fn normalized_github_match_key(normalized_locator: &str) -> Option<String>;
pub async fn list_project_repo_github_matches(database: &Database, project_id: &str) -> Result<Vec<ProjectRepoGithubMatch>, ProjectError>;
pub async fn link_project_repo_github_repo(database: &Database, project_id: &str, repo_id: &str, github_repository_id: &str, now: i64) -> Result<ProjectRepoGithubMatchesView, ProjectError>;
pub async fn unlink_project_repo_github_repo(database: &Database, project_id: &str, repo_id: &str, now: i64) -> Result<ProjectRepoGithubMatchesView, ProjectError>;
```

`list_project_repo_github_matches`：
- project 不存在 → `ProjectError::new("project-not-found", "找不到这个已确认的 Project。")`。
- 遍历 active `project.repos`（removed_at IS NULL，ProjectRepository 已过滤）。`linked_repo`：当 `provider == "github"` 且 `external_repo_id` 能在 `github_repos` 找到时，用该行的当前 `repository_id/owner_login/name/full_name/html_url/private/archived/last_confirmed_at`（改名／转移后的当前元数据）。若 external id 指向不存在的 GitHubRepo（异常数据）→ 视作未确认，不伪造 linked；候选仍照常生成。
- 候选：把 ProjectRepo 的 `normalized_repo_url` 小写；只有网络规范化键以 `github.com/` 开头且剩余部分为 `owner/repo` 形状才参与匹配（`github.com` 之外主机、local/generic/raw 键不产生候选）。对每个 `github_repos` 行用 `normalize_remote_locator("https://github.com/{full_name}")` 生成规范化键并小写（即 SSH/HTTPS/大小写/`.git`/默认端口一致）；与 ProjectRepo 的键完全相等则加入 candidates。`GitHubRepoStore.list()` 的排序（lower full_name, repository_id）即可，不自动缩减为单个。
- `state = Confirmed` 当 `linked_repo.is_some()`；否则 `Candidates` 当 candidates 非空；否则 `Unlinked`。
- 不调用 `github_sync::active_sync_repositories`：已同步的 `github_repos` 都可作为匹配候选（即使后来移出当前采集范围，是已有历史事实）；但**未同步**的仅选择行/其他对象不是候选。

`link_project_repo_github_repo`：
- 先校验 project 存在（`ProjectRepository.get_project(project_id).await?`；不存在 → `project-not-found`）。
- 校验 `github_repository_id` 存在于 `github_repos`（`GitHubRepoStore.get`）；不存在 → `ProjectError::new("github-repo-not-found", "找不到这个已同步的 GitHubRepo；请先在 GitHub 页面同步该仓库。")`。只存在 `github_sync_repositories` 但没有 `github_repos` 记录时同样拒绝。
- 调 `ProjectRepository::set_repo_github_link(project_id, repo_id, github_repository_id, now)`：必须 active 且属于该 project，否则 `repo-not-found`；将 `provider='github'`、`external_repo_id=github_repository_id`、`updated_at=now`，并 touch Project `updated_at`；若已指向同一目标，no-op（不要重复更新 `updated_at`）。短事务，按 `project_repository.rs` 现有 `begin_with("BEGIN IMMEDIATE")` 风格。
- 成功后用 `projects::get_project(database, project_id)`（已 public 并 enrich）或改 `pub(crate)` 的 `enrich_project` 得到含 `repoCandidates` 的 Project，调用 `list_project_repo_github_matches` 返回 `ProjectRepoGithubMatchesView`；`view.project.repos` 必须反映更新后的 provider/external_repo_id。
- API 允许 link 任意已同步 GitHubRepo（显式选择；UI 通常只展示 URL 候选；这支持 URL 变更／改名后的显式修正），不要求目标在 candidates 中。绝不能 link 不存在的 repo；不限制同一 GitHubRepo 被多个 ProjectRepo 链接。

`unlink_project_repo_github_repo`：
- 校验 project 存在、active repo 属于它（否则 `repo-not-found`）。
- 调 `ProjectRepository::clear_repo_github_link(project_id, repo_id, now)`：active 行 `provider='local'`, `external_repo_id=NULL`, `updated_at=now`；若本来未链接可 no-op；touch Project `updated_at`（仅实际变化时）。**不软删除 ProjectRepo、不删 GitHubRepo、不动 GitHub 数据、不删历史**。
- 返回最新 `ProjectRepoGithubMatchesView`（unlink 后若 URL 仍匹配，state 会是 `CANDIDATES`；无候选则 `UNLINKED`，这是预期）。

`ProjectRepository` 新增：
```rust
pub enum RepoGithubLinkOutcome { Updated, Unchanged, NotFound }
pub async fn set_repo_github_link(&self, project_id: &str, repo_id: &str, github_repository_id: &str, now: i64) -> Result<RepoGithubLinkOutcome, sqlx::Error>;
pub async fn clear_repo_github_link(&self, project_id: &str, repo_id: &str, now: i64) -> Result<RepoGithubLinkOutcome, sqlx::Error>;
```

**重要既有行为调整：** `ProjectRepository::update_repo` 当前 SQL 设置 `provider='local', external_repo_id=NULL`。0027 改为**保留** `provider`／`external_repo_id`（只更新 locator 字段、`updated_at` 和 Project 时间）。因为匹配以外部 Repository ID 为身份，改 URL 不改身份；用户要解除匹配用 unlink。更新相关注释。`confirm_repo` 在**重新确认软移除行**时仍按 0005 清空 provider/external 为 `'local'`/NULL（新的显式 ProjectRepo 确认，旧匹配不静默复活）；active 行已有匹配则重复 confirm 原样返回（保留 link）。`remove_repo` 不改 provider/external（软移除行保留历史，已不在 active 视图）。更新 `domain.rs` 中 ProjectRepo 字段注释（provider 可 `'local'`/`'github'`，external_repo_id 可为已同步 GitHubRepo repository_id，不再“此 slice 始终 None”）。0005 既有测试的测试数据未 link，仍应看到 provider local、external null；不得删除测试断言。

## Task 1（后端）：`github_matching.rs` + `ProjectRepository` link 方法 + commands/lib + 测试

**Files（仅后端，不要改前端）：**
- Create `apps/desktop/src-tauri/src/github_matching.rs`
- Modify `apps/desktop/src-tauri/src/project_repository.rs`（新增 set/clear link；`update_repo` 保留 link；注释）
- Modify `apps/desktop/src-tauri/src/domain.rs`（ProjectRepo 注释）
- Modify `apps/desktop/src-tauri/src/lib.rs`（`pub mod github_matching;` + invoke_handler 注册）
- Modify `apps/desktop/src-tauri/src/commands.rs`（三个 command）
- Create `apps/desktop/src-tauri/tests/github_matching.rs`
- 不改 README/docs/`apps/desktop/src/**`/tracker/`.sdd` 提交。不新增 migration。

Commands（签名）：
```rust
pub async fn list_project_repo_github_matches(project_id: String, state: tauri::State<'_, AppState>) -> Result<Vec<ProjectRepoGithubMatch>, ProjectError>;
pub async fn link_project_repo_github_repo(project_id: String, repo_id: String, github_repository_id: String, state: tauri::State<'_, AppState>) -> Result<ProjectRepoGithubMatchesView, ProjectError>;
pub async fn unlink_project_repo_github_repo(project_id: String, repo_id: String, state: tauri::State<'_, AppState>) -> Result<ProjectRepoGithubMatchesView, ProjectError>;
```
使用 `state.database().map_err(|_| database_unavailable())?`（现有函数返回 ProjectError）与 `application::unix_time_ms()` 作为 now。`lib.rs` 注册三个命令。若 `projects::enrich_project` 是私有无法从新模块调用，可用 `projects::get_project(database, project_id)`（已 public 并 enrich）或改 `pub(crate)`；保持 `ProjectRepoGithubMatchesView.project` 含 `repoCandidates` 的 enriched 结果。

后端测试 `tests/github_matching.rs`（真实 SQLite `initialize_database` + tempdir；可复制 0026 tests 的 DB helper；用直接 SQL 插入 `projects`/`project_repos`/`github_repos` 最小 fixture 或复用 ProjectRepository 方法；不要真实网络）：
1. `url_forms_and_case_normalize_to_candidate_without_auto_link`：seed synced github_repos id 42 `full_name='Acme/Widget'`, html_url；ProjectRepo normalized locator 分别测试 `github.com/acme/widget`（SSH `git@github.com:acme/widget.git`）、`github.com/ACME/WIDGET`（HTTPS `https://github.com/ACME/WIDGET.git`）、`ssh://git@github.com/acme/widget.git` 的归一（可多个 ProjectRepo 或分次更新 fixture normalized_repo_url）。确认 `CANDIDATES` 且 candidates=[42]，`linked_repo=None`，DB `provider='local'`/`external_repo_id IS NULL` 未变；不同仓库无候选→`UNLINKED`；`gitlab.com/acme/widget`、local/generic 无候选。
2. `multiple_candidates_are_listed_and_require_explicit_choice`：seed 两个 github_repos id 100/101 同规范化名称（允许 case 变体如 `acme/shared` 与 `ACME/SHARED` 或同 full_name——真实 GitHub 不会重复，但这是多候选 fixture）；match → `CANDIDATES`、candidates 两个，未写 link；显式 link 到 id 101 → `CONFIRMED`、linked_repo.repository_id=101；只有一个 link；确认调用后才写 `external_repo_id='101'`。
3. `link_only_accepts_synced_github_repo_and_rejects_unknown_or_unsynced`：link 到不存在 id → Err code `github-repo-not-found`；只插入 `github_sync_repositories` 选择行但无 `github_repos` → 同样拒绝；错误后 project_repo provider/external 未变；属别 project 的 repo_id 或 removed repo → `repo-not-found`；project 不存在 → `project-not-found`。
4. `one_github_repo_can_match_many_project_repos_and_projects`：两个 Project（各一个 ProjectRepo）都显式 link 到同一 github_repo id 42；两个视图均 `CONFIRMED`、linked_repo id 42；`github_repos` 仍 1 行；`project_repos` 各一行不新增；同 Project 可再有第二个 ProjectRepo 也 link 同 id（允许，不建唯一约束）。
5. `rename_transfer_and_locator_change_keep_the_same_link_and_identity`：link ProjectRepo 到 id 42（原 `OldCorp/Legacy`）；直接 UPDATE `github_repos` 为 `NewOrg/Renamed`、新 html_url（模拟 0026 改名同步）；list 仍 `CONFIRMED`，linked_repo.full_name/url 更新为新名，id 42 不变，`github_repos` 行数与 ProjectRepo 行数不变。再 `projects::update_project_repo(database, project_id, repo_id, "git@github.com:neworg/renamed.git", now)` 修正 locator → 返回 project 中该 repo 的 provider 仍 `github`、external_repo_id 仍 `42`；match 仍 `CONFIRMED` 且 linked id 42；candidate 键匹配新名；没有第二个 GitHubRepo/ProjectRepo。反之未匹配的 URL 编辑不产生 link。若改到另一 URL，link 仍保留直到显式 unlink（外部 ID 优先）。
6. `unlink_removes_only_the_match_and_preserves_rows_and_history`：link 后 unlink → project repo 仍 active、provider local、external_repo_id NULL、updated_at 变化；github_repos 行仍存在（1 行）；view matches 状态回到 `CANDIDATES`（URL 仍匹配）或 `UNLINKED`（改名不匹配可另测）；重复 unlink 幂等不报错、不删行；之后再 link 同 id 恢复 `CONFIRMED`、不新建 ProjectRepo／GitHubRepo。另检查 `remove_project_repo` 不会删除 github_repos（加回归）。
7. `list_view_does_not_mutate_and_reports_state`：list 前后 provider/external_id/updated_at 等未变；无候选的 ProjectRepo state `UNLINKED`、linked_repo=None；有候选 `CANDIDATES`；确认后 `CONFIRMED`；`ProjectRepoGithubMatchesView.project.repos` 的 provider/external 字段与 DB 一致。
8. 序列化/camelCase 顺带断言 `serde_json::to_value` 的 `projectRepoId`、`linkedRepo`、`candidates`、`repositoryId` 等（若成本低）。
9. 跑原有 0005 Rust 测试全量，确认 update/confirm/remove 行为未回归（尤其 `project_repo_associations.rs` 的 provider/external 断言仍通过）。

环境：`CARGO_TARGET_DIR=C:/Users/asd11/AppData/Local/Temp/devdesk-0024-target`，`cargo test --manifest-path <worktree>/apps/desktop/src-tauri/Cargo.toml --test github_matching -j 4`，最后全量 `cargo test --manifest-path ... -j 4`（cmd 重定向到 C 盘日志）；`cargo fmt`、`clippy --all-targets` 若可行。必须干净通过。

## Task 2（前端）：`api.ts` 类型/方法、`ProjectRepoSection` 匹配 UI、测试、样式

**Files（仅前端，不要改 Rust 或 docs/README）：**
- Modify `apps/desktop/src/api.ts`：`ProjectRepoGithubMatchState = 'UNLINKED' | 'CANDIDATES' | 'CONFIRMED'`、`GitHubRepoMatchInfo`、`ProjectRepoGithubMatch`、`ProjectRepoGithubMatchesView`（字段严格对应上面 camelCase）；`DesktopApi` + `tauriApi` 添加 `listProjectRepoGithubMatches(projectId: string): Promise<ProjectRepoGithubMatch[]>`、`linkProjectRepoGithubRepo(projectId: string, repoId: string, githubRepositoryId: string): Promise<ProjectRepoGithubMatchesView>`、`unlinkProjectRepoGithubRepo(projectId: string, repoId: string): Promise<ProjectRepoGithubMatchesView>`，invoke 命令名同上，args `{ projectId }` / `{ projectId, repoId, githubRepositoryId }` / `{ projectId, repoId }`。
- Modify `apps/desktop/src/pages/ProjectRepoSection.tsx`（及需要的小 helper；样式加到 `styles.css`）。
- Create `apps/desktop/src/GitHubRepoMatching.test.tsx`（或类似名称）。
- Update ALL full `DesktopApi` fixtures in existing frontend tests: search `removeProjectRepo:` / `clearGitHubCredentials` across `apps/desktop/src/**/*.test.tsx`; add the 3 new methods. Defaults: `listProjectRepoGithubMatches: vi.fn().mockResolvedValue([])`, link/unlink `vi.fn()`. Only update required fixtures，不要弱化已有测试。Existing 0005 tests rendering ProjectDetailPage must still pass (no crash from empty matches).

UI 行为（在 `ProjectRepoAssociations` 内，保持现有 0005 ProjectRepo 关联和 remote 候选流程不变）：
- 挂载时 `api.listProjectRepoGithubMatches(project.id)` 加载匹配；有 loading 状态；失败显示 `role=alert` 的错误与“重试加载 GitHub 匹配”按钮，旧 ProjectRepo 列表仍显示可用；不要吞错或伪造状态。成功后按 `projectRepoId` 建立映射。
- 每个 `project.repos` 条目内（例如 `project-repo-note` 之后、actions 之前）增加匹配块，`data-match-state={match.state}`、可访问 region/`aria-label`。状态徽章与文案明确区分：
  - `UNLINKED` → `未匹配 GitHubRepo`（无可确认/解除按钮）；
  - `CANDIDATES` → `GitHub 候选待确认`；列出 candidates；若 `candidates.length > 1` 显示“有 N 个候选，请选择正确的一个；不会自动猜测”的 `role=status` 文案；每个候选显示 `fullName`、`GitHubRepo ID: {repositoryId}`、已同步/最近确认时间（`<time dateTime=ISO>`）以及显式“确认匹配”按钮（accessible name 含候选 fullName + repositoryId，例如 `确认匹配 GitHubRepo ${fullName}（ID ${repositoryId}）`）。点击只调用一次 `api.linkProjectRepoGithubRepo(project.id, repo.repoId, candidate.repositoryId)`；不在加载时自动调用。成功以返回的 `view.project` 调 `onProjectUpdated(view.project)`，`view.matches` 更新匹配 UI；成功 notice 明确已匹配到该 GitHubRepo。失败显示 `role=alert` 的 `errorMessage`，不改变已有匹配状态。
  - `CONFIRMED` → `已匹配 GitHubRepo`；显示 linkedRepo.fullName、GitHubRepo ID、`<Link to={`/github/${linkedRepo.repositoryId}`}>` 查看 GitHubRepo 详情；时间与 private/archived 可简显示；按钮“解除 GitHub 匹配”（aria-label 含 repo.repoUrl 或 fullName）调用一次 `api.unlinkProjectRepoGithubRepo(project.id, repo.repoId)`；成功应用 `view.project`/`view.matches` 并 notice 说明 ProjectRepo 关联与 GitHubRepo 历史保留（解除成功后按 candidates 可能回到候选状态，不强制显示“未匹配”）；失败显示 alert 保留旧状态。若无候选，unlink 后应为 UNLINKED。
  - 若已有 linkedRepo 且还有其他 URL 匹配候选（candidate id 与 linked id 不同），显示“其他候选 / 可改配”与每个候选的“改配到此 GitHubRepo”按钮（aria-label 含 fullName/id），调用同一 link API 显式改配；成功后 linkedRepo 更新、旧链接不再保留（external_repo_id 改为新 id，不新建 ProjectRepo）。若无其他候选，仅显示已匹配 + 解除。
  - 加载/错误时不得显示错误的“未匹配”或“已匹配”结论（直到 matches 成功加载；可显示独立 loading/error）。
- 现有 `handleConfirmed`/`handleCorrected`/`handleRemoved` 在 Project 更新后重新加载 matches（新 ProjectRepo/URL 会改变候选）：调用 `loadMatches()`（void）且不要丢失现有 notice。若 prop project.id 改变，effect 重新加载；防止卸载后 setState 可选加 mounted/请求 id 守卫。
- 复用 `Button`、`StatusBadge`、`errorMessage`；`Link` 来自 react-router-dom；令牌使用 `--surface-*`/`--ink-*`/`--hairline` 等现有变量，无新设计 token/远程资源；无障碍可见焦点、不依赖颜色、按钮目标可操作。不要提供 GitHub 写入、Review、远端 Branch、未同步仓库选择或 PAT/token UI。
- 测试 `GitHubRepoMatching.test.tsx`（mock DesktopApi；渲染 `ProjectRepoAssociations` 需要 MemoryRouter，因为可能用 Link；可像 Projects.test 渲染 ProjectDetailPage/ApplicationRoutes 或直接 `<MemoryRouter><ProjectRepoAssociations .../></MemoryRouter>`，配 makeProject + ProjectRepo 数据）：
  1. loading、无自动 link；加载返回 UNLINKED → 显示未匹配、无候选确认按钮，不调用 link。
  2. 单个候选：候选 fullName / ID / 最近确认可见；不自动 link；点击确认匹配调用一次 `linkProjectRepoGithubRepo(projectId, repoId, '42')`；返回 view（已确认 + updated project）后 UI 显示已匹配、调用 `onProjectUpdated`。
  3. 多个候选：两个候选与“请选择正确的一个/不会自动猜测”文案；点第二个候选只以第二个 ID 调用 link；没有自动选择。
  4. 已确认：linkedRepo fullName + GitHubRepo ID + 链接 href="/github/42"；点击解除调用一次 `unlinkProjectRepoGithubRepo`；返回 CANDIDATES/UNLINKED 后 UI 对应更新、旧 linked 消失；notice 强调历史保留。确认换配（其他候选）可选。
  5. 已确认且有其他候选：显示改配按钮，点击 link 到另一 id，旧匹配不保留。
  6. 加载错误显示 alert+重试按钮；重试成功恢复候选；保留 ProjectRepo 列表。
  7. link 失败显示真实 `errorMessage` 的 alert，仍显示候选不变成已确认。
  8. 回归：现有 ProjectRepo 确认/修正/解除按钮和流程仍可用（如直接 render 有 project.repos + 旧 API mocks）；可依赖既有 Projects.test，但至少一个本文件断言。
- 运行 `pnpm --dir <worktree>/apps/desktop test`（全 11+ 文件）与 `pnpm --dir <worktree>/apps/desktop build`（tsc+vite）；修所有 TS/测试警告与失败。注意 `Projects.test.tsx` 旧测试可能用 getByText，新增 UI 文案不要与已有按钮/文本重名导致冲突；用具体 aria-label。

## Task 3（controller）：文档、整合与验收

- controller 写 `docs/design/github-repo-matching-0027.md`，更新 README 导航、`GITHUB_INTEGRATION.md` 第 8 节追加 0027 实现段、`DATA_MODEL.md` 追加 0027 实现段（`project_repos.provider='github'` + `external_repo_id` 语义、无新表、候选规则、URL 编辑保留 match、unlink 只清匹配）。
- 独立 subagent 评审后端／前端／最终全分支；所有 Critical/Important 修复后重审。
- 合入前全量 Rust 测试、cargo fmt check、前端 test+build；若 main 有并发任务先 merge main 到 feature 解决冲突、重跑测试；`git merge --no-ff feature/M3/0027-...`；通过 main 看板 API 按真实证据勾选 0027 的 7 条并 complete；不 push。

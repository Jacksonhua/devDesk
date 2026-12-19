# ProjectRepo ↔ GitHubRepo 匹配和确认（0027）

0027 把用户已确认的 ProjectRepo 关联与 0026 已同步的 GitHubRepo 建立显式关系。本地 remote URL 只用于生成候选，**URL 相等不是身份**，不会自动确认；正式关系以 GitHub 外部 Repository ID 持久化。全流程只读写 DevDesk 内部 SQLite，不访问网络，不修改本地 remote／Git 配置、不改 Project 名称，也不调用任何 GitHub API（尤其没有 GitHub 写操作）。

## 1. 数据模型：复用既有预留列，无新迁移

`0004_project_repo_associations.sql` 已为 `project_repos` 预留：

- `provider TEXT NOT NULL DEFAULT 'local'`：`'local'` 表示仅本地 locator 确认、没有外部身份；`'github'` 表示用户已显式匹配一个 GitHubRepo。
- `external_repo_id TEXT`：已确认匹配时等于 `github_repos.repository_id`（GitHub 外部 Repository ID 的十进制 TEXT），不是 URL；应用层要求目标存在于 `github_repos`。不是数据库外键（沿既有列），也没有唯一索引。

0027 不新增表或 migration。一个 ProjectRepo 行同一时刻只有一个 `external_repo_id`（至多匹配一个 GitHubRepo）；同一 GitHubRepo 可被多个 ProjectRepo、多个 Project 匹配，不做独占约束。`project_repos.id`、`created_at` 等既有语义不变（`selected_at` 是 `github_sync_repositories` 的字段，与匹配无关）。

既有操作语义调整/确认：

- `ProjectRepository::update_repo`（0005 的“修正 ProjectRepo 地址”）现在**保留** `provider` 与 `external_repo_id`，只更新 locator／`normalized_repo_url` 等。原因：URL 只是显示与候选提示，外部 ID 才是稳定身份；改 URL 不清除已确认匹配，要解除须用显式 unlink。
- `confirm_repo` 对 active 重复确认保持原样（不改既有匹配）；重新确认被软移除的行仍是新的显式 ProjectRepo 确认，旧 `provider`／`external_repo_id` 会重置为 `local`/NULL，不静默恢复旧匹配。`remove_repo`（解除 ProjectRepo 关联）只软移除行，不修改 GitHubRepo、不改 provider/external，不删历史。

## 2. 候选生成

`github_matching.rs`：

- 读取当前 Project（`ProjectRepository::get_project`，含 active `repos`）与全部 `github_repos`（`GitHubRepoStore::list`）；读取本身不写任何表。
- `normalized_github_match_key`：ProjectRepo 的 `normalized_repo_url` 先小写；仅当它是 `github.com/<owner>/<repo>` 形状（正好两段非空路径）才返回比较键。`gitlab.com/...`、带额外路径段、`local:*`、`raw:*`、generic 均不产生候选。0005 的 `normalize_remote_locator` 已把 `git@github.com:owner/repo.git`、`https://github.com/owner/repo(.git)`、大小写、默认端口等归一到 `github.com/owner/repo`；GitHubRepo 侧用 `normalize_remote_locator("https://github.com/{full_name}")` 产生同样比较键。SSH/HTTPS/大小写等差异只是提出同一候选，不能决定身份。
- 对每个 ProjectRepo，`candidates` 是所有比较键相等的**已同步** `github_repos`（按 lower(full_name)、repository_id 排序）；多个候选全部保留，不自动选第一个、不自动合并 Project、不自动写入关系。仅存在于 `github_sync_repositories` 选择行或尚未同步的仓库不在 `github_repos`，因此既不是候选、也不能被 link。
- 已同步的 GitHubRepo 即使之后被移出当前采集范围/停用，仍是已保存的事实，可以继续作为候选/匹配；未同步仓库不行。候选只来自本地已保存的 ProjectRepo locator 与 GitHubRepo URL，不发网络请求。

匹配状态（`ProjectRepoGithubMatch.state`，serde `SCREAMING_SNAKE_CASE`）：

- `UNLINKED`：没有有效已确认的关联且没有 URL 候选。
- `CANDIDATES`：没有确认关联，但 `candidates` 非空——**候选待确认**，不得当作已确认。
- `CONFIRMED`：`provider='github'` 且 `external_repo_id` 能在 `github_repos` 找到；`linked_repo` 是 GitHubRepo 的当前元数据（`repository_id`、`owner_login`、`name`、`full_name`、`html_url`、`private`、`archived`、`last_confirmed_at`）。`candidates` 仍返回所有 URL 匹配项（即使与 linked 不同），供显式改配。
- 异常数据（`provider='github'` 但 external id 在 `github_repos` 不存在、或 `external_repo_id` 非空但 provider 非 github）不会伪造 `linked_repo`，按无确认处理并照常按 URL 给候选；不自动修正数据库。

`ProjectRepoGithubMatch` 字段：`projectRepoId`（`project_repos.id`）、`state`、`linkedRepo`（可空）、`candidates: GitHubRepoMatchInfo[]`。`GitHubRepoMatchInfo` 字段 camelCase：`repositoryId`、`ownerLogin`、`name`、`fullName`、`htmlUrl`、`private`、`archived`、`lastConfirmedAt`。

## 3. 显式确认、改配与解除

`github_matching.rs` 应用服务（Tauri commands 同名）：

1. `list_project_repo_github_matches(project_id)`：只读列出该 Project 每个 ProjectRepo 的 `ProjectRepoGithubMatch`；Project 不存在 → `project-not-found`。
2. `link_project_repo_github_repo(project_id, repo_id, github_repository_id)`：
   - 校验 Project 存在（`project-not-found`）；目标 `github_repository_id` 必须存在于 `github_repos`（`github-repo-not-found`，提示先在 GitHub 页面同步），仅选择行/未同步仓库被拒绝。允许显式 link 任意**已同步** GitHubRepo（不要求它在 URL 候选里），这支持用户修正/改名后选择，不猜测。
   - `ProjectRepository::set_repo_github_link` 在 `BEGIN IMMEDIATE` 事务中要求该 `repo_id` 是此 Project 的 active ProjectRepo（否则 `repo-not-found`）；写 `provider='github'`、`external_repo_id=<github_repository_id>`、`updated_at=now` 并 touch Project `updated_at`；若已是同目标则 no-op（不更新任何时间）。不改 ProjectRepo id/locator，不修改其他 ProjectRepo／GitHubRepo。成功返回 `ProjectRepoGithubMatchesView { project, matches }`；`project` 经既有 `projects::get_project` enrich（保留 `repoCandidates`），`matches` 为重新读取的真实状态。
3. `unlink_project_repo_github_repo(project_id, repo_id)`：
   - 只清匹配：active ProjectRepo 行 `provider='local'`、`external_repo_id=NULL`、`updated_at=now`（实际变化时 touch Project）；若本来未链接则 no-op。ProjectRepo 行保留、不软删除；GitHubRepo 行与历史全部保留；不联网、不改 GitHub；随后按 URL 重新给出候选（可能回到 `CANDIDATES` 或 `UNLINKED`）。返回同样的 `ProjectRepoGithubMatchesView`。
4. 同一 GitHubRepo 可被多个 ProjectRepo／不同 Project link；重新 link 是显式改配（external_repo_id 改为新目标），不新建 ProjectRepo 行。`link` 不会自动猜候选或批量处理。

并发/一致性说明：写入使用 `BEGIN IMMEDIATE`；目标存在性在服务层检查（当前产品没有删除 GitHubRepo 的路径，因此不会产生悬空引用；未来若增加删除路径需把检查放进同一事务或加外键约束）。写后返回的 view 为读取刷新后的状态；不改增发 ActivityEvent。

## 4. 改名／转移与 URL 变化

- 0026 同步到改名／转移后的同一 GitHub 外部 ID 时，`github_repos` 的当前 `owner_login/name/full_name/html_url` 原地更新；`project_repos.external_repo_id` 不变，因此 0027 的 `linked_repo` 自动显示新名字/URL，关系仍是同一个 GitHubRepo 和同一 ProjectRepo，不产生第二个对象或关联。
- 用户修正 ProjectRepo locator（`update_project_repo`）只更新 locator 提示；现行 `update_repo` 保留 provider/external_repo_id，所以匹配不断。若改后的 URL 不再等于 linkedRepo，仍保持 `CONFIRMED` 直到用户显式解除/改配（外部 ID 优先；URL 不是身份）。
- 解除匹配只改变内部 `project_repos.provider/external_repo_id`，不删 GitHubRepo、不删 ProjectRepo、不撤销 GitHub 授权或同步范围；GitHubRepo 的 `github_repos` 行、覆盖/同步历史仍在。

## 5. ProjectDetail 界面（ProjectRepo 卡片内）

`ProjectRepoSection` 复用现有 0005 ProjectRepo 关联/remote 候选流程，在每个 `project.repos` 条目的匹配块中显示（`data-match-state` + 可访问区域）：

- 挂载和 `project.id` 变化时调用 `listProjectRepoGithubMatches`；有 loading/error（`role=alert` + “重试加载 GitHub 匹配”），错误期间不假定“未匹配/已匹配”，原有 ProjectRepo 列表仍可用。既有确认／修正／解除 ProjectRepo 流程后会重新读取匹配；用户显式 link/unlink 成功用返回的 `view.project` 调用 `onProjectUpdated` 并用 `view.matches` 更新 UI。
- **UNLINKED** → 徽章/文案 `未匹配 GitHubRepo`；无确认/解除按钮。
- **CANDIDATES** → `GitHub 候选待确认`；列候选的 fullName、GitHubRepo ID、最近确认时间；每个候选有显式按钮（aria-label 如 `确认匹配 GitHubRepo <fullName>（ID <repositoryId>）`）。多个候选显示“有 N 个候选，请选择正确的一个；不会自动猜测”的 status 文案；加载时绝不自动调用 link。点击仅以 `(project.id, repo.id, candidate.repositoryId)` 调用一次 link；成功后更新 Project/matches 并提示已匹配；失败显示 alert 且保持候选状态。
- **CONFIRMED** → `已匹配 GitHubRepo`；显示 linkedRepo 当前 fullName、GitHubRepo ID，链接到 `/github/<repositoryId>`（GitHubRepo 详情）；“解除 GitHub 匹配”调用一次 unlink，成功后应用返回 view 与提示“ProjectRepo 关联与 GitHubRepo 历史保留”；无候选时变 UNLINKED，有 URL 候选时回到 CANDIDATES。若另有 URL 候选（id 不同），显示“其他候选 / 可改配”及改配按钮（同一 link API），成功后 linked 更新、不新建 ProjectRepo 行。link/unlink 失败显示真实 `errorMessage` alert，保留旧显示。
- 竞态：匹配请求有 generation/mounted 守卫；link/unlink 进行中及 0005 的 ProjectRepo 编辑/确认操作被串行化或共享操作 generation 防护，旧响应不能覆盖新的 ProjectRepo 地址编辑/提示或较新的 link/unlink 状态；如有提交成功但被判定过期的响应，重新读取 Project+matches 以确保已提交变更最终显示。成功后焦点移到更新后的匹配 heading/status，不落回 body。项目切换（含 A→B→A）用捕获的请求 generation 而非仅 id 字符串防护。
- 既有 copy 更新以反映 GitHubRepo 同步/匹配已可用，同时明确匹配动作本身只读写本地 SQLite、不访问网络、不修改 GitHub。其他 0005 界面与按钮保留；无 GitHub 写、Review、远端 Branch、未同步仓库选择或 PAT/token UI；使用共享 `Button`/`StatusBadge`/错误文案与已有样式 tokens，无远程资源/新设计变量。

`api.ts` 类型 `ProjectRepoGithubMatchState`、`GitHubRepoMatchInfo`、`ProjectRepoGithubMatch`、`ProjectRepoGithubMatchesView` 及方法 `listProjectRepoGithubMatches(projectId)`、`linkProjectRepoGithubRepo(projectId, repoId, githubRepositoryId)`、`unlinkProjectRepoGithubRepo(projectId, repoId)` 与 Rust DTO/命令一一对应（camelCase）。Tauri commands 在 `commands.rs` 注册于 `lib.rs`。

## 6. 验证与边界

- Rust `tests/github_matching.rs`（11 测试）：SSH/HTTPS/大小写等 URL 仅产生候选且不自动写关系；多候选需显式选择；只接受 `github_repos` 已同步目标（仅选择行/不存在被拒，错误后无状态变化）；多个 ProjectRepo／Project 可共享同一 GitHubRepo；改名／转移后 linked 显示新身份且同 ID，修正 locator 仍保留匹配、不产生重复对象；unlink 仅清匹配并保留 ProjectRepo/GitHubRepo 行、幂等、可重 link；list 只读且状态/序列化正确；原有 `project_repo_associations.rs` 回归通过。无真实网络。
- 前端 `GitHubRepoMatching.test.tsx`：加载/不自动 link；UNLINKED；单候选确认精确参数与 onProjectUpdated；多候选明确选择；CONFIRMED 链接/解除/返回 view 与历史提示；已确认改配；load error 重试；link failure alert 保留候选；回归旧 ProjectRepo 控件；以及重叠操作/迟到响应的 generation 防护测试。
- **不做**：GitHub 网络调用、修改 remote/Project/GitHub 仓库、Review、远端 Branch、未同步 GitHubRepo 的候选、新数据库表或 migration、ActivityEvent 写入、跨 Project 自动合并。真实人工验收（匹配真实测试仓库、确认改名/转移后行为）属于后续 0035。

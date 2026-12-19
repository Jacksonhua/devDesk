# 从本地 remote 证据确认 ProjectRepo 关联（0005）

0005 在 [0003](projects-0003.md)／[0004](project-path-lifecycle-0004.md) 的 Projects 详情上，把本地 Git 快照中观察到的 remote URL 作为**证据**提出候选，由用户**显式确认**为 ProjectRepo 关联，并可修正地址、解除关联。依据：PRD Projects（remote 段落）、[DATA_MODEL.md](../../DevDesk_Documentation/architecture/DATA_MODEL.md) §2.3／§2.8、[ADR-0015](../../DevDesk_Documentation/adr/0015-observed-remote-association-and-github-identity.md)、[ADR-0012](../../DevDesk_Documentation/adr/0012-project-as-user-curated-workstream.md)。未修改 PRD/ADR。

**非目标（刻意没有实现）**：任何远程同步／远程读取（GitHub API、`gh`、fetch、ls-remote、HTTP、令牌、后台任务、通知）；GitHubRepo 表、GitHub 外部 Repository ID 或 ProjectRepo↔GitHubRepo 匹配（0026／0027，仅保持 schema 兼容）；Project 合并／拆分、路径修复；Task／ActivityEvent／AgentSession；自动确认、自动关联其他 Project、URL 合并 Project；Project／任何数据的物理删除或清空历史。

> 评审修复（round 2）：确认改为携带**精确候选身份** `(locatorKind, normalizedLocator)`，服务端逐字校验且不再重新规范化已规范化 locator（修复显式端口网络 locator 被重新解析成另一个 SCP-like 候选的错误目标写入，以及不同 kind 同一字符串无法独立确认的问题）；`project_repos` 新增 `locator_kind`（0004 迁移在合并前修订，尚无已发布的 v4 数据库）；确认地址清洗加固 protocol-relative／scheme-less／SCP 带 query／fragment 输入；文案与文档如实说明确认／修正／解除会更新关联与所属 Project 的 `updated_at` 时间记录。详见 §6.4。

## 1. 语义模型：证据 ≠ 候选 ≠ 已确认关联 ≠ 外部仓库身份

| 概念 | 来源 | 是否持久化 | 身份／用途 |
|---|---|---|---|
| 本地观察到的 remote URL | 某个 Git ProjectPath 最近一次成功 Git 快照的 `remotes`（`git remote -v` 的只读结果，0003 已清洗凭据） | 是，随既有快照保存 | 仅是「某路径在某时刻观察到的一条 remote」；不是关联 |
| remote 候选 `ProjectRepoCandidate` | 读取详情时由当前有效 ProjectPath 的 Git 快照**即时推导** | **否** | 身份是 **`(locatorKind, normalizedLocator)`** 二元组；只用于展示与候选确认，保留全部证据 |
| ProjectRepo 关联 | 只有用户在某次显式确认弹窗点击确认后才写入 `project_repos` | 是 | 内部 UUID `id` 为主键；`locator_kind` ＋ `normalized_repo_url` 记录用户确认的候选身份；`repo_url` 是用户确认的当前 locator／显示元数据；这些都不是稳定的外部仓库身份 |
| GitHubRepo（未来 0026／0027） | GitHub 只读同步 | 本切片不存在 | 以 GitHub 外部 Repository ID 为稳定身份；本切片没有任何 GitHub 实体、外部 ID 或同步 |

- 观察、刷新、扫描都**不会**创建 ProjectRepo；`Project.repos` 只来自 `project_repos WHERE removed_at IS NULL`。
- `ProjectRepo.provider` 在本切片恒为 `'local'`（来自本地证据的显式确认，尚无经核实的外部提供商身份）；`external_repo_id` 恒为 `NULL`，预留给未来显式 GitHubRepo 匹配写入。用户显式重新确认（复活）或修正本地 locator 时会把 `external_repo_id` 置 NULL（本切片恒 NULL）。**0027 后续：** `provider` 可为 `'github'`、`external_repo_id` 可指向已同步 `github_repos.repository_id`；`update_repo` 保留已确认匹配，解除匹配走显式 unlink，详见 [ProjectRepo ↔ GitHubRepo 匹配和确认（0027）](github-repo-matching-0027.md)。`provider`／`external_repo_id` 不是同步状态；本切片没有同步表、游标、健康或任务。
- URL 不是主键，也不是稳定的外部仓库身份：关联行有独立 UUID；同一 Project 可确认多个 remote 候选（包括规范化字符串相同但 kind 不同的两个候选）；同一规范化地址可由多个 Project 各自确认（各自独立 UUID 行，**没有全局唯一约束**）；没有任何按 URL 合并 Project、移动关联或关联其它 Project 的代码路径。
- 修正只改一条关联的 `locator_kind`／`repo_url`／`normalized_repo_url`／`updated_at`（及所属 Project 的 `updated_at`），保留同一 `id` 与 `created_at`；不改 Project 名称／状态、ProjectPath、快照或任何 Git 配置。确认（新行／复活）、实际修正、实际解除会更新 `projects.updated_at`（见 §4）。

## 2. Schema 与升级（迁移 0004）

新增 `apps/desktop/src-tauri/migrations/0004_project_repo_associations.sql`（SQLx version 4）。**0001／0002／0003 未修改**；只做加法，不新增或改写旧行。该迁移在 0005 合并前随评审修订（尚无发布／合并的 v4 数据库；仅本分支测试使用 v4），修订后仍为单一 0004 迁移。

```sql
CREATE TABLE project_repos (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
    provider TEXT NOT NULL DEFAULT 'local',
    external_repo_id TEXT,                 -- 预留：未来显式 GitHubRepo 外部 ID；本切片恒 NULL
    locator_kind TEXT NOT NULL CHECK (locator_kind IN ('NETWORK', 'LOCAL', 'GENERIC')),
    repo_url TEXT NOT NULL CHECK (length(trim(repo_url)) > 0),
    normalized_repo_url TEXT NOT NULL CHECK (length(trim(normalized_repo_url)) > 0),
    created_at INTEGER NOT NULL,           -- UTC Unix ms：首次确认
    updated_at INTEGER NOT NULL,           -- UTC Unix ms：最近一次实际修正/解除；重复确认不变
    removed_at INTEGER                     -- 软移除；NULL 表示当前有效
);
CREATE INDEX idx_project_repos_active_by_project
    ON project_repos(project_id) WHERE removed_at IS NULL;
CREATE UNIQUE INDEX idx_project_repos_active_locator
    ON project_repos(project_id, locator_kind, normalized_repo_url) WHERE removed_at IS NULL;
```

- 唯一约束只作用于**同一个 Project 内、当前有效**的候选身份 `(locator_kind, normalized_repo_url)`，用于让重复／并发确认幂等地落到同一行。`locator_kind` 必须参与：同一规范化字符串可以合法地属于两个候选族（例如网络 host 恰好叫 `local` 且带端口 → `local:222/foo`，与相对本地路径 `222/foo` → `local:222/foo` 字符串相同但 kind 不同），二者必须能独立确认。它不是全局仓库身份：不同 Project 的同一候选身份各自成行；软移除行不占用键。ADR-0015 禁止的是把 URL 当作主键或稳定外部身份；这里规范化 locator 只是用户已确认关联在同一 Project 内的去重键，身份仍是 UUID，且修正地址不改变行身份。
- 没有为 `project_repos` 增加任何级联删除；`project_id` 为 `ON DELETE RESTRICT`。应用从不物理删除 `project_repos` 行（V1 无 Project 硬删除）。ProjectPath／快照／探针表没有结构修改。
- 未来兼容（0026／0027）：可在后续迁移中新增 `github_repos` 表并给 `project_repos` 追加可空 `github_repo_id`（或以独立关联表）表达显式匹配；本切片的 `id`／`project_id`／`locator_kind`／`created_at`／`removed_at`／`repo_url` 可原样保留，`external_repo_id` 可直接承载经核实的外部 ID。URL 字符串不需要成为任何表的主键或外键。本切片没有添加 GitHub 占位表。
- **升级测试**：`tests/project_repo_associations.rs::version_3_database_upgrades_to_project_repo_schema_and_preserves_existing_data` 用 SQLx 仅迁移到 v3 的旧 migrator 构造真实 v3 数据库，插入探针、ARCHIVED Project、有效／已软移除 ProjectPath、带 remote 的快照；再调用 `initialize_database` 升级并逐字段核对数据、版本 `[1,2,3,4]` 与 schema v4，重新打开后仍保留。旧快照中的 remote 只成为候选，`project_repos` 为空（**不伪造关联**），随后可以用新操作确认。既有 v1→v4、v2→v4 测试同步更新版本断言。

## 3. URL 规范化：规则、显示与限制

纯函数位于 `src-tauri/src/git.rs`（`normalize_remote_locator`、`sanitize_confirmed_locator`，含单元测试），不访问网络、不调用 Git。

### 3.1 规范化 locator（`normalized_locator`／`normalized_repo_url`）

先复用 0003 的 `sanitize_remote_url` 去掉 `scheme://userinfo@` 的 userinfo 以及 query／fragment，再按形式分类：

- **网络形式 → `host[:port]/path`**（`locatorKind = network`）：
  - 接受 SCP 形式 `git@host:path`、`ssh://`、`git://`、`http://`、`https://`（其他带 `scheme://host/path` 形式同网络处理）。
  - 忽略 scheme 与 userinfo；host 统一小写（IDN 不做 punycode 转换）；默认端口省略（http 80、https 443、ssh 22、git 9418），非默认端口保留为 `host:port`；去掉一个尾部 `.git` 与尾部 `/`；路径大小写**保留**。
  - 例：`https://example.com/team/app.git`、`ssh://git@EXAMPLE.com:22/team/app/`、`git@example.com:team/app` 都归为 `example.com/team/app`。
  - **显式端口 vs SCP 路径**：`ssh://git@example.com:2222/team/mirror.git` → `example.com:2222/team/mirror`（网络 key，端口 2222），而 `git@example.com:2222/team/mirror.git` → `example.com/2222/team/mirror`（host `example.com`、路径 `2222/team/mirror`，SCP 没有端口语法）。两者是两个不同的候选，不能互相回写。
  - 这部分与 0003 既有的共享 remote 提示 key 相同；**仍然只作提示**，不合并 Project。
- **本地形式 → `local:<规范化路径>`**（`locatorKind = local`）：`file://` URL 与文件系统路径（绝对／相对、Windows 盘符）做保守路径归一：`\\`→`/`、去尾部 `/` 与一个 `.git`、Windows `file:///C:/...` 与 `C:\\...` 等价（仅在 Windows 上大小写折叠）。不访问该路径、不执行 Git、不当成网络身份。**注意**：网络 host 恰好是 `local` 且带非默认端口时，网络 key 也可能以 `local:` 开头（如 `local:222/foo`），与本地 key `local:222/foo` 字符串相同——所以 `locatorKind` 必须是候选身份的一部分（见 §2）。
- **无法安全归类 → `raw:<已清洗原文>`**（`locatorKind = generic`）：例如没有 path 的 `https://example.com`、不完整的 SCP 形式。仍作为可确认的通用候选保留（不崩溃、不丢弃），但 UI 标注“原始地址”。`local:`／`raw:` 前缀避免常见冲突，但不代替 kind 参与身份。
- 空／纯空白 URL 不产生候选。
- **确认／修正时的地址清洗** `sanitize_confirmed_locator`（只用于 `update_project_repo` 的用户输入；`confirm_project_repo` 不再调用它或规范化）：
  - `scheme://` 形式去掉 userinfo／query／fragment（沿用同一脱敏器，包括 `file://`）。
  - protocol-relative `//[userinfo@]host/path` 去掉 userinfo 与 query／fragment：`//user:token@example.com/team/app.git?access_token=x#y` → `//example.com/team/app.git`。
  - SCP 形式（`user@host:path`，包括疑似 `user:pass@host:path`）去掉 `@` 前的 SSH 用户名部分，保留 `host:path`；scheme-less URL 形状 `user:pass@host/path` 也去掉 userinfo；scheme-less `host/path` / `host:path` 去掉 query／fragment（`example.com/team/app.git?access_token=x#y` → `example.com/team/app.git`）。
  - 明确的本地文件系统路径（Windows 盘符、绝对路径、UNC／含 `\`、显式 `./`／`../`）**按原样保留**，不改写路径且保留 `#`（合法文件名字符）；仅丢弃 `?` 之后的部分（Windows 路径名不允许 `?`，视为 query）。带 `@` 但没有 URL 形状冒号的普通相对路径（如 `docs@v2/repo.git`）不剥离。
  - scheme-less 输入不会被假定为网络 URL：`example.com/team/app.git` 经规范化仍保守地落为 `local:example.com/team/app`（kind local）。
  - 明确限制：这不是 URL 解析器；对不满足上述形状的怪异本地路径可能保留 `?`/`#` 文本；观察快照本身的清洗仍沿用 0003 的 `sanitize_remote_url`（仅 `scheme://` 形式），本切片没有改写已存快照。
  - 确认规范化候选本身时，`repo_url` 就是该规范化 locator（UI 已明确展示），`normalized_repo_url` 与其一致，`locator_kind` 是候选的类别。
- **明确限制**：规范化只是字符串层面的保守等价，不做 percent-decoding、IDN、GitHub owner 重命名、默认分支、大小写不敏感的路径、symlink 或任何可达性验证；**不证明两个地址指向同一远程仓库**。它仅用于：把同一 Project 观察到的等价 URL 形式归为一个候选项、生成候选地址、以及不允许同一 Project 重复确认同一候选身份。证据中保留每条原始（已脱敏）观察 URL 供用户核对。

### 3.2 候选计算（`projects::compute_repo_candidates`）

- 只遍历当前有效 `ProjectPath`（已软移除的路径不参与），且仅 `kind == Git` 且 `snapshot != null`；`NonGit` 根永不产生候选，`snapshot.remotes` 为空（无 remote）就没有候选。
- 每条 `ObservedRemote` 归一后按 `(locatorKind, normalizedLocator)` 分组；同一路径／同一 remote 名／同一观察 URL 的证据去重。等价形式（多个 remote 名、多个路径、别名 URL）合成一个候选，保留**每一条**证据：`projectPathId`、`rootPath`、`remoteName`、`observedUrl`（快照中已脱敏的原文）、`redacted`、`observedAt`（该快照时间）、`pathAvailable`。
- 路径当前 `UNAVAILABLE` 但仍保留上次成功快照时，候选仍可显示／确认，但证据 `pathAvailable=false`，UI 明确标注「上次成功观察 · 路径当前不可访问」；不把它展示为当前事实。读取失败不会删除或修改 ProjectRepo、快照或路径。
- 若某候选的 `(locatorKind, normalizedLocator)` 与本 Project 某个有效 ProjectRepo 的 `(locatorKind, normalized_repo_url)` 完全相同，候选 `confirmed=true`，UI 显示「已确认关联」且不再提供确认按钮（不是全局身份，也不跨 Project 推断；同字符串不同 kind 互不影响）。
- 候选完全不写数据库；`Project.repoCandidates` 是读模型派生字段。

## 4. 应用服务、仓库与 IPC

### 4.1 操作语义

- `confirm_project_repo(database, projectId, locatorKind, normalizedLocator, now) -> ConfirmProjectRepoOutcome { project, repo, created }`
  - 调用方必须传入**精确候选身份** `(locatorKind, normalizedLocator)`（UI 从被点击的候选读取这两个字段）。服务将 `normalizedLocator` **逐字**（仅 trim）与本 Project 当前推导出的候选集合按 kind＋字符串精确匹配；**不会**把它当作原始 URL 再解析／规范化。找不到精确候选 → `repo-candidate-not-found`。空字符串 → `invalid-input`。因此不能凭空确认从未观察到的地址、不能确认另一个 Project 的候选、不能确认另一个 kind 的同字符串候选；原始 URL 文本也不再被接受为确认键（raw URL 只用于修正下拉的输入来源）。
  - 该精确匹配从根上避免：`ssh://git@example.com:2222/team/mirror.git` 的规范化 key `example.com:2222/team/mirror` 若被重新当作 SCP-like 输入会变成 `example.com/2222/team/mirror`（另一个候选 C）并错误确认 C。
  - 用 `(locatorKind, normalizedLocator)` 作为持久化身份：写入／更新该行的 `locator_kind`、`repo_url`（= 该规范化 locator）、`normalized_repo_url`（= 同一字符串）。
  - 在一个 `BEGIN IMMEDIATE` 事务中：已存在同 Project 同 `(locator_kind, normalized_repo_url)` 的**有效**行 → 返回原行且 `created=false`，不改写用户已确认的 `repo_url`、不改 `updated_at`；只存在同候选身份的软移除行 → 在同一 UUID 行上复活（清 `removed_at`、置 `external_repo_id=NULL`、更新 kind／locator／`updated_at`，保留 `created_at`）且 `created=true`；否则插入新 UUID 行且 `created=true`。新行／复活会更新所属 Project 的 `updated_at`。
  - 重复确认同一精确候选身份不产生重复行；并发确认由写事务与部分唯一索引（含 kind）保证恰一行、恰一个 `created=true`。
- `update_project_repo(database, projectId, repoId, locator, now) -> Project`
  - 用户显式修正一条**有效**关联的 locator；可以是观察到的另一条 URL（UI 提供下拉），也可以手动编辑为任意非空地址（这是用户自己的元数据，**不要求新地址是已观察候选**，也不验证可达性）。
  - 保存前做 §3.1 的 `sanitize_confirmed_locator` 与规范化；`update_repo` 写入清洗后的 locator、其规范化字符串以及该规范化结果的 `locator_kind`（本切片清 `external_repo_id=NULL`；**0027 后续改为保留 provider／external_repo_id，解除匹配由显式 unlink 处理**）。同一行 id 与 `created_at` 保留；仅在任一已确认元数据（kind／`repo_url`／`normalized_repo_url`）实际变化时写 `updated_at = now` 并更新 `projects.updated_at`。完全相同的修正是无操作（`updated_at` 不变）。
  - 若新 `(locator_kind, normalized_repo_url)` 与本 Project **另一条有效关联**相同 → `project-repo-exists`，两行均不变（不自动合并）。若与本行自身相同则允许更换 URL 写法（同一行）。
  - 未知／已软移除／属于其他 Project 的 `repoId` → `repo-not-found`（不会泄露或改写其他 Project）；未知 Project → `project-not-found`。
- `remove_project_repo(database, projectId, repoId, now) -> Project`
  - 软移除：`removed_at = now`，`updated_at = now`（仅实际从有效变为移除时）；同时更新所属 Project 的 `updated_at = now`（书签／时间记录）。不删除／不改写其它数据。已移除行再次解除成功且为无操作（不改任何 `updated_at`）。未知 `repoId`／其他 Project 的 → `repo-not-found`，未知 Project → `project-not-found`。
  - 不删除 Project、ProjectPath、快照、其它 ProjectRepo、其他 Project 的数据、探针或未来 Activity 历史；不触碰磁盘或 Git。移除最后一条关联后 Project 仍保留、名称／状态不变。被移除地址若有观察证据，会在候选中重新成为未确认候选；再次确认（相同 kind）复用原行（同一 id、`created_at` 保留，`created=true`）。

### 4.2 读模型与并发

- `ProjectRepository::list_projects` 在既有查询后追加读取全部有效 `project_repos`（按 `created_at, id` 排序）并挂到对应 `Project.repos`；`Project` 的 `repos`／`repo_candidates` 始终存在（空数组而非 null）；`ProjectRepo` 含 `locatorKind`。
- 应用服务在每个返回 `Project` 的边界（`list_projects`／`get_project`／`confirm_candidate`／`refresh_project`／各路径操作／归档／三个 repo 操作）统一调用 `enrich_project` 计算 `repo_candidates`。`scan_directory` 的候选结构未变（仍不持久化、不创建关联）。
- 全部写操作为 `BEGIN IMMEDIATE` 短事务；读取错误只返回结构化错误、旧数据保留。`ProjectError` 仍为固定 camelCase `{ code, message }`，不含路径／URL／原始 stderr／凭据。未新增日志事件（与 0004 的归档／移除等命令一致，不把 URL 或路径写日志）。
- `projects.updated_at` 语义：确认（新建或复活）、实际修正、实际解除、以及既有路径／归档操作都会更新 Project 的 `updated_at` 时间记录；无变化的重复确认／解除不更新。

### 4.3 错误码（新增）

`repo-candidate-not-found`、`repo-not-found`、`project-repo-exists`；`invalid-input` 沿用（空白地址）。其他沿用 `project-not-found`／`database-error` 等。

### 4.4 IPC 与前端 API

- Tauri 命令（`commands.rs`，注册于 `lib.rs`）：`confirm_project_repo(projectId, locatorKind, normalizedLocator)`、`update_project_repo(projectId, repoId, locator)`、`remove_project_repo(projectId, repoId)`。`locatorKind` 是 camelCase 序列化的枚举值 `network`／`local`／`generic`（Rust `RemoteLocatorKind`，DB 存 `NETWORK`／`LOCAL`／`GENERIC`）。
- `src/api.ts`：`ProjectRepo`（新增 `locatorKind`）、`RepoEvidence`、`ProjectRepoCandidate`、`RemoteLocatorKind`、`ConfirmProjectRepoResult`；`Project.repos`／`repoCandidates`；`DesktopApi.confirmProjectRepo(projectId, locatorKind, normalizedLocator)`、`updateProjectRepo(projectId, repoId, locator)`、`removeProjectRepo(projectId, repoId)`（typed invoke 包装）。所有前端测试的 API mock 已同步补齐。

## 5. UI 流程

全部位于 `ProjectDetailPage` 中新增的 `ProjectRepoSection`（`src/pages/ProjectRepoSection.tsx`）与共享 `Modal` 弹窗（`src/pages/ProjectRepoModals.tsx`），复用 `Button`／`StatusBadge`／`Modal`／`SelectField`／`TextField` 与既有 tokens，无新设计系统、无远程资源，唯一 AppShell／导航未变。

- 区块标题 `ProjectRepo 关联`，头部常驻 `远程同步未实现` 徽标与说明：本地 Git 快照 remote 只是观察证据；远程同步（包括 GitHub API）尚未实现，不访问网络、不运行 fetch／ls-remote，也没有后台任务或通知。明确 URL 规范化只分组候选，不是仓库身份，也不合并 Project。
- **已确认的 ProjectRepo 关联**：每行以 `aria-label="已确认 ProjectRepo 关联 <类别标签> <repoUrl>"` 的列表项呈现（含类别以区分同字符串不同 kind 的关联）；显示用户确认的当前地址、规范化地址（与当前地址不同才显示）、`已确认`／`本地确认`／类别徽标、首次确认与最近更新时间、说明（本地显示元数据，不是稳定远程身份／未验证未同步），以及 `修正关联…`／`解除关联…`（aria-label 为 `修正 ProjectRepo 关联：<类别标签> <repoUrl>`／`解除 ProjectRepo 关联：<类别标签> <repoUrl>`）。无关联时明确“尚未确认任何 ProjectRepo 关联。”。已归档 Project 同样可查看、修正、解除（详情页所有操作不依赖 ACTIVE 状态）。
- **remote 候选证据**：每个候选为 `aria-label="remote 候选 <类别标签> <normalizedLocator>"` 的列表项，显示 `候选 · 未确认` 或 `已确认关联`、地址类别（网络地址／本地路径／原始地址）、规范化候选地址、全部证据（`remote <name>`、脱敏后的原始观察 URL、`（已移除 URL 中的凭据）` 若 redacted、来源路径、最后成功观察时间、路径不可用时的 `上次成功观察 · 路径当前不可访问`）。未确认候选提供 `确认关联…`（aria-label `确认 remote 候选 <类别标签> <normalizedLocator>`）；已确认候选不提供重复确认按钮并说明仅按规范化地址＋类别匹配提示。无候选时明确“没有 remote 候选…”（无 remote、无成功观察、非 Git 根都不会产生，不编造）。证据时间使用 `<time dateTime=ISO>` 与本地显示，`data-testid="repo-evidence-observed-at"` 供测试核对。UI 的 React key 为 `kind:locator`，确认时把被点击候选的 `locatorKind` 与 `normalizedLocator` 原样传给 API（不重新规范化）。
- **确认弹窗** `确认 ProjectRepo 关联？`：展示要确认的候选类别徽标、规范化候选地址与全部证据；说明只会创建 DevDesk 内部的 ProjectRepo 关联，不访问／同步／修改任何远程仓库，也不修改 Project 的名称／状态／ProjectPath／Git 配置；只会写入这条关联并更新关联与 Project 的 `updated_at` 时间记录。`确认 ProjectRepo 关联` 前不调用 API。进行中按钮 `正在确认…` 并禁用；成功关闭并显示角色 `status` 通知（新建：`已确认 ProjectRepo 关联。只保存了 DevDesk 内部关联，未访问或同步任何远程仓库。`；幂等重复：`这个 Project 已经确认过相同的规范化地址；未重复创建关联。`），用返回的 `Project` 更新页面（不重新拉取）。失败在弹窗内 `role=alert` 显示固定文案，保留输入与页面数据可重试。
- **修正弹窗** `修正 ProjectRepo 关联`：说明保留 UUID 与创建时间，不修改 Project 的名称／状态／ProjectPath／Git 快照／remote 配置、不访问网络；仅更新这条关联的地址／类别／`updated_at` 与所属 Project 的 `updated_at`（无变化时不更新）。`从已观察到的 remote 地址中选择`（当前所有 Git 快照中的 distinct 原始 URL，含上次成功观察的不可用路径并标注）选中会填入下面的可编辑 `ProjectRepo 当前显示地址` 输入框；可手动改任意地址；保存时后端按 §3.1 清洗与归一。空白输入前端提示 `请输入或选择一个 remote 地址。` 且不调用 API。`保存修正`（进行中 `正在保存…`）；成功关闭并显示通知 `已修正 ProjectRepo 关联。关联 ID 与创建时间保持不变；Project 名称／状态、路径、Git 配置与远程未改动；仅关联地址／类别、关联与 Project 的 updated_at 时间记录按实际变化更新。`，页面用返回的 Project 更新。`project-repo-exists` 等失败留在弹窗 `role=alert` 并保留输入。重开弹窗重置为当前地址。
- **解除弹窗** `解除 ProjectRepo 关联？`：说明只解除这条内部关联，不删除 Project、ProjectPath、Git 快照、其他 ProjectRepo 关联或未来任务／会话／活动历史，不触碰磁盘、Git 配置或远程；只会更新这条关联的解除时间与所属 Project 的 `updated_at` 时间记录；显示地址；说明软移除记录与再次确认会复用原关联。`确认解除关联`（进行中 `正在解除…`）前不调用 API；成功显示 `已解除 ProjectRepo 关联。Project、ProjectPath、快照与其他关联仍保留。`；失败留在弹窗 `role=alert` 并保留所有关联。
- **无障碍与布局**：弹窗都使用共享 `Modal`（`role=dialog`、`aria-modal`、焦点捕获／Tab 循环／Escape 与焦点恢复）；候选与已确认行的 `aria-label` 含类别标签，可在“同规范化字符串不同 kind”时区分；按钮在被操作的地址上有可区分 `aria-label`；状态同时用文字徽标；所有新样式只用现有 tokens（`styles.css` 的 `.project-repo-*` 仅布局）；≤760px 卡片内边距收紧、操作按钮伸展换行。没有只靠颜色或 hover 的操作。

## 6. 测试与 TDD

### 6.1 新增 Rust 集成测试（`src-tauri/tests/project_repo_associations.rs`，12 个真实临时 Git 仓库／子模块）

1. `confirms_multiple_remote_candidates_explicitly_and_dedupes_repeated_confirmation` — 一个路径多个 remote（https、scp、ssh 非默认端口、`file://`）；观察不创建关联；候选分组保留别名证据；确认多个候选；重复确认同一精确候选身份 → 同一行、不重复、不改写 locator／`updated_at`；原始 URL 文本作为确认键被拒绝（`repo-candidate-not-found`）；`repo_url` 即确认的规范化 locator，UUID 形状，`provider=local`、`external_repo_id=NULL`、`locator_kind=network`；路径／快照／`git remote -v` 不变。
2. `same_remote_can_be_confirmed_independently_by_multiple_projects` — A、B 各自确认同一候选身份 → 两个不同 UUID、各自 `project_id`；A 确认不影响 B 的候选／`updated_at`；A 移除不影响 B；A 再确认复活自己的原行；总共仍每 Project 一行。
3. `unlinking_is_soft_non_destructive_and_idempotent` — 删除为软移除（行仍在、`removed_at` 设置、`repo_url`／`created_at` 保留）；Project 名称／状态、3 个 ProjectPath、快照、探针、其他 Project 的关联与路径均不变（Project 的 `updated_at` 依语义推进到解除时刻）；重复解除幂等且不改 `updated_at`；跨 Project／缺失 Project／未知 repo 错误码；候选重新出现为未确认；再确认复活同一 id；全部解除后 Project 仍 ACTIVE 且有路径。
4. `correction_keeps_row_identity_and_never_rewrites_paths_snapshots_or_remotes` — 显式修正到未观察地址；UUID／`created_at` 保留；凭据／query／fragment 被剥离；SCP user 去除；host 大小写保留、非默认端口保留、规范化 host 小写；同 Project 冲突 `project-repo-exists` 两行不变；同一行更换等价 URL 写法允许；完全相同修正无操作；空／未知／跨 Project／缺失 Project 错误；其他 Project 行不变；路径／快照／完整 `.git` 指纹／`git remote -v` 字节不变。
5. `unavailable_paths_remoteless_repos_and_non_git_roots_never_fabricate_or_remove_associations` — 无 remote → 无候选、确认报 `repo-candidate-not-found`、表 0 行；显式 NonGit 根无快照且不产生证据；删除目录后 refresh → UNAVAILABLE、保留快照与 ProjectRepo，候选证据 `pathAvailable=false`、`observed_at` 仍是旧成功观察；不可用期间可修正与解除；只剩 NonGit 路径后无候选；损坏 `.git/config` 的读取失败同样保留关联与快照并标记过期证据。
6. `submodule_remotes_belong_only_to_their_own_registered_path` — 真实 superproject → `libs/sub` → `nested/deep` 嵌套子模块（`.git` 文件布局，`protocol.file.allow=always` 本地 clone）；superproject 候选只有自己的 remote；显式 `add_git_root` 登记 submodule 后只见 submodule 自己的 remote（不见 deep 或 super）；登记 deep 后只见 deep 自己的；确认只产生显式选中的那些 ProjectRepo，nested 不会通过父路径自动确认。
7. `concurrent_confirmation_and_unlink_are_idempotent` — `tokio::join!` 并发确认同一精确候选身份恰一个 `created=true`、同 UUID、一行；再次并发解除均 Ok，仍只有一行被软移除、其他关联与路径不动。
8. `schema_adds_only_project_repos_with_per_project_dedupe_and_restrict_fk` — 表集合恰为既有 + `project_repos`（没有 GitHubRepo／Task／Activity／AgentSession／通知）；列集合精确核对（含 `locator_kind`）；FK→projects `ON DELETE RESTRICT`；`idx_project_repos_active_locator` 为 `UNIQUE ... (project_id, locator_kind, normalized_repo_url) WHERE removed_at IS NULL`；迁移版本 4；外键开启、WAL。
9. `version_3_database_upgrades_to_project_repo_schema_and_preserves_existing_data` — 真实 v3→v4：保留探针、ARCHIVED Project、路径、可用性与时间、快照 remotes、软移除路径行；候选仅从旧快照派生且未确认；无自动关联；升级后旧数据可确认；重新打开仍为 v4 且数据在。
10. `confirming_an_explicit_port_candidate_never_targets_the_lookalike_scp_candidate`（round 2 回归）— 同一仓库同时观察 `ssh://git@example.com:2222/team/mirror.git`（候选 A：`example.com:2222/team/mirror`）与 `git@example.com:2222/team/mirror.git`（候选 C：`example.com/2222/team/mirror`）；确认 `(Network, A)` 写入且仅写入 A（`repo_url == normalized_repo_url == example.com:2222/team/mirror`，A confirmed、C 仍未确认，1 行）；同字符串但错误 kind → `repo-candidate-not-found` 不写；确认 `(Network, C)` 得到独立第二行，两行 locator 与规范化各自一致；重复 A 返回 A 的行、不重复。
11. `same_normalized_locator_string_in_different_kinds_are_independent_candidates`（round 2 回归）— 同一仓库观察 `ssh://git@local:222/foo.git`（Network key `local:222/foo`）与相对本地路径 remote `222/foo`（Local key `local:222/foo`）；候选仍为 2 个（kind 不同）；确认 `(Network, local:222/foo)` 只确认网络候选，本地候选仍未确认；再确认 `(Local, local:222/foo)` 得到独立第二 UUID 行（唯一索引含 kind）；重复 Network 返回 Network 行；未知 kind `Generic` 被拒绝；把 Local 行修正到新网络地址会更新其 kind 为 Network，另一 Network 行与共享字符串候选状态不受影响。
12. `correcting_with_scheme_less_or_protocol_relative_input_strips_credentials_queries_and_fragments`（round 2 回归）— 经 `update_project_repo` 输入 `//user:secret-token@example.com/team/proto.git?access_token=leak#frag`、`example.com/team/plain.git?access_token=leak#frag`、`git@example.com:team/scp.git?token=leak#frag`；返回 DTO 与 SQLite 原始行均不含 token／userinfo／query／fragment，locator_kind 分别 Local／Local（scheme-less 保守归为本地 key）／Network；路径／快照不变。
- lib 单元测试新增 3 个（共 12 个）：网络形式等价与差异（含默认／非默认端口、host 大小写、路径大小写、凭据不出现在 key），本地／`file://`／相对路径／generic／空 URL，确认地址清洗（scheme userinfo/query/fragment、SCP user、Windows 路径保留；round 2 扩展 protocol-relative／scheme-less／SCP 带 query／fragment、本地 `#` 保留、`?` 丢弃、`file://`、`docs@v2/repo.git` 保留）。
- 既有测试更新（仅版本／表集合与状态断言、确认键契约收紧后对应更新，不删除有意义断言）：`tests/database.rs`、`diagnostics.rs`、`projects.rs`、`project_path_lifecycle.rs` 迁移版本改 4、数量 4；0003 的「共享 remote 不自动关联」测试把「`project_repos` 表不存在」改为「共享 remote 的两 Project 都没有自动产生行、候选未确认」；0004 schema 表集合加入 `project_repos`；0005 旧测试中「以等价原始 URL 再确认」的断言改为「以精确候选身份再次确认幂等」＋「原始 URL 作为确认键被拒绝」，并保留原「不重写已确认 locator」断言。

### 6.2 新增前端 Vitest 流程（`src/Projects.test.tsx`，11 个）

1. 观察证据与已确认关联分离；同步未实现；确认前无 API；弹窗显示候选与全部证据；pending；成功后已确认行与徽标、候选变已确认、证据保留、不重新拉取；确认按钮消失。
2. 多个 remote 候选；已确认候选无按钮并显示“已确认关联”；确认第二个候选后两条关联都在。
3. 幂等重复确认 `created=false` 显示“未重复创建关联”且仍只有一条关联。
4. 确认失败在弹窗 `role=alert` 保留并重试成功。
5. 修正弹窗：当前地址预填、观察 URL 下拉含所有 distinct 原始地址、选择填入输入框、可手动编辑、调用 `updateProjectRepo(projectId, repoId, locator)`、返回后同一行新地址／其他关联不变／候选 confirmed 更新；空白输入前端校验不调用 API。
6. `project-repo-exists` 修正冲突在弹窗内显示并保留输入和原关联。
7. 已归档 Project 仍可解除：取消不调用 API；显式确认 → pending → 成功只移除选中关联、另一条与路径仍在、候选重新未确认。
8. 解除失败保留弹窗与全部关联。
9. 不可用路径的候选证据显示「上次成功观察 · 路径当前不可访问」、redaction 说明、旧观察时间（`<time datetime>`），仍可显式确认。
10. 仅 NonGit 根：无候选、无确认按钮、无编造关联；显示空状态文案。
11. **round 2 回归**：同一 Project 含 4 个易混淆候选——显式端口 ssh 候选 A（`example.com:2222/team/mirror`）与 SCP 候选 C（`example.com/2222/team/mirror`），以及共享同一规范化字符串 `local:222/foo` 的 Network／Local 两个候选。按类别标签找到并点击 A 的确认按钮，弹窗显示“网络地址”徽标，点击确认后断言 `confirmProjectRepo` 恰以 `('project-collide', 'network', 'example.com:2222/team/mirror')` 调用（绝不是 C 的 locator）；A 变为已确认、C 仍可确认。再点击 `本地路径 local:222/foo` 的按钮，断言调用 `('project-collide', 'local', 'local:222/foo')`；只确认 Local 候选，同字符串的 Network 候选仍有自己的确认按钮，C 仍未受影响。
- 既有 `Projects.test.tsx` 的 0003 详情断言因新证据区会在页面重复显示原始 remote URL／`origin` 而改用 `getAllByText(...).length > 0`（保留原意）；路径卡片的说明文案更新为“不会自动创建 ProjectRepo 关联……可在下方显式确认候选”。`App.test.tsx`、`App.navigation.test.tsx`、`StartupRecovery.test.tsx` 的 `DesktopApi` mock 补齐 3 个新方法。前端共 77 个测试（66 基线 + 11 新增）。

### 6.3 TDD 红→绿证据（首轮）

- 红（Rust）：先只加 `tests/project_repo_associations.rs` 再运行 `cargo test ... --test project_repo_associations --no-run` → `could not compile ... due to 40 previous errors`（`unresolved imports ProjectRepoCandidate / RemoteLocatorKind / confirm_project_repo / ...`、`no field repos / repo_candidates on Project`、`no method confirm_project_repo` 等）。日志副本：`C:\Users\asd11\AppData\Local\Temp\devdesk-sdd-0005\tdd-red-rust.txt`。
- 红（前端）：先加 10 个 Vitest 流程（并同步把旧详情用例的重复文本断言改为 `getAllByText`、把其说明文案断言改为新文案）再运行 `pnpm --dir apps/desktop exec vitest run src/Projects.test.tsx` → `Test Files 1 failed (1) / Tests 11 failed | 27 passed (38)`：10 个新 `it` 全部失败（如找不到 `region` 名为 “ProjectRepo 关联”）＋ 1 个既有详情用例因新文案断言先于 UI 改动而失败。日志副本：`tdd-red-frontend.txt` 同目录。
- 绿：实现迁移／domain／规范化／仓库／服务／IPC／api 类型／Section 与三个弹窗／样式后，逐层运行测试至全部通过。

### 6.4 round 2 评审修复的 TDD 证据

- 红（Rust）：先加入两个候选身份回归测试（并保留旧夹具通过 helper 调用精确身份 API），运行 `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --test project_repo_associations --no-run` → 编译失败：`this function takes 4 arguments but 5 arguments were supplied`（`confirm_project_repo` 新签名尚未实现）、`no field locator_kind on type ProjectRepo` 等。日志：`round2-red-rust.txt`。
- 绿（Rust）：实现 `locator_kind` 迁移列／唯一索引、`ProjectRepo.locator_kind`、仓库按 `(locator_kind, normalized_repo_url)` 的查找／插入／修正／冲突判断、service 按精确候选身份逐字匹配（不重新规范化）、命令参数 `(locatorKind, normalizedLocator)`、清洗加固后，`project_repo_associations` 12 个测试全部通过；随后全量 Rust 通过（见 §7）。
- 前端：更新类型／API 签名（`confirmProjectRepo(projectId, locatorKind, normalizedLocator)`）、按钮与列表项的类别化可访问名称、弹窗类别徽标、错误／成功文案；新增第 11 个回归流程；`Projects.test.tsx` 39 个通过，随后全量前端 77 个通过。

## 7. 验证命令与结果（round 2 修复后实际运行）

```powershell
pnpm --dir apps/desktop test       # 6 files / 77 tests passed
pnpm --dir apps/desktop build      # tsc --noEmit + vite build passed
$env:CARGO_TARGET_DIR='C:\Users\asd11\AppData\Local\Temp\devdesk-sdd-0002\cargo-target-0002'
$env:CARGO_PROFILE_DEV_DEBUG='0'
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml     # 76 tests passed
cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml --check
cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings
```

- Rust 76 = lib 单元 12 + `database` 6 + `diagnostics` 6 + `dialog_permission` 1 + `installer_config` 3 + `logging` 10 + `project_path_lifecycle` 12 + `project_repo_associations` 12 + `projects` 14（基线 61 + 15 新增）。
- 全部夹具位于 `tempfile::tempdir()` 的临时目录；没有启动 Tauri／WebView2 应用、没有接触真实共享 AppData、没有访问真实用户仓库（除测试临时目录）、没有网络调用。
- 真实 Tauri/WebView2 窗口验收按任务约定由控制器在合并后执行；本切片只提供自动化、构建与格式／lint 证据。最终命令输出日志：`final2-*.txt`（同目录）。

## 8. 已知限制与注意

- 规范化是保守的字符串归一，不保证同一远程仓库的不同地址（例如不同 host 别名、企业别名、percent-encoding、IDN、GitHub 改名／转移）会被识别为同一候选；反之规范化相等只表示字符串等价，不是仓库身份。按 `(locatorKind, normalizedLocator)` 相同的候选在同一 Project 内只会有一次有效确认（软移除后可复活）；同字符串不同 kind 是独立候选；不同字符串不能在同一 Project 内合并为同一关联（需要移除／修正其一）。
- 候选仅来自每个 Git ProjectPath 自身的工作树 remote 快照；superproject 不读取子模块的 remote；子模块只有在显式登记为自己的 Git ProjectPath 后，才以自己的快照提供候选。普通文件夹／NonGit 根永不产生候选。没有新增递归子模块扫描或网络读取。
- 确认只接受此 Project 当前或最近一次成功快照中观察到的**精确候选身份** `(locatorKind, normalizedLocator)`（不重新规范化、不接受 raw URL 文本作为确认键）；修正（`update_project_repo`）允许用户手动输入任意地址——这是用户确认的显示元数据，未验证可达性，也不代表远程身份；其类别由新地址规范化结果决定。若用户把关联修正到未观察地址，原证据候选会显示为未确认并仍可被再次确认（合法，因为一个 Project 可有多个关联）。
- 软移除保留行；V1 没有物理清除或清空历史的 IPC／UI。`updated_at` 在无变化的重复确认／解除时保持不变；确认（新建／复活）、实际修正、实际解除会更新关联与所属 Project 的 `updated_at`（仅时间记录，不改变 Project 名称／状态／路径）。
- 确认地址清洗覆盖 `scheme://`、protocol-relative `//`、SCP-like、scheme-less URL 形状以及显式本地路径的 `?` 尾巴；明确的本地路径（盘符／绝对／UNC／`./`／`../`）按原样保存并保留 `#`。极度怪异的非标准字符串（无 URL 形状的 `@` 用户信息等）可能被当作本地路径保留；观察快照的既有 0003 清洗（仅 `scheme://`）没有被重写，本切片没有改动已存快照。
- 路径当前不可访问时的候选证据标注为上次成功观察；如果路径从未成功观察则没有快照、没有候选。候选的 observed time 是该路径最后一次成功快照时间，不是本次读取时间。
- `provider` 目前只有 `'local'`；`external_repo_id` 未使用（NULL）。没有 GitHubRepo 同步、外部 ID 匹配、令牌、远程访问或后台任务；0026／0027 的完整能力仍需各自实现。
- 旧快照（v3 升级）中的 remote 仍只作为候选；`project_repos` 升级初始为空。没有修改／重写 0001–0003 迁移或改旧数据；0004 迁移在合并前随 round 2 修订加入 `locator_kind` 与含 kind 的唯一索引（分支尚无已发布／合并的 v4 数据库）。
- UI 仅通过既有 `Project` 读模型获得 `repoCandidates`；`listProjects` 也会计算候选（同一纯函数），列表页不使用。
- 真实 AppData 中若已有旧数据，升级只加表、不改旧行；但本任务从未对真实 AppData 执行启动或迁移（控制器负责最终真机验证）。

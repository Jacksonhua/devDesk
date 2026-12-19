# ProjectPath 身份、共享根、可用性与归档（0004）

0004 在 [0003](projects-0003.md) 的扫描／候选／确认基础上，实现 ProjectPath 的完整生命周期：规范化真实身份与按 Project 去重、显式共享已登记根、Git worktree 顶层与非 Git 根、可访问性观察、归档／恢复，以及非破坏性的移除关联。依据：PRD Projects、[DATA_MODEL.md](../../DevDesk_Documentation/architecture/DATA_MODEL.md) §2.1–2.3、[ADR-0013](../../DevDesk_Documentation/adr/0013-non-destructive-project-merge.md)、[ADR-0014](../../DevDesk_Documentation/adr/0014-canonical-project-paths-and-availability.md)、[ADR-0015](../../DevDesk_Documentation/adr/0015-observed-remote-association-and-github-identity.md)。未修改 PRD/ADR。

> **0005 后续：** ProjectRepo 的用户确认关联（从本地 remote 证据提出候选）已由 0005 实现，见 [project-repo-association-0005.md](project-repo-association-0005.md)。ProjectPath 模型、迁移 0003 与 0004 的语义未变；0005 新增迁移 0004 与 ProjectRepo 操作。远程同步仍未实现。

**非目标（刻意没有实现）**：Project 合并／拆分及别名（ADR-0013 的合并/拆分流程属于 0014，本切片只遵守其非破坏性约束）；ProjectRepo 用户关联与 remote 同步（0005）；Task、ActivityEvent、AgentSession、GitHub 采集、通知、自动更新、云或分析；未来实体的占位表；任何 Project／Task／ActivityEvent 的物理删除、级联删除或清空历史入口；自动保留期清理；路径修复 UI（重新确认一致路径即可，不自动改写已确认根）。

## 1. 语义模型

### 1.1 身份与去重

- ProjectPath 身份仍是 `canonical_fs_path`（`fs::canonicalize` 解析 symlink／junction 与真实大小写，并去掉 Windows `\\?\` 前缀）后的规范化根路径；`canonical_path_hash` 是统一 `/`、Windows 小写后的 SHA-256。**不是字符串比较**。
- 数据库唯一约束仍是 `UNIQUE(project_id, canonical_path_hash)`（0002 原有）；**没有全局路径唯一索引**。规范化相同的根在同一 Project 内只会有一条有效关联；另一个 Project 可以显式登记相同根，各自拥有独立的 ProjectPath 行、快照和主路径状态。
- 同一 Project 重复添加（大小写、junction／symlink 别名、同一根的另一次点击）是幂等的：不新增行，只刷新该关联的最新观察。没有自动共享、没有按共同 Git 目录或相同 remote 合并 Project；remote 仍只是观察证据。
- 扫描发现到已确认根时不再作为候选：`already_confirmed` 现在列出**每个**共享该根的 Project（按 `(projectId, hash)` 去重），共享根不会再被提议成新候选。取消全部有效关联的根可被重新发现；重新确认会创建新 Project（已软移除的行不会充当全局去重键）。

### 1.2 路径种类

`ProjectPath.kind`（数据库 `path_kind`）是确认语义，不是猜测：

| kind | 含义 | 证据 |
|---|---|---|
| `git`（`GIT`） | 真实 Git 工作副本的**工作树顶层**（`git rev-parse --show-toplevel` 的真实路径）；每个 linked worktree 是独立根 | 只读 Git 观察快照（分支／HEAD、工作区、最近提交、remotes） |
| `nonGit`（`NON_GIT`） | 用户**明确确认**的独立目录本身 | 只有存在性／可访问性；`snapshot` 永远为 `null`，不显示也不编造分支、提交、remote |

- 扫描只发现 Git 工作副本，**从不**把非 Git 目录提议为候选（0003 的发现规则不变）。
- Git 根添加操作（`add_git_root`）总是解析到真实顶层：传入 monorepo 子目录或任意子目录会落到其工作树顶层，因此不会产生一个新 ProjectPath；linked worktree 有不同顶层与不同 hash，不会被折叠进主工作树。
- 非 Git 根添加操作（`add_non_git_root`）先 canonicalize，再只读探测该目录是否位于任何 Git 工作副本内（`probe_git_worktree`）。Git 明确回答“not a git repository”才允许；位于任何工作树内（包括 monorepo 子目录）返回 `git-worktree-root-required`；Git 不可用／超时／不安全仓库等返回结构化错误而不是猜测。被明确确认的非 Git 根可以是另一个非 Git 根的子目录（没有 Git 顶层可推测，用户确认的目录本身就是根）。
- `GIT` 行若曾被旧版本写入过快照，读模型也只对 `GIT` 暴露快照；把行改成 `NON_GIT` 时旧快照行原样保留（历史不删）但不再展示。

### 1.3 可用性（可访问性观察）与归档意图独立

- `projects.status`（`ACTIVE`／`ARCHIVED`）只表达用户意图；`project_paths.availability_state`（`AVAILABLE`／`UNAVAILABLE`）＋ `availability_reason_code/message` 是独立观察状态。
- 扫描范围内、或手动“刷新观察”时按 kind 重新验证：
  - Git：只读 `observe_worktree`；失败记录 `worktree-unavailable`、`not-a-worktree`、`git-timeout` 等既有原因；可读但顶层 hash 不同记录 `worktree-root-changed`，不改写已确认根。
  - 非 Git：只用文件系统元数据／canonicalize；不存在或不可访问记录 `path-unavailable`，路径被非目录替换记录 `path-not-a-directory`，真实身份变化记录 `path-identity-changed`。
- 失败只更新 availability、原因与 `last_scanned_at`；保留上次成功快照与 `last_verified_at`，**不删除** Project／ProjectPath／快照，**不修改** `projects.status`（不自动归档、不自动恢复归档）。下次成功验证把 availability 恢复为 `AVAILABLE` 并刷新时间／快照；归档状态保持原样。缺失的目录不会被自动改写路径。
- 显式共享一个当前不可访问的已登记根仍会为目标 Project 建立关联，记录为 `UNAVAILABLE`、无新快照、`last_verified_at = null`，待其下次成功验证恢复；源关联不被改写。

### 1.4 归档／恢复

- `set_project_archived(projectId, archived)` 只切换 `projects.status` 并在真正变化时更新 `updated_at`；重复同值调用是无操作（不改 `updated_at`）。不读取 Git、不验证路径、不改 availability、不改快照、不删任何行。
- 默认 `/projects` 列表只显示 `ACTIVE`；`显示项目` 筛选提供 `活跃项目`／`已归档`／`全部` 并带真实计数。已归档卡片显示“已归档”和“已归档项目默认隐藏；打开详情可恢复”，仍可进入详情查看全部路径、观察与时间，并在详情归档／恢复（每次都需要显式确认）。归档数据完整保留；Project 不会因目录缺失自动归档。
- `listProjects()` 仍返回全部 Project（含归档，带 `status`）；默认可见性过滤是页面职责，避免把归档数据当作不存在。

### 1.5 移除关联、主路径与复活（软移除）

- `remove_project_path(projectId, pathId)` 是**软移除**：`project_paths.removed_at = now`、`is_primary = 0`。行、快照行、`created_at` 与历史全部保留；不删除 Project，不改 `projects.status`，不触碰文件系统或 Git。读模型（`list_projects`／`get_project`）不返回 `removed_at IS NOT NULL` 的关联。
- 为什么软移除：V1 不提供 Project 级历史物理清除；未来的 Task／Session／Activity 可能引用 ProjectPath，快照也是历史证据。保留行让引用可解析、让同一 `(project, root)` 的再添加在原行上复活而不是产生重复身份，也避免触发 0002 中 `project_path_git_snapshots ... ON DELETE CASCADE` 的删除语义。没有新增或修改任何外键级联约束，应用代码从不物理删除 `project_paths`。
- **主路径**：每个至少有一条有效关联的 Project 恰好有一条 `is_primary`。规则：
  - 首条有效关联（包括 Project 暂时没有有效路径时新添加／复活的第一条）成为主路径；其余新增／复活的关联为非主。
  - 移除非主路径不影响主路径；移除主路径且仍有其它有效关联时，同一 `BEGIN IMMEDIATE` 事务把**最早登记**（`created_at` 最小、`id` 次之）的有效关联提升为主路径。
  - 移除**最后一个**路径是允许的：Project 保留，`ACTIVE`／`ARCHIVED` 不变，只是暂时没有有效关联（详情显示“这个 Project 暂无关联路径”和添加／共享入口）。
  - 部分唯一索引 `idx_project_paths_one_primary`（`WHERE is_primary = 1 AND removed_at IS NULL`）在数据库层守护“至多一条主路径”。
- **复活**：再次向同一 Project 添加／共享同一规范化根时，如果存在 `removed_at` 行，在同一行上清除 `removed_at`、刷新 kind／观察／可用性并按上面规则确定主路径（`result.added = true`），不插入重复行、不改变 `created_at`。保留的旧快照在成功重新观察时被刷新；复活时若观察失败（仅共享可能）旧快照仍作为上次成功观察保留，availability 标为 `UNAVAILABLE`。对已经有效的重复添加返回 `added = false` 并刷新观察。
- 移除不存在的 Project → `project-not-found`；路径不存在、不属于该 Project 或从未存在 → `path-not-found`；已经是软移除状态再移除是无操作（不改 `updated_at`）。

### 1.6 并发与事务

所有写操作（confirm、add／share、remove、archive）在 `BEGIN IMMEDIATE` 事务内序列化并一次提交：重复／并发的确认、同 Project 添加同根、同目标共享同路径都只产生一份有效关联；并发移除同一路径幂等；并发归档保持终态。路径观察（Git 只读调用）发生在事务之前；写事务保持短小。

## 2. Schema 与迁移

新增 `apps/desktop/src-tauri/migrations/0003_project_path_lifecycle.sql`（SQLx version 3）。**0001、0002 未修改**；升级只做加法：

```sql
ALTER TABLE project_paths ADD COLUMN path_kind TEXT NOT NULL DEFAULT 'GIT'
    CHECK (path_kind IN ('GIT', 'NON_GIT'));
ALTER TABLE project_paths ADD COLUMN removed_at INTEGER;
CREATE INDEX idx_project_paths_active_by_project
    ON project_paths(project_id) WHERE removed_at IS NULL;
CREATE UNIQUE INDEX idx_project_paths_one_primary
    ON project_paths(project_id) WHERE is_primary = 1 AND removed_at IS NULL;
```

- 0002 的既有 `projects`、`project_paths`（含唯一约束）、`project_path_git_snapshots` 及 `persistence_checks` 全部原样保留：旧 Project 的 `status=ARCHIVED`、路径、可用性、时间戳、快照和探针在 v1→v3、v2→v3 升级后逐字段保留；旧 `project_paths` 行默认 `path_kind='GIT'`、`removed_at IS NULL`。
- 不新增任何表。`PRAGMA foreign_keys=ON` 与 WAL 不变。
- 升级测试（`tests/project_path_lifecycle.rs`）用 SQLx 仅迁移到 v2 的旧 migrator 构造真实 v2 数据库，插入探针、ARCHIVED Project、路径与快照，再调用 `initialize_database` 升级并核对全部字段、新列默认值、`_sqlx_migrations` 版本 `[1,2,3]`、重新打开后的版本，以及升级后的数据可被归档／移除等新操作处理。`tests/database.rs`、`tests/diagnostics.rs`、`tests/projects.rs` 的版本断言更新为 3。

## 3. 应用服务、仓库、IPC 命令

- `git.rs`：新增只读 `probe_git_worktree(path) -> Result<Option<PathBuf>, ProjectError>`（仅 `rev-parse --show-toplevel`）；`observe_worktree` 复用它并保持原有只读参数／环境（`--no-optional-locks --no-pager`、禁用 fsmonitor／untracked cache／auto-gc／maintenance、`GIT_OPTIONAL_LOCKS=0` 等）。不新增任何写型 Git 调用。
- `domain.rs`：`ProjectPathKind { Git, NonGit }`；`ProjectPath.kind`（camelCase `kind: "git" | "nonGit"`）。
- `project_repository.rs`：`add_or_update_path`（新增／刷新／复活 + 主路径规则 + 事务）、`remove_path`（软移除 + 主路径提升）、`set_project_status`、`record_path_validation_success`；`list_projects` 只读取有效关联；`map_path_row` 对 `NonGit` 永不输出快照；`confirm_project` 只按**有效**关联幂等。全部 SQL 参数化。
- `projects.rs`：既有 `list_projects`／`get_project`／`scan_directory`／`confirm_candidate`／`refresh_project` 保留原有契约（0003 行为与测试保持），新增：
  - `set_project_archived(database, project_id, archived, now) -> Project`
  - `add_git_root(database, project_id, root_path, now) -> AddProjectPathOutcome { project, added }`
  - `add_non_git_root(database, project_id, root_path, now) -> AddProjectPathOutcome`
  - `share_registered_path(database, source_path_id, target_project_id, now) -> AddProjectPathOutcome`
  - `remove_project_path(database, project_id, path_id, now) -> Project`
- Tauri 命令（`commands.rs`，注册于 `lib.rs`）：`set_project_archived(project_id, archived)`、`add_git_project_root(project_id, root_path)`、`add_non_git_project_root(project_id, root_path)`、`share_project_path(path_id, target_project_id)`、`remove_project_path(project_id, path_id)`。错误仍是固定文案的 `ProjectError { code, message }`，不含本地路径、原始 Git stderr 或凭据。新错误码：`path-not-found`、`path-unavailable`、`path-not-a-directory`、`git-worktree-root-required`、`path-identity-changed`（Git 顶层变化沿用 `worktree-root-changed`）。
- 前端 `api.ts`：`ProjectPath.kind`、`AddProjectPathResult`，以及 `setProjectArchived`、`addGitRootToProject`、`addNonGitRootToProject`、`shareProjectPath`、`removeProjectPath` 的类型化 invoke 包装；`pickProjectDirectory(title?)` 增加可选选择器标题（扫描仍用默认标题，添加路径弹窗传“选择要添加的目录”）。

## 4. UI 流程

- **列表筛选**：`/projects` “已确认项目”区域新增 `显示项目`（`SelectField`，`活跃项目（N）`／`已归档（N）`／`全部（N）`），默认 `active`；说明默认仅显示活跃，归档完整保留可查看并恢复。只有归档项目时活跃筛选显示“还没有活跃的 Project”而不是空库；归档筛选为空时也如实说明。卡片显示 kind（`Git 工作树`／`非 Git 根`）、可访问性与真实摘要；非 Git 路径显示“非 Git 根目录 · 无 Git 观察”；归档卡片显示“已归档”徽标和“已归档项目默认隐藏；打开详情可恢复”。
- **详情页归档／恢复**：头部 `归档 Project`／`恢复为活跃 Project` 打开共享 `Modal` 确认，说明只改默认列表可见性、不删除、不修改可访问性；进行中显示“正在归档…／正在恢复…”并禁用按钮与取消；失败在弹窗内 `role=alert` 显示错误并保留弹窗、原状态和已加载数据，可重试。成功后显示“已确认 · ARCHIVED／ACTIVE”徽标、归档说明与真实通知，路径、快照、时间仍可见。
- **详情页管理路径**：`管理路径` 面板提供 `添加路径…` 与 `共享已登记的路径…`。
  - `添加路径` 弹窗：`路径类型` 选择 `Git 工作副本（登记工作树顶层）` 或 `非 Git 根（当前目录本身作为根）`，说明随选择切换（Git：解析 `--show-toplevel`、monorepo 子目录仍归顶层、linked worktree 独立；非 Git：只明确确认该目录本身、不读取不编造分支／提交／remote、位于 Git 工作副本内会被拒绝）；`目录路径` 输入、`选择目录`（原生选择器只回填，不提交；标题“选择要添加的目录”）、确认按钮文案为 `确认添加 Git 根`／`确认添加非 Git 根`（进行中 `正在添加…`）；空输入前端校验“请输入要添加的目录路径。”；错误（含 `git-worktree-root-required`）在弹窗内 `role=alert` 显示并保留输入；成功后关闭并通知 `已添加并确认路径（Git 根／非 Git 根）。…`；若根已属于该 Project（例如 monorepo 子目录解析到既有顶层）返回 `added=false` 提示“未重复添加；已更新观察”。弹窗明确“只编辑 DevDesk 的 Project 元数据，不会修改目录、Git 仓库或其他外部数据”。
  - `共享已登记的路径` 弹窗：打开时才通过 `listProjects()` 读取其他 Project 的有效路径（加载／错误重试／空状态使用 `StatePanel`，不调用假数据）；下拉项显示根路径、来源 Project 名称、kind 及来源是否已归档；必须先选择（未选择时确认按钮禁用），选中后显示根、来源、类型、当前可访问性；`确认共享到此 Project` 调用 `shareProjectPath(sourcePathId, thisProjectId)`；成功通知“已把已登记的路径共享到 Project「…」。”或“已经登记了这个根路径，未重复添加。”。不会列出当前 Project 自己的路径，不会提供“全部共享”或自动关联。
- **路径卡片**：显示 kind 徽标（`Git 工作树`／`非 Git 根`）、`主路径` 徽标（仅主路径）、可访问性徽标；非 Git 卡片渲染“这是一个非 Git 根目录：DevDesk 只验证它是否存在并可访问，不读取、不显示也不编造分支、提交或 remote。”，不渲染分支／提交／remote／空 Git 观察面板；Git 卡片保持 0003 的真实证据与不可访问旧快照说明。每张卡片有 `移除关联…` 按钮（`aria-label` 为 `移除 <rootPath> 的关联`，多个路径时可区分）。
  - `移除 ProjectPath 关联？` 确认弹窗：说明只解除关联、不删除 Project／其他路径／快照／未来任务会话活动历史、不触碰磁盘或 Git；显示根路径；主路径且还有其它路径时说明会提升最早登记的剩余路径；是最后一个路径时说明 Project 仍保留、状态不变、暂时没有关联路径。确认按钮 `确认移除关联`（进行中 `正在移除…`）；失败留在弹窗显示 `role=alert` 并保留数据可重试；成功后关闭并通知“已移除 ProjectPath 关联。Project、其他路径与已有记录仍保留。”，列表即时反映返回的 Project。
  - 所有路径都移除后，详情显示 `StatePanel` “这个 Project 暂无关联路径”和添加／共享入口；Project 保持 ACTIVE／ARCHIVED 徽标。
- **无障碍与布局**：沿用 `ui.tsx`／`ui.css` 的共享 `Button`、`Modal`、`SelectField`、`TextField`、`StatePanel`、`StatusBadge` 与 tokens，无新设计系统、无远程资源。`Modal` 补强键盘焦点：打开时记录打开前焦点并聚焦弹窗内首个可聚焦控件（关闭按钮），Tab／Shift+Tab 在弹窗内循环，Escape／关闭后把焦点还给打开者（仅当仍存在）；`role=dialog`、`aria-modal`、`aria-labelledby` 保持。弹窗调用方在请求进行中阻止关闭。≤760px 列表筛选占满宽度、弹窗操作与路径操作按钮换行、添加路径的路径字段／选择按钮纵向堆叠，弹窗内边距收紧；`ui-modal-actions` 在窄屏按钮伸展；提供 `:focus-visible` 轮廓与错误／状态文字。

## 5. 只读与隐私边界

- 0004 的所有操作都只写 DevDesk 的 SQLite 内部元数据。`add_git_root`／`share_registered_path`（Git 源）／`refresh`／`scan` 仅调用只读 Git 命令；`add_non_git_root`／非 Git 验证只做 `metadata`／`canonicalize`／只读 `rev-parse --show-toplevel` 探测。新增、共享、归档、恢复、移除都不 fetch、不创建 worktree、不写 refs／index／工作树、不执行外部命令写入。
- `tests/project_path_lifecycle.rs::lifecycle_operations_leave_external_directories_byte_for_byte_unchanged` 对脏工作副本（含修改的已跟踪文件和未跟踪文件）的完整工作树＋`.git` 以及非 Git 目录逐文件 SHA-256 前后比对：经过 scan、confirm、重复添加、非 Git 添加、共享、归档、恢复、移除、刷新后再扫描，字节完全一致。
- 错误信息与日志：新增错误文案固定、不含路径或 Git stderr；未新增 logger 事件，既有 `projects.scan_*`／`confirm_*`／`refresh_*` 日志行为与脱敏测试不变。

## 6. 验证

```powershell
pnpm --dir apps/desktop test            # 66 tests / 6 files
pnpm --dir apps/desktop build           # tsc --noEmit + vite build
$env:CARGO_TARGET_DIR='C:\Users\asd11\AppData\Local\Temp\devdesk-sdd-0002\cargo-target-0002'
$env:CARGO_PROFILE_DEV_DEBUG='0'
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml          # 61 tests
cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml --check
cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings
```

- **Rust 新增 `tests/project_path_lifecycle.rs` 12 个真实临时 Git 仓库／目录集成测试**：
  1. `canonical_identity_deduplicates_aliases_within_a_project_and_explicit_sharing_adds_other_projects` — 规范化哈希去重；junction 与大小写别名（Windows）不新增路径；同一 Project 重复添加幂等并刷新观察；不同 Project 显式共享创建独立关联、源 Project 不变；重复共享不重复；重扫时共享根不作为候选且每个共享 Project 都列入 `already_confirmed`；
  2. `linked_worktree_and_main_worktree_are_separate_roots_and_never_merged_by_common_git_dir` — 真实 `git worktree add` 夹具共享 common Git dir；两个候选 hash 不同、确认后是两个 Project；linked 加入主 Project 是第二条独立路径（分支 main／feature/linked）；重确认不合并；
  3. `monorepo_subdirectories_never_become_paths_and_non_git_roots_require_explicit_confirmation` — 扫描不提议普通目录；monorepo 子目录的 Git 根解析为顶层且不新增路径；非 Git 根操作拒绝工作树内目录（`git-worktree-root-required`）；显式确认非 Git 根（junction 别名去重）、refresh 不造 Git 证据、缺失／恢复仅改可用性、snapshot 为 null、空白／不存在／非目录错误；
  4. `unavailable_paths_only_report_unavailable_and_recovery_leaves_archive_intent_untouched` — 归档幂等只改 status／updated_at；删除目录后 refresh／scan 仅 UNAVAILABLE、保留快照；恢复归档不改其他；目录回来 refresh 恢复可访问性与新快照；归档态恢复可访问也不自动取消归档；ACTIVE 下路径丢失绝不自动归档；行数全程 1/1/1；
  5. `removing_associations_is_non_destructive_promotes_a_primary_and_can_be_revived` — 并发重复移除幂等；软移除保留行与快照且读模型隐藏；移除最后路径后 Project 仍 ACTIVE、0 路径；新路径成为主路径；再添加复活同一路径 id（不新增行）且不抢主路径；主路径移除时提升最早登记的有效路径；非主移除不改主路径；跨 Project／未知路径 `path-not-found`；探针保留；
  6. `removing_a_shared_association_leaves_the_source_project_and_retained_rows_intact` — 移除 B 的共享关联保留 A 的关联与快照、B 自己的路径、软移除行的快照和探针；再次共享复活同一 id；
  7. `removed_associations_do_not_block_rediscovery_or_a_fresh_project_confirm` — 无有效关联的根可重新发现并确认创建新 Project（旧 Project 与软移除行保留）；
  8. `sharing_a_currently_unavailable_root_adds_an_unavailable_association_that_recovers_on_validation` — 目录缺失时显式共享得到 UNAVAILABLE、无假快照；目录回来后 refresh 恢复该关联并生成新快照；源 Project 的观察独立不被共享改写；
  9. `version_2_database_upgrades_to_lifecycle_schema_and_preserves_projects_paths_snapshots_and_probes` — 真实 v2→v3 升级保留探针、ARCHIVED Project、路径、可用性、时间戳与快照；新列默认值；版本 `[1,2,3]`；升级数据可执行归档／移除；重新打开仍为 v3 且探针在；0001→v3 的既有测试同步更新；
  10. `schema_contains_no_out_of_scope_future_entities` — 表集合仅 `persistence_checks`、`projects`、`project_paths`、`project_path_git_snapshots`（＋`_sqlx_migrations`）；foreign_keys=ON、WAL；
  11. `lifecycle_operations_leave_external_directories_byte_for_byte_unchanged` — 在脏工作副本与非 Git 目录上执行 0004 全部操作后，完整工作树＋`.git` 及非 Git 目录逐文件 SHA-256 不变；
  12. `lifecycle_validation_errors_are_structured_and_concurrent_adds_and_shares_stay_unique` — 全错误码矩阵且不回显本地路径；并发 add／share 各恰有一次 `added=true` 且最终只有一份关联／一个主路径；并发相同归档幂等。
- **Rust 既有 0003 套件 14 个**（`tests/projects.rs`）保持通过，外加 `database.rs`(6)、`diagnostics.rs`(6)、`dialog_permission.rs`(1)、`installer_config.rs`(3)、`logging.rs`(10) 与 lib 单元测试 9 个；合计 61。仅 `database.rs`、`diagnostics.rs`、`projects.rs` 的迁移版本／数量断言按 v3 更新。
- **前端 Vitest 66 个**：既有 55 个全部保留（`DesktopApi` mocks 补齐 5 个新方法，`makePath` 默认 `kind: 'git'`），新增：列表归档筛选隐藏／归档／全部与计数（2 个）；归档确认取消／进行中／成功恢复／失败重试保留数据（2 个）；移除确认与主路径提升（1 个）、最后路径变为 ACTIVE 零路径与失败保留弹窗（1 个）；添加 Git 根弹窗空校验／进行中／成功／错误与重开重置（1 个）；显式非 Git 根类型切换、选择器只回填不提交、后端拒绝留在弹窗、添加后非 Git 卡片不显示／不编造 Git 字段（1 个）；共享弹窗先加载再选择、禁用未选择确认、排除当前 Project、含已归档来源、成功与幂等通知、重开清空选择（1 个）；共享加载错误重试与空状态（1 个）；`ui.test.tsx` 新增 Modal 初始焦点／Tab 循环／Escape 后恢复焦点（1 个）。`Projects.test.tsx` 共 28 个。
- 未启动或触碰真实 DevDesk.exe／共享 AppData；真实 Tauri/WebView2 窗口与真实用户目录验证由控制器在合并后执行。全部夹具在 `tempfile::tempdir()` 下。

## 7. 已知限制

- 非 Git 根确认依赖本机 Git 能回答 `rev-parse --show-toplevel` 的“不在仓库内”这一结论；Git 不可用／超时等会返回结构化错误，不会在无法判断时当成非 Git。不解析 `.git` 文件内部，也不管理子模块与嵌套独立仓库（沿用 0003 发现停止于工作树根）。
- 非 Git 根可以是另一个非 Git 根的子目录（没有 Git 顶层可客观反驳，用户确认的目录即根）；Git 工作副本内的任何目录都不能作为非 Git 根。
- 路径若被移动到别处／替换为别的真实目录，只记录不可访问原因，不自动重写 ProjectPath（本切片不做路径修复界面；需要时移除后重新添加）。
- 共享一个当前不可访问的关联会立即在目标 Project 显示为不可访问；只有下次扫描命中其所在范围或手动刷新该 Project 才恢复。
- 不可访问状态的恢复取决于成功验证：扫描只重新验证落在扫描范围内的有效关联（沿用 0003 范围语义），范围外的需手动刷新对应 Project。
- 归档状态是 Project 级；没有批量归档、自动归档或按远程仓库的分组。没有 Project 重命名／合并／拆分（其他切片）。
- `list_projects` 返回全部 Project（含归档）是 IPC 契约的一部分；归档默认隐藏由 UI 筛选完成。未新增分页／全文搜索。
- 移除触发按钮被移除后，Modal 的焦点恢复不会强行聚焦已不存在的元素（此时焦点回到文档，不再停留在弹窗内）；其它由仍存在的打开者触发的情境会恢复焦点。
- 旧 0003 文档中“不实现归档／共享／移除”等句子描述 0003 切片当时的边界；0004 已扩展这些能力，见本文与 `apps/desktop/README.md`。

# Projects：确认本地 Git 工作副本（0003）

0003 只替换 `/projects` 占位页；Overview、Tasks、Activity、Agents、GitHub 仍是诚实的未接入页，Settings 未变。实现遵循 [AppShell 与共享 UI 基座](ui-foundation.md)、[DESIGN.md](../../DESIGN.md)、[UI/UX 规范](../../DevDesk_Documentation/design/UI_UX_SPEC.md)、PRD Projects，以及 ADR-0004/0010/0012/0014/0015。Activity 不在本切片：不创建 ActivityEvent（也没有 ActivityEvent 表），首次扫描或确认都不会产生活动。

> **0004 后续：** ProjectPath 的规范化身份去重、显式共享根、显式非 Git 根、可用性恢复、归档／恢复与非破坏性移除关联已由 0004 实现，见 [project-path-lifecycle-0004.md](project-path-lifecycle-0004.md)。本文其余内容记录 0003 当时的边界与实现，仍是有效的基础（迁移、发现规则与只读 Git 方法未变）。
>
> **0005 后续：** 本地 remote 证据到用户确认 ProjectRepo 关联的候选／确认／修正／软解除已实现，见 [project-repo-association-0005.md](project-repo-association-0005.md)。remote URL 仍然只是观察证据，不会自动创建关联；远程同步（GitHub API／fetch 等）仍未实现。本文中“不创建 ProjectRepo 关联”等句子描述 0003 当时的边界，后续见 0005。
>
> **0040 后续：** 扫描现在默认过滤常见依赖／构建／VCS 元数据目录名，候选覆盖与过滤统计改为结构化 `coverage`，warning 达到记录上限不再中止发现，Windows 生产 Git 子进程隐藏控制台。本文第 14、23、24 行中关于逐链接 warning、深度／数量上限 warning 和 `truncated` 的句子描述 0003 当时的实现；最新契约见 [project-scan-ux-0040.md](project-scan-ux-0040.md)。

## 1. 用户流程与界面

- `/projects`：`ProjectsPage` 用 `PageHeader`、`StatePanel`、`Button`、`TextField`、`StatusBadge` 和共享 tokens 实现。输入本机目录，或点击 **选择目录** 打开 Windows 原生目录选择器；选择结果只回填路径，**不会自动扫描或确认**，取消保持原输入。确认目录后点击 **扫描工作副本**；扫描期间显示可见的 loading 状态并禁用扫描/确认。输入与按钮行对齐，提示和错误提示位于表单下方，不把按钮顶到提示文案位置。
- 扫描结果分为两个视觉与语义上独立的区域：**候选（未确认）** 带 `StatusBadge`“候选 · 未确认”，**已确认项目** 只来自 `listProjects()`（SQLite 中已确认的 Project）。扫描本身不写数据库中的 Project/ProjectPath；只有用户点击候选的“确认为 Project”才调用明确的确认命令。
- 候选证据：规范化工作树根、当前分支或分离 HEAD、工作区计数（已暂存/已修改/未跟踪/冲突/干净）、最近提交短哈希/主题/committer 时间、最近观察时间、观察到的 Git remotes。相同 remote 只显示“共享 remote 提示…仅作提示，不会自动合并或关联”，不会自动合并或创建关联。
- 候选的目录自行解析后，扫描会显示逐目录 warnings（无法读取、损坏的 `.git` 标记、跳过的链接/重解析点、深度/数量上限等）和 `truncated` 提示。已有已确认路径只列入 `alreadyConfirmed` 摘要，不再作为候选出现。
- `/projects/:projectId`：`ProjectDetailPage`（仍使用唯一 AppShell）显示 Project 状态、确认时间、每个 ProjectPath 的规范根、可访问性、最近扫描/成功验证时间以及最近一次成功 Git 快照；提供显式“刷新观察”。加载失败、刷新失败均保留已有可用数据并显示错误。
- 不可访问的路径显示原因（`availabilityIssue`）和“不代表当前状态”的旧快照说明；如果从未成功观察，则只显示“没有可显示的 Git 观察”，不伪造分支/提交/remote。unborn 分支显示“（尚无提交）”且没有提交时间；detached HEAD 显示“分离 HEAD”和短哈希。
- 列表的已确认项目卡片仅显示状态、根、可访问性、分支/干净摘要与最近扫描时间，不显示虚构统计。复制/详情中的 remote 明确标注只是观察证据，不创建 ProjectRepo 关联，不连接或同步 GitHub。
- 无障碍：表单有 label/hint，加载/空状态为 `role=status`，错误为 `role=alert`；候选卡为带 accessible name 的 `article`，按钮原生可键盘操作，链接和导航有可见 `:focus-visible` 轮廓；≤980px 证据网格改单列，≤760px 表单、卡片头尾与路径信息换行/单列。目录选择器失败以 `role=alert` 说明原因，同时保留原输入与已确认项目，不触发扫描。

## 2. 发现（只读）

- 扫描根先经过真实文件系统 `canonicalize`（解析 symlink/junction 和大小写）；不是目录/不可读时返回结构化 `scan-root-unavailable` / `scan-root-not-directory`。
- `git::find_worktree_directories` 做有界递归：只把包含 `.git` 标记（目录或 linked worktree/submodule 的 `.git` 文件）的目录提交给 Git 验证；不读取 `.git` 内部；**进入一个潜在工作树后不再向下遍历**，因此 monorepo 的 `packages/*` 等子目录不会成为候选。界限：深度 8、目录 5000、潜在工作树 200、warnings 100（`git.rs` 常量），触顶会设置 `truncated` 并记录逐目录 warning。
- symlink、junction 与 Windows reparse point 不跟随（`link-skipped` warning），避免循环/越界；无法读取的目录记 `directory-unreadable`。损坏的 `.git` 标记（非工作树）记 `not-a-worktree` warning。
- 每个潜在目录执行 `git rev-parse --show-toplevel` 得到规范工作树顶层（不是扫描目录/子目录）；再用真实文件系统规范化。哈希为规范化路径字符串（Windows 大小写不敏感、统一 `/`）的 SHA-256，作为 `canonical_path_hash`。
- linked worktree 的顶层不同、哈希不同，因此是两个独立候选；它们共享 common git dir 不会使其合并。同一轮候选按哈希去重。
- 规范化根由身份决定：Windows 的 `\\?\` 前缀只用于文件系统 API，存储/显示为正常绝对路径；数据库唯一约束仍是 `(project_id, canonical_path_hash)`，没有全局路径唯一索引。

## 3. 持久化与快照语义

迁移 `apps/desktop/src-tauri/migrations/0002_projects.sql`（SQLx version 2；0001 未改）：

| 表 | 内容 |
|---|---|
| `projects` | `id` UUID、`name`、`description`、`status`（`ACTIVE`/`ARCHIVED`，用户意图）、`merged_into_project_id`、`created_at`、`updated_at`（UTC Unix ms） |
| `project_paths` | `id` UUID、`project_id` FK、`root_path`（规范顶层）、`canonical_path_hash`、`is_primary`、`last_scanned_at`、`last_verified_at`、`availability_state`（`AVAILABLE`/`UNAVAILABLE`）、`availability_reason_code/message`、`created_at`；`UNIQUE(project_id, canonical_path_hash)`；`availability_state` 与 Project 的 `status` 独立 |
| `project_path_git_snapshots` | 每个 ProjectPath 至多一行：`observed_at`、`head_json`、`status_json`、`recent_commit_json`、`remotes_json`；只存 0003 所需的最小观察快照 |

- 只有 `confirm_candidate` 会创建 Project。它重新读取实际工作树、规范化顶层；在 `BEGIN IMMEDIATE` 事务中先按 `canonical_path_hash` 查已有 ProjectPath：存在则提交并返回原 Project（`created=false`，不改快照）；否则在同一事务插入 Project、ProjectPath 和快照。重复点击/并发确认因此幂等，且不会产生半个 Project。
- `scan_directory(root, now)` 先读已确认数据再发现；对扫描范围内的每个已确认 ProjectPath（包括目录已删除、已不可发现的）尝试重新读取：成功则原子更新 availability=AVAILABLE、`last_scanned_at`、`last_verified_at` 与快照；失败则只把 availability 设为 UNAVAILABLE、记录原因与 `last_scanned_at`，**不动快照表、不删除 Project/ProjectPath**。扫描范围之外的已确认 Project 不受影响。若实际 Git 顶层哈希与已确认路径不同，则标 `worktree-root-changed` 并保留原 ProjectPath，不自动改写（path repair 属于 0004）。
- `refresh_project(project_id, now)` 手动重新观察该 Project 的全部路径，失败的 Git 读取按路径记录 availability 问题并保留上次成功快照；数据库错误则整个调用返回结构化错误，旧数据保持。
- 扫描从不写 Project/ProjectPath/快照，只可能更新已确认路径的观察状态；不生成 ActivityEvent（本切片没有该表/实体）。没有新增通知、Agent、GitHub、Task、ProjectRepo、自动更新、云或分析功能。
- 时间戳全部 UTC Unix ms；没有 commit 的 unborn 分支 `recent_commit=null`。`recent_commit.committed_at` 来自 Git committer 时间 `%ct`（秒×1000），不取 author 时间，也没有回填 Activity。名称来自规范根目录名；本切片不实现重命名/归档/合并/拆分/显式跨 Project 共享根/路径修复 UI。确认已存在路径时幂等返回既有 Project，不创建第二份关联。

## 4. 只读 Git 方法与副作用

- 仅使用 `git` CLI 参数数组（绝不经过 shell 插值），`std::process::Command` 的 Tokio 版本；15 秒超时，输出上限 16 MiB；cwd 为工作副本，`kill_on_drop`。
- 每个调用都带：全局 `--no-optional-locks`、`--no-pager`，以及 `-c core.fsmonitor=false -c core.untrackedCache=false -c gc.auto=0 -c maintenance.auto=false -c core.pager=cat`；环境 `GIT_OPTIONAL_LOCKS=0`、`GIT_TERMINAL_PROMPT=0`、`GIT_PAGER=cat`、`LC_ALL=C`，stdin 为 null。
- 实际命令只有：`rev-parse --show-toplevel`、`status --porcelain=v2 --branch --untracked-files=normal --ignore-submodules=none`、`log -1 --no-show-signature --format=%H%x00%s%x00%ct HEAD --`（仅当 HEAD 有 oid 时）、`remote -v`。不 fetch、不访问网络、不写 refs/index/工作树、不执行 hooks；fsmonitor hook 与 untracked cache 被禁用，可选 index 刷新被阻止，auto-gc/维护被禁用。**允许的缓存/副作用：无必需项**；测试对工作树和整个 `.git` 逐文件 SHA-256 前后比对，证明字节级未变（临时仓库）。
- 不能读取时返回固定、无路径的 `ProjectError { code, message }`：`scan-root-unavailable`、`scan-root-not-directory`、`invalid-input`、`worktree-unavailable`、`not-a-worktree`、`git-unavailable`、`git-timeout`、`git-unsafe-repository`、`git-command-failed`、`git-output-unreadable`、`git-output-too-large`、`project-not-found`、`database-error`、`database-unavailable`。Git 原始 stderr 不进入 UI/日志（可能包含路径或凭据）；dubious ownership、not a git repository、退出码映射到稳定原因。
- 观察到的 remote URL 在展示/存储前移除 `scheme://userinfo@` 的 userinfo 以及 query/fragment（`redacted=true`），避免凭据入库/入界面。SCP 形式 `git@host:path` 的 SSH 用户名保留。
- 现有脱敏 logger 会记录 `projects.scan_completed` / `projects.scan_failed` / `projects.confirm_completed` / `projects.confirm_failed` / `projects.refresh_completed` / `projects.refresh_failed`，只含计数、`projectId`、`created`、`durationMs`、`reasonCode` 等允许字段，不含路径、remote URL 或 Git stderr。`AppState` 持有与启动时相同的 logger（`StartupOutcome.logger`）。

## 5. 架构（应用服务 → 仓库 → SQLite / Git 适配器）

- `src-tauri/src/git.rs`：只读 Git 适配器/发现器；porcelain v2 解析、提交解析、remote 清洗/规范化、共享 remote hint 计算、路径规范化/哈希、有界发现；纯解析与 URL 归一有单元测试。
- `src-tauri/src/project_repository.rs`：`ProjectRepository` 参数化 SQL、JSON 快照读写、原子快照更新与 `BEGIN IMMEDIATE` 确认事务；不依赖 UI。
- `src-tauri/src/projects.rs`：应用服务 `list_projects` / `get_project` / `scan_directory` / `confirm_candidate` / `refresh_project` 与日志 helper；不直接拼 SQL（除通过 repository），不依赖 UI。
- `src-tauri/src/domain.rs`：Project/ProjectPath/GitSnapshot 等 DTO 与 `ProjectError`；camelCase serde 契约。
- `src-tauri/src/commands.rs` + `lib.rs`：Tauri 命令 `list_projects`、`get_project`、`scan_project_directory`、`confirm_project_candidate`、`refresh_project`；唯一 UI→DB/Git 路径。目录选择由官方 `tauri-plugin-dialog` 提供，只在主窗口 capability 开启 `dialog:allow-open`（不开放保存／消息等其它对话框权限）；选择器只把路径返回给前端，不直接读写数据库或扫描。
- 前端：`src/api.ts` 类型与 typed invoke 包装（`pickProjectDirectory` 调原生目录 open 对话框）；`src/pages/ProjectsPage.tsx`、`ProjectDetailPage.tsx`、`ProjectEvidence.tsx`、`projectFormat.ts`；`App.tsx` 挂载路由，`AppShell.tsx` 让 Projects 在详情子路由保持当前。

## 6. 验证

```powershell
# 前端：Vitest（Projects 状态/扫描/确认/详情/错误 + 既有测试与更新后的导航测试）
pnpm --dir apps/desktop test
# 类型与产物
pnpm --dir apps/desktop build
# Rust（推荐使用足够空间的 target 目录；本机 F: 空间紧张时）
$env:CARGO_TARGET_DIR='C:\Users\asd11\AppData\Local\Temp\devdesk-sdd-0002\cargo-target-0002'
$env:CARGO_PROFILE_DEV_DEBUG='0'
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml --check
cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings
```

- `src/Projects.test.tsx` 14 个测试：首次加载/空态/读取错误重试、目录验证/loading、warnings/alreadyConfirmed/truncated、扫描错误保留已确认项目、候选证据与共享 remote 提示、确认前不进入正式列表、确认 pending/成功/失败重试、详情全字段/不可访问保留快照/无快照不编造/未诞生与分离 HEAD/刷新成功与失败/详情读取错误重试/ARCHIVED。`App.navigation.test.tsx` 只把 `/projects` 移出占位用例并新增真实 Projects 路由断言，其余五个占位路由断言保留。
- `src-tauri/tests/projects.rs` 14 个真实临时 Git 仓库集成测试：工作树/monorepo 子目录/linked worktree 发现、损坏标记与深度上限 warning、junction/symlink 循环不跟随、只读指纹（全工作树 + `.git`）、显式确认 + 原子 + 幂等（重复/并发 `tokio::join!`）、相同 remote 的两个候选与仅提示、详情真实分支/状态/提交/remotes、detached/unborn、冲突、缺失目录不可访问但保留/恢复、损坏 Git 元数据保留/恢复、结构化路径无关错误、v1→v2 升级保留 probes、日志上下文无路径/凭据。`tests/database.rs` / `tests/diagnostics.rs` 仅把迁移版本/数量从 1 更新为 2 并补充第二迁移成功断言。

## 7. 已知限制

- 目录选择支持文本路径与原生资源管理器目录对话框；选择后由用户显式点击“扫描工作副本”。已验证的 UI 路径为 `/projects` 与 `/projects/:projectId`。
- 发现停止于每个工作树根：工作树内部嵌入的另一个独立仓库不会被发现；symlink/junction/Windows reparse point（含部分云盘占位目录）不跟随。触发目录/深度/候选/warnings 上限时显示 `truncated` 提示，不保证完整。
- 0003 当时未实现跨 Project 共享根 UI、路径修复、合并/拆分/归档操作；其中共享根、显式非 Git 根、归档／恢复、移除关联与复活已由 0004 补齐（见 [project-path-lifecycle-0004.md](project-path-lifecycle-0004.md)），合并／拆分与路径修复仍未实现。确认一个已确认根幂等返回既有 Project。不创建 ProjectRepo 关联，不做 GitHub/远程同步，不产生 ActivityEvent/通知。
- 读取 Git 需要 `git` 在 PATH 中且仓库所有权被 Git 接受；无法读取时显示稳定原因而非原始 stderr。未在真实用户仓库上执行写操作；所有测试只用临时仓库。
- 版本 0003 的真实 Tauri/WebView2 窗口最终验收由控制者执行；本报告记录自动化测试与可复现的构建结果。

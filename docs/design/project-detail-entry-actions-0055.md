# 项目详情页：进入自动观察与 Windows 资源管理器入口（0055）

- 日期：2026-12-23
- 范围：Project 详情页的本地观察刷新、每个 ProjectPath 的资源管理器入口，以及支撑后者的受控 Tauri 命令。
- 不做：定时轮询、后台观察调度、GitHub 数据同步、Issue／Pull Request 同步、重新做 ProjectRepo／GitHubRepo 匹配、数据库 migration、其他平台文件管理器适配。

## 1. 进入页面时的本地观察

`ProjectDetailPage` 每次进入（或路由切换到另一个 Project）时，先读取已持久化的 Project 快照；数据不足 15 分钟时直接复用，否则调用与手动「刷新观察」完全相同的 `refreshProject(projectId)`（2026-12-25 0068 的页面进入复用窗口，见 [页面进入 15 分钟复用窗口（0068）](page-entry-refresh-reuse-0068.md)）。「不足 15 分钟」指所有 active ProjectPath 的 `lastVerifiedAt` 均存在且 `now - lastVerifiedAt < 15 分钟`；任一缺失或已满 15 分钟都会自动观察一次。该命令只重新观察本地 ProjectPath／Git 并记录路径可访问性；不访问 GitHub，也不修改 Project／Task 数据语义。

- **进入时复用已有观察**：展示 `getProject` 返回的已持久化 Project 快照，不调用 `refreshProject`，也不出现自动刷新等待；页面读取的仍是真实已存数据。
- **加载期间**：保留「正在读取 Project…」加载面板，说明正在读取 Project 和本地 Git 观察与路径状态。
  旧的持久化快照在这一阶段不显示，因此不会被当成最新状态。
- **自动观察成功**：把 `refreshProject` 返回的最新 Project 设置为页面数据，并按惯例展示最新分支、
  工作区、提交、remote 证据与观察时间；不出现手动刷新的「已刷新 Git 观察。」提示。
- **自动观察失败**：仍展示 `getProject` 已取得的上一次成功快照，页头下方显示错误原文与「重试」入口
  （可访问名称「重试刷新观察」）。重试复用同一个 `refreshProject`；失败不会清空快照。
- **手动刷新**：继续保留。刷新进行中按钮为「正在刷新…」并禁用，同时显示状态文案「正在刷新本地观察…
  页面当前显示的是上次成功观察。」；成功后显示原提示，失败显示同一错误区域。
- **停留与离开**：不创建 `setInterval`／`setTimeout` 轮询，也不增加后台调度。卸载时现有的请求序号会
  失效在途加载与刷新结果；尚未完成 `getProject` 时离开，不会启动自动观察。
- **竞态保护**：刷新结果只在该 Project 路由仍当前且仍是最新一次刷新尝试时写回；切换 Project 或
  离开页面后，旧结果不会覆盖新页面。

相关代码：

- [ProjectDetailPage.tsx](../../apps/desktop/src/pages/ProjectDetailPage.tsx)
- [projectDetail.css](../../apps/desktop/src/pages/projectDetail.css)

## 2. 本地工作副本的「在资源管理器中打开」

`ProjectWorkspaces` 为每条 ProjectPath 行提供一个图标按钮，可访问名称为
`在资源管理器中打开 <rootPath>`（`title` 为「在资源管理器中打开」）。

- Git worktree 与显式确认的非 Git 根使用同一个按钮，点击打开 `ProjectPath.rootPath` 本身，
  不使用它的父目录或子目录。
- 按钮只调用受控 IPC `openProjectPathInExplorer(projectId, pathId)`；前端不接收或拼接
  `explorer.exe` 命令行，也不调用任何 Git／GitHub 写入。
- `availability !== 'available'` 时按钮 `disabled`，并以 `aria-describedby` 指向现有的
  「当前无法访问此路径：<原因>」提示；提示不存在时保留「未提供具体原因」的诚实说明。
- 点击后到 IPC 返回前按钮禁用并显示旋转图标；失败时在该行显示 `role="alert"` 的真实错误原文，
  不改变 Project、路径、快照或选择状态。

### Tauri 后端命令

新增 `open_project_path_in_explorer(project_id, path_id) -> Result<(), ProjectError>`：

1. 按 Project 与 ProjectPath 身份重新读取已持久化的 Project，找不到时返回
   `project-path-not-found`；因此只能打开当前 Project 的已确认根。
2. `validate_explorer_directory` 以 `fs::metadata` 再次确认路径存在且为目录：
   - 不存在／不可访问 → `path-unavailable`；
   - 不是目录 → `path-not-a-directory`。
3. 验证成功才启动 Windows 资源管理器：优先使用 `%SystemRoot%\explorer.exe`（不存在时回退到
   `PATH` 中的 `explorer.exe`），通过 `std::process::Command` 把已确认的目录作为**单独一个参数**
   传入，不经过 shell；标准输入输出重连到空设备，不等待／不解析 explorer 的退出码。
4. 启动失败 → `explorer-open-failed`。任何失败都不尝试打开父目录。
5. 非 Windows 返回 `explorer-unsupported-platform`；本任务不实现其他平台适配。

相关代码：

- [ProjectWorkspaces.tsx](../../apps/desktop/src/pages/ProjectWorkspaces.tsx)
- [api.ts](../../apps/desktop/src/api.ts)
- [explorer.rs](../../apps/desktop/src-tauri/src/explorer.rs)
- [commands.rs](../../apps/desktop/src-tauri/src/commands.rs)
- [lib.rs](../../apps/desktop/src-tauri/src/lib.rs)

## 3. 测试与验证

### 自动检查（任务 worktree）

- `pnpm --dir apps/desktop exec tsc --noEmit`：通过。
- `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib explorer::tests`：3 项通过
  （存在目录可通过验证；缺失路径拒绝且不猜测父目录；文件被拒绝）。
- `cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml --all -- --check`：通过。
- `cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings`：通过。
- 前端聚焦测试 `Projects.test.tsx`、`ProjectGrouping.test.tsx`、`App.test.tsx`、
  `App.navigation.test.tsx`、`StartupRecovery.test.tsx`：**5 文件 / 100 项通过**（新增 8 个
  Project detail 场景后 `Projects.test.tsx` 为 68 项）。
- 前端全量 `vitest run --maxWorkers=2 --testTimeout=20000`：**32 文件 / 458 项通过**。
- `pnpm --dir apps/desktop build`：通过；只有既有 >500kB chunk 提示。

### 前端测试覆盖

- 进入详情页自动调用一次 `refreshProject`；自动观察未完成时旧快照不显示，成功后展示最新状态，
  且不显示手动刷新提示。
- 自动观察失败保留上次成功快照，显示错误与「重试刷新观察」；点击后重试成功更新页面。
- 手动刷新期间旧快照有「正在刷新」标识；成功与失败路径保留原快照。
- 不设置轮询；卸载后不启动自动观察。
- 自动观察与手动刷新只调用本地 Project 刷新，不调用 GitHub 同步、来源刷新或仓库匹配写接口。
- 可访问的 Git／非 Git 根都有资源管理器入口，点击传入当前 Project 与对应 ProjectPath id，
  不触发刷新或同步。
- 不可访问路径的按钮禁用并通过 `aria-describedby` 关联原因；点击不会调用后端。
- 打开失败时显示错误原文，原快照保持不变。

### 真实窗口抽查

使用隔离 QA 配置构建 debug Tauri exe：identifier `com.devdesk.desktop.qa0055`、
`appDirectoriesOverride=%TEMP%\devdesk-0055-qa-app`、独立
`CARGO_TARGET_DIR=%TEMP%\devdesk-targets\0055-test`、`CARGO_PROFILE_DEV_DEBUG=0`、CDP 9235；
QA 数据库由上一轮 QA 数据库副本的 SQLite backup 复制到新的 QA 根目录，生产数据库未写入。

- **进入详情页自动观察**：导航到 `carr_demo`（Project id `f2f8dba8-…`）前，QA 数据库中的
  `project_paths.last_verified_at` 与 `last_scanned_at` 为旧值 `1797765335860`；打开详情后页面
  `observed-at` 为 `2026-12-23T11:19:50.495Z`，数据库两列与 `project_path_git_snapshots.observed_at`
  都推进到 `1798024790495`。`source_sync_records` 最新一行是仅有的新 `git` SUCCEEDED 记录；
  GitHub 来源时间未变化，未触发 GitHub 同步。
- **真实资源管理器**：点击 `carr_demo` 工作区行的 `在资源管理器中打开 C:\Users\asd11\Documents\carr_demo`
  按钮后，用 `Shell.Application.Windows()` 观察到新增 Explorer 窗口且 `LocationURL` 恰为
  `file:///C:/Users/asd11/Documents/carr_demo`（不是父目录），随后已关闭该 QA 打开的窗口；
  点击后按钮恢复可用、无错误提示、页面仍是同一详情路由。
- **布局**：1280×860 下工作区按钮可见（28×28），`documentElement.scrollWidth - clientWidth = 0`；
  760×900 下同样无横向溢出（`scrollWidth = clientWidth = 745`），按钮仍具
  `aria-label="在资源管理器中打开 <rootPath>"` 且可用。
- 真实应用截图：
  [1280 宽屏：详情页 + 资源管理器入口](evidence/project-detail-entry-actions-0055-wide.png) ·
  [760 窄屏：详情页无横向溢出](evidence/project-detail-entry-actions-0055-narrow.png)

## 4. 边界与已知限制

- 入口只在 Windows 可用；其他平台的按钮仍存在，但点击后由后端返回
  `explorer-unsupported-platform`，不会猜测替代文件管理器。
- 资源管理器本身由操作系统打开；后端只能确认「已通过验证并成功启动 explorer 进程」。
  explorer.exe 的退出码不用于判断窗口是否打开（它不保证返回 0）。
- 打开目录不刷新观察；用户如希望打开后看到最新 Git 状态，可手动「刷新观察」或重新进入详情页。
- 未新增数据库表／migration／ActivityEvent 生产者，也未改变现有刷新、路径管理、GitHub 关联、
  合并、拆分与归档命令的语义。

# DevDesk Desktop — 应用壳、Windows 安装包、脱敏诊断、Projects、Task 看板、只读 Activity 时间线、Git 提交历史与真实数据 Overview（0001 + 0002 + 0037 + 0003 + 0038 + 0004 + 0005 + 0011 + 0006 + 0007 + 0008 + 0009 + 0010 + 0012）

这是 DevDesk 的桌面应用：Tauri 2 + React + TypeScript + Rust + SQLx/SQLite。0001 提供数据库基础与健康页；0037 建立应用导航壳、共享控件和真实未接入状态；0002 增加可安装的 Windows 包、结构化脱敏诊断日志和可重试的启动失败恢复界面；0003 把 `/projects` 占位页替换为“确认本地 Git 工作副本为 Project”的真实纵向切片（只读扫描、候选、显式确认、已确认项目列表与详情）；0038 增加原生目录选择器与扫描表单对齐；0004 在 Projects 上实现 ProjectPath 规范化身份、显式共享根、显式非 Git 根、可用性观察、归档／恢复与非破坏性移除关联；0005 在 Project 详情中把本地 Git 快照 remote 作为证据提出候选，由用户显式确认／修正／解除 ProjectRepo 关联（仅本地元数据，不做任何远程同步）；0011 在 Settings 中增加来源健康、同步结果、覆盖与鲜度面板（仅本地 SQLite 与只读 Git 观察）；0006 把 `/tasks` 占位页替换为真实的个人 Task 看板（创建、编辑、Project 归属、六状态自由流转与原子 `TASK_*` 活动事件）；0007 为 Task 增加可空优先级、本机日历截止日期、设置／清空与确定性排序（无新 migration、无提醒或 Needs Attention）；0008 为 Task 增加可恢复的逻辑删除、「已删除 Task…」恢复入口、`TASK_DELETED`／`TASK_RESTORED` 原子事件，以及默认隐藏已删除 Task 历史的通用 Activity 读取边界（无新 migration、无 Activity UI）；0009 把 `/activity` 占位页替换为只读 Activity 时间线：新增 `list_activity_events` typed IPC（后端直接复用 0008 的可见性读取边界），按本机日历浏览 Today／Yesterday／This Week／Custom Range，区分发生时间与确认时间并单独呈现未知发生时间的“仅检测到”观察（无新 migration、无新事件生产者、无写入口）。0010 把本地 Git 提交历史接入现有 Git Source 刷新与真实 Activity 时间线：首次成功采集仅回填 committer 时间在最近 30 天内、最多 200 条 HEAD 可达提交，明确标成 Historical Backfill；后续以每 ProjectPath 持久化游标／固定基线 anchors 和 Git 可达性识别新提交，产生 `GIT_COMMIT_CREATED`（committer `occurred_at`、独立 `collected_at`、`time_source=git_committer`、非回填新提交 `is_backfilled=0`），新增加法 migration 0011，无新 IPC、网络调用或后台调度。Overview、Agents 等业务逻辑仍属于各自切片，尚未实现；GitHub 的真实连接／同步范围／仓库快照页面已由 0024–0026 交付。

## 前置环境

- Windows 10/11，已安装 WebView2 Runtime（Windows 11 通常自带；缺失时 NSIS 安装器会用官方 bootstrapper 联网安装）；
- Rust stable（MSVC 工具链）与 Visual Studio Build Tools（含 C++ 工具）；
- Node.js 24+ 与 pnpm；
- 首次构建需要联网下载 Cargo / npm 依赖；Tauri 首次打包 NSIS 时会下载固定版本的 NSIS 工具链（之后使用缓存）。

首次在本 worktree 使用前端依赖，在仓库根目录运行：

```powershell
pnpm --dir apps/desktop install --frozen-lockfile
```

## 命令（在仓库根目录运行）

| 命令 | 作用 |
|---|---|
| `pnpm desktop:dev` | Vite 开发服务 + Tauri 桌面窗口 |
| `pnpm desktop:test` | Vitest 前端测试 + 全部 Cargo 单元／集成测试（`tests/*.rs`） |
| `pnpm desktop:build` | **正常构建**：`tsc --noEmit` + Vite 生产构建 + Cargo release + Tauri NSIS 安装包 |
| `pnpm desktop:build:exe` | 只构建原始可执行文件（`tauri build --no-bundle`），不生成安装包 |
| `pnpm desktop:verify:bundle` | 校验安装器配置与产物（存在、大小、MZ 头、版本、比源码新、SHA-256） |
| `pnpm test` | 看板测试 + 桌面测试 |

构建产物（默认 Cargo target 目录）：

```
apps/desktop/src-tauri/target/release/DevDesk.exe
apps/desktop/src-tauri/target/release/bundle/nsis/DevDesk_0.1.0_x64-setup.exe
```

如果设置了 `CARGO_TARGET_DIR`，上面两个路径位于该目录下（`release/...`）。`pnpm desktop:verify:bundle` 会自动使用 `CARGO_TARGET_DIR`，也支持 `node apps/desktop/scripts/verify-windows-bundle.mjs --target-dir <dir>`；`--config-only` 只检查配置。验证脚本不安装、不卸载、不访问用户数据。

环境提示：

- 从干净状态构建：先删除 `apps/desktop/dist`、`apps/desktop/src-tauri/target`（或自定义 `CARGO_TARGET_DIR`）再运行 `pnpm desktop:build`。依赖版本由 `pnpm-lock.yaml` 与 `Cargo.lock` 固定；仓库不承诺跨机器逐字节相同的安装器（PE 时间戳／压缩），但同一提交与配置会产出同一可安装包结构。
- 本机若 F: 盘空间不足，可把 Cargo 目标目录放到空间充足的盘再构建：`$env:CARGO_TARGET_DIR='C:\devdesk-target'; pnpm desktop:build`。这只改变构建缓存位置，不改变应用安装或数据位置。
- 某些全新 MSVC 环境在 debug 编译 C 依赖时会遇到 `cl D8050`；可设置 `$env:CARGO_PROFILE_DEV_DEBUG='0'` 后运行 `cargo test`。它只降低 debug 符号信息，不跳过测试、不改变 release 安装包；若仍失败请按真实编译器错误诊断。
- 安装器未配置代码签名；Windows SmartScreen 可能提示未知发布者。可用 `pnpm desktop:verify:bundle` 打印的 SHA-256 核对产物。

## Windows 安装、启动、升级与卸载

### 安装与启动

1. 运行 `pnpm desktop:build`，再运行 `pnpm desktop:verify:bundle`，确认输出 `Windows installer verification passed` 并记录安装器路径与 SHA-256。
2. 双击 `apps/desktop/src-tauri/target/release/bundle/nsis/DevDesk_0.1.0_x64-setup.exe` 按向导安装。配置为 **NSIS `currentUser`**，默认安装到 `%LOCALAPPDATA%\DevDesk`，不需要管理员权限；HKCU 下写入卸载信息与开始菜单快捷方式。
   - 静默安装（用于脚本验证）：`& '.\DevDesk_0.1.0_x64-setup.exe' /S`，等待进程结束后再继续。
3. 从开始菜单 **DevDesk** 或运行 `%LOCALAPPDATA%\DevDesk\DevDesk.exe` 启动。
4. 进入 Settings（默认页）应显示 `READY` 与真实数据库路径 `%APPDATA%\com.devdesk.desktop\data\devdesk.db`。写入一条“持久化探针”，完全退出后重新打开，记录应仍然存在。

首次启动会创建 `%APPDATA%\com.devdesk.desktop\data\devdesk.db`（以及 SQLite 管理的 `-wal` / `-shm`）和 `%LOCALAPPDATA%\com.devdesk.desktop\logs\devdesk.log`。

### 升级、重装、卸载与数据保留

- **应用数据与安装目录、日志目录分离**：数据始终在 `%APPDATA%\com.devdesk.desktop\data\devdesk.db`，由 Tauri `app.path().app_data_dir()` 派生；日志在 `%LOCALAPPDATA%\com.devdesk.desktop\logs\`；程序只在 `%LOCALAPPDATA%\DevDesk`。安装器不会把数据库写到安装目录或当前工作目录。
- **普通升级／同版本重装**：安装器识别已有安装并覆盖程序文件；应用数据目录不变，历史探针与后续任务数据保留。`bundle.windows.allowDowngrades=false`，旧版安装器会拒绝覆盖较新版本（避免旧 schema 打开较新数据）。
- **卸载**：使用“设置 → 应用”或 `%LOCALAPPDATA%\DevDesk\uninstall.exe`（静默：`/S`）。卸载器移除程序文件、快捷方式与卸载登记。Tauri 2 的 NSIS 卸载确认页带有一个**默认未勾选**的“删除应用程序数据 / Delete the application data”复选框；只有用户显式勾选，或静默卸载时显式传入 `/DELETEAPPDATA`，才会删除 `%APPDATA%\com.devdesk.desktop` 与 `%LOCALAPPDATA%\com.devdesk.desktop`（数据、日志与 WebView 缓存）。**默认不要勾选它，也不要传 `/DELETEAPPDATA`**；默认流程保留用户数据。本任务没有自定义 installer hook/template，也没有加入自动清理、保留期或物理 purge。已在实机用静默 `/S`（不带 `/DELETEAPPDATA`）验证卸载后数据与日志仍在。
- **卸载后重新安装／升级后**：仍读取同一个 `%APPDATA%\com.devdesk.desktop\data\devdesk.db`，原探针与历史数据保留。
- **备份与恢复（0032）**：Settings 提供手工备份目的地、上次结果、完整性校验与明确确认后的恢复。备份用 SQLite 一致性快照包含 WAL 中已提交内容，完整写入并校验后才可用；恢复先校验副本、关闭当前连接并移走旧 WAL/SHM，失败则还原原库。旧备份不会自动删除，备份不上传；细节见 [database-backup-restore-0032.md](../../docs/design/database-backup-restore-0032.md)。
- 0002 的实机验证记录（安装 → 启动 → 探针 → 卸载 → 仍保留 → 重装 → 升级 → 仍保留）见任务报告；验收命令与结果应在合并前重新核对。

### 安装器配置（`src-tauri/tauri.conf.json`）

- `bundle.active: true`，`bundle.targets: ["nsis"]`（单一、明确的 Windows 安装器目标）；
- `bundle.windows.nsis.installMode: "currentUser"`，`displayLanguageSelector: false`，`languages: ["English", "SimpChinese"]`，`compression: "lzma"`；
- `bundle.windows.webviewInstallMode: { type: "downloadBootstrapper", silent: true }`（仅系统缺少 WebView2 时需要联网）；
- `bundle.windows.allowDowngrades: false`；
- 无自定义 installer hook/template，无 updater 配置；不引入自动更新、云服务、分析或遥测依赖（有 Rust 配置测试守卫）。

## 结构化诊断日志与脱敏规则（0002）

### 位置与格式

- 日志目录来自 Tauri `app.path().app_log_dir()`：Windows 为 **`%LOCALAPPDATA%\com.devdesk.desktop\logs\devdesk.log`**（若该目录无法解析则回退到应用数据根下的 `logs`）。本地追加写入，不发送到网络、不依赖数据库、不采集外部数据。
- **JSON Lines**：每个事件一行、一个完整 JSON 对象。公共字段：`ts`（UTC ISO-8601，毫秒）、`tsMs`（Unix 毫秒）、`level`（`info` / `warn` / `error`）、`event`（稳定事件名）、`app`（`devdesk`）、`appVersion`、`os`、`context`（扁平字符串字段）。
- 启动事件在数据库打开之前创建 logger：`startup.started` → 成功时 `database.ready`（`phase=ready`、`migrationVersion`、`migrationsApplied`、`durationMs`）与 `startup.ready`；失败时 `database.initialization_failed` 与 `startup.failed`（`phase`、`reasonCode`、`reason`、`logFile`、`durationMs`）。数据库／Migration 失败时日志仍然写入。
- 如果日志文件无法创建，不阻止启动：logger 结构化降级到 stderr，并以 `logger.file_unavailable` 记录；启动失败界面中的 `logLocation` 会显示显式的不可用占位符而不是不存在的路径。
- 单个日志文件达到 1 MiB 时，下次启动会把它轮转为 `devdesk.log.1`（只保留一个旧文件）再新建；这是诊断日志轮转，不涉及用户数据。日志本身不是业务数据或备份。

示例（字段均为真实结构；`reason` 已经过下方脱敏规则）：

```json
{"ts":"2026-12-19T02:30:00.000Z","tsMs":1797647400000,"level":"error","event":"database.initialization_failed","app":"devdesk","appVersion":"0.1.0","os":"windows","context":{"phase":"migrate","reasonCode":"migration-failed","reason":"error returned from database: (code: 1) table persistence_checks already exists","durationMs":"37"}}
```

### 显式脱敏规则（实现于 `src-tauri/src/logging.rs`，写入时强制）

1. **凭据类字段名**：字段名大小写／分隔符不敏感地包含 `password`、`passwd`、`passphrase`、`pwd`、`secret`、`token`、`apiKey`、`authorization`、`cookie`、`credential`、`privateKey`、`accessKey`、`sessionKey`、`bearer` 之一时，值一律写成 `[REDACTED]`，不读取也不保存原值。
2. **Agent 内容类字段名**：包含 `prompt`、`message`、`conversation`、`transcript`、`toolOutput`、`toolResult`、`stdout`、`stderr`、`content`、`summary`、`completion`、`response`、`reasoning`、`output`、`assistant`、`dialogue`、`instruction`、`chat`、`body` 之一时，值一律写成 `[REDACTED]`。这些键在日志 API 层被拦截；本切片不接入任何 Agent 采集，也不把探针内容、任务文本或数据库行值传给 logger。
3. **允许字段里的凭据形态**：对其他字符串值（如 `reason`）执行形状清洗：`scheme://userinfo@host` 的 userinfo；`Bearer …` / `Basic …`；`password=…`、`token: …`、`api_key=…` 等敏感键赋值（包括带引号的值）；`github_pat_…`、`ghp_…`、`gho_…`、`ghu_…`、`ghs_…`、`ghr_…`、`sk-…`、`xoxb-…`、`xoxp-…`、`AKIA…`、JWT `eyJ…` 形态，均替换为 `[REDACTED]`。
4. **路径**：应用数据根写成 `<APP_DATA>`，日志根写成 `<APP_LOG>`，占位符后的路径分隔符统一显示为 `/`（例如 `<APP_DATA>/data/devdesk.db`、`<APP_LOG>/devdesk.log`）。其他绝对路径（Windows 盘符路径、UNC、`/Users/…`、`/home/…`、`/root/…`、`/var/folders/…`、`/tmp/…`）一律从首次出现处到该字段末尾替换为 `<redacted-path>`（保守处理，因为路径可能含空格）。
5. **行与长度**：值中的控制字符（CR/LF/Tab 等）变成空格，保证一个事件只占一行，值不能伪造额外日志记录；字符串值最多 600 个字符，超出后截断并加 `[truncated]`；字段名只保留字母数字与 `_ . -`（最多 64 字符）。
6. **测试证明**：`tests/logging.rs` 覆盖凭据类字段、Agent 对话／消息／转录／工具输出字段、凭据形状、占位符路径（含用户名与临时目录）、多行注入、截断、追加写入、日志目录不可用降级与 UTC 时间格式。`tests/diagnostics.rs` 证明真实数据库失败时的日志仍写入且不含本机路径／用户名。

限制：上述值清洗是模式匹配，是纵深防御而不是允许把任意敏感文本写入日志的许可。新增日志字段只应来自允许清单并附带测试；不要记录探针内容、Agent 正文、工具输出、令牌或数据库业务数据。日志文件是当前 Windows 用户的本机文件，本任务不做加密或上传。

## 启动失败恢复界面（0002）

- `src/StartupGate.tsx` 在渲染应用壳与路由前调用 `get_startup_status`。只有 Rust 启动层真实返回 `{ state: "ready" }` 才渲染 `AppShell`；`{ state: "failed", failure }` 时不显示主导航、不调用健康查询、不显示 READY，而是渲染 `src/pages/StartupRecovery.tsx`。
- Rust 侧 `AppState` 只保存真实初始化的 `Option<Database>` 与 `StartupStatus`。`database()` 在失败时返回错误，不会伪造句柄；`get_startup_status` 只读内存状态；`retry_startup` 会**重新执行** `startup::initialize`（日志 → 打开 → Migration），仍失败就返回新的失败详情，只有成功才替换为 Ready 与数据库句柄。
- 恢复页复用共享 `PageHeader`、`StatePanel kind="error"`、`Button`、`StatusBadge`、`ui.tsx` 控件与 `styles.css` tokens（无第二套设计系统、无第二套导航）。内容：真实失败标题／摘要、按错误分类的恢复步骤、明确“不自动删除／重建数据”的说明、脱敏诊断文本（可聚焦、可选择、可滚动）、原因代码／阶段／日志占位符／发生时间／版本、`重试初始化` 与 `复制脱敏诊断`。
- 错误分类（`startup::recovery_for`）：`permission-denied`、`disk-full`、`database-locked`、`corrupt-database`、`data-directory-unavailable`、`database-open-failed`、`migration-failed`；`stage` 为 `directory` / `open` / `migrate`。每类都带可执行的恢复建议与备份提醒；诊断文本由 Rust 用同一份已清洗的 reason 生成，UI 不自行拼接或补全路径。
- 剪贴板：优先使用官方 `@tauri-apps/plugin-clipboard-manager`（后端 `tauri-plugin-clipboard-manager`；capability 只允许 `clipboard-manager:allow-write-text`），失败时回退 `navigator.clipboard.writeText`，最后回退临时 textarea + `document.execCommand('copy')`；全部失败时显示 `role="alert"` 的手动复制指引（诊断文本始终可手动选择）。`src/clipboard.ts` 与 `src/clipboard.test.ts` 有对应测试。
- 如果 `get_startup_status` RPC 本身失败（例如在普通浏览器直接打开 Vite 页面），`StartupGate` 会让路由渲染，由 Settings 诊断页展示真实的 IPC 读取错误，不伪造健康或 READY。

### 可靠地复现真实数据库失败（测试入口）

`src-tauri/src/startup.rs` 的 `initialize(&StartupPaths)` 与 `AppState::retry_startup` 是 Tauri 启动实际调用的同一路径，测试用真实临时目录触发：

| 故障 | 触发方式（`tests/diagnostics.rs`） | 期望 |
|---|---|---|
| 数据目录不可用 | 在应创建 `data` 目录的位置放普通文件 | `stage=directory`、`code=data-directory-unavailable`、日志仍写入、`AppState::database()` 报错；移走阻塞文件后 `retry_startup()` 真正恢复 Ready |
| 数据库文件损坏 | 写入非 SQLite 字节到 `data/devdesk.db` | `code=corrupt-database`、`database=None`、原文件字节保持不变（不删除／重建） |
| Migration 失败 | 用 SQLx 预先创建冲突的 `persistence_checks` 表并插入一行 | `stage=migrate`、`code=migration-failed`、不产生 Ready、原表与原行仍在 |
| 日志目录也不可用 | 日志路径被普通文件阻塞 | 启动仍返回失败详情；`logLocation` 明确为 unavailable，不 panic |
| 分类矩阵 | `recovery_for` 对权限／磁盘满／锁占用／损坏／迁移等真实错误文本 | 稳定 code 与可执行 advice |

这些测试走应用层 `startup::initialize` / `AppState`，不是给 UI 喂 mock 状态；前端测试（`src/StartupRecovery.test.tsx`）只验证恢复界面、复制、重试与“不伪造 READY”的呈现逻辑。

## Projects：确认本地 Git 工作副本（0003）

0003 的完整行为、schema、只读方法/限制与测试说明见 [docs/design/projects-0003.md](../../docs/design/projects-0003.md)。要点：

- **UI 流程：** `/projects` 接受本机目录的文本路径，或点击“选择目录”使用 Windows 原生目录选择器（0038）→ 选定后只回填路径，不自动扫描 → 点击“扫描工作副本”→ 显示可见 loading → 以独立“候选（未确认）”区域列出真实 Git 证据（规范工作树根、分支/分离 HEAD、工作区计数、最近提交、最近观察时间、remote、共享 remote 仅提示）→ 只有点击候选的“确认为 Project”才持久化。已确认项目列表来自 SQLite；点击项目进入 `/projects/:projectId` 查看详情并手动“刷新观察”。加载/空/错误/不可访问都是真实状态，窄屏单列，复用 `PageHeader`、`StatePanel`、`Button`、`TextField`、`StatusBadge` 与共享 tokens。
- **发现范围：** 递归查找实际 `.git` 标记，以 `git rev-parse --show-toplevel` 的规范工作树顶层为候选根；进入一个工作树后不再向下遍历（monorepo 子目录不会成为候选）；linked worktree 各自为独立候选。默认上限仍为深度 8、目录 5000、工作树 200、warnings 100；symlink/junction/reparse point 不跟随；常见依赖／构建目录按名称过滤；损坏 `.git` 标记、不可读目录和超过上限都会如实显示。0040 已把此处原先的 `truncated` 与逐链接 warning 改为结构化 `coverage`（见文末 0040 节），扫描仍只读，不确认、不删除任何 Project/历史。
- **持久化：** 新迁移 `0002_projects.sql`（SQLx version 2）创建 `projects`、`project_paths`、`project_path_git_snapshots`。内部 UUID、UTC Unix ms；`ProjectPath` 唯一约束是 `(project_id, canonical_path_hash)`；`availability_state/reason` 独立于 Project 的 `ACTIVE/ARCHIVED` 状态。确认在 `BEGIN IMMEDIATE` 事务中按规范路径哈希幂等：重复/并发确认返回同一个已确认 Project，不重复创建 ProjectPath 或重写快照；扫描只更新已确认路径的观察，不创建 Project，不删除任何 Project/ProjectPath。失败时只更新 availability 与原因并保留上次成功快照；目录失联不删除/归档 Project，重新可读后下次扫描或刷新可恢复。本切片不建 ActivityEvent、ProjectRepo、Task、Agent、GitHub 或通知表。
- **只读 Git：** 仅用参数数组调用 `git`（无 shell），带 `--no-optional-locks --no-pager`、`-c core.fsmonitor=false`、`-c core.untrackedCache=false`、`-c gc.auto=0`、`-c maintenance.auto=false`；环境 `GIT_OPTIONAL_LOCKS=0`、`GIT_TERMINAL_PROMPT=0`、`GIT_PAGER=cat`、`LC_ALL=C`，stdin=null，15 秒超时。仅执行 `rev-parse --show-toplevel`、`status --porcelain=v2 --branch --untracked-files=normal --ignore-submodules=none`、`log -1 --no-show-signature --format=%H%x00%s%x00%ct HEAD --`（有 HEAD commit 时）、`remote -v`。不 fetch/不联网/不写 index、refs 或工作树；fsmonitor/untracked cache/可选 index 刷新/auto-gc 都被禁用。**允许的缓存或副作用：无必需项**；`tests/projects.rs` 对工作树和整个 `.git` 逐文件 SHA-256 前后对比，证明字节级未变。观察到的 remote URL 会移除 userinfo 与 query/fragment（`redacted=true`）后再显示/存储；不创建 ProjectRepo 关联。
- **错误与日志：** 新 IPC 错误为结构化 `{ code, message }`（固定文案，不含本地绝对路径或原始 Git stderr）。旧 logger 继续脱敏，并新增 `projects.scan_completed` / `projects.scan_failed` / `projects.confirm_completed` / `projects.confirm_failed` / `projects.refresh_completed` / `projects.refresh_failed` 事件，只含计数、UUID、`created`、`durationMs`、`reasonCode` 等允许字段，不含路径、remote 或凭据。
- **0003 当时边界（0004 已扩展的部分见下一节）：** 原生选择器只用于选目录，仍由用户显式点击扫描；不支持在已确认工作树内再发现嵌套独立仓库（发现停止于工作树根）；不跟随符号链接/重解析点（含部分云盘占位目录）；确认已确认根时返回既有 Project（幂等），不会创建第二个 ProjectPath。重命名/合并/拆分、路径修复 UI、ProjectRepo 确认关联、GitHub 或远程同步、ActivityEvent/通知仍未实现；0004 已增加归档／恢复、显式跨 Project 共享根、显式非 Git 根与移除关联。

## Projects：ProjectPath 身份、共享根、可用性与归档（0004）

0004 的完整语义、schema、IPC、UI 流程、边界与测试见 [docs/design/project-path-lifecycle-0004.md](../../docs/design/project-path-lifecycle-0004.md)。要点：

- **身份与去重：** 沿用真实文件系统 `canonicalize` + SHA-256（大小写／symlink／junction），唯一性仍是 `(project_id, canonical_path_hash)`，不是全局唯一。同一 Project 重复添加同一根是幂等刷新，不新增行；另一个 Project 只能通过显式共享获得独立关联。扫描的 `already_confirmed` 会列出每个共享该根的 Project，共享根不再作为候选；全无有效关联的根可重新被发现并确认成新 Project。linked worktree 与主工作树 hash 不同、各自是独立 ProjectPath；不因共享 common Git dir 或 remote 合并 Project。
- **显式根：** 详情页 `添加路径…` 弹窗让用户选择 `Git 工作副本（登记工作树顶层）` 或 `非 Git 根（当前目录本身作为根）`。Git 根总是解析到 `git rev-parse --show-toplevel`；monorepo 子目录不会制造新路径。非 Git 根只有用户明确确认才登记（扫描从不猜测），若位于任何 Git 工作副本内会被拒绝（`git-worktree-root-required`）；`kind=nonGit` 的 `snapshot` 永远为 null，不显示也不编造分支／提交／remote。
- **共享根：** 详情页 `共享已登记的路径…` 打开可访问的确认弹窗，读取其他 Project（含已归档来源）的有效 ProjectPath 供选择，明确确认后才为本 Project 新增关联；不移动原关联、不合并 Project。双击／并发／别名重复共享幂等；`added=false` 时 UI 明确“未重复添加”。
- **可用性独立：** 扫描范围内与“刷新观察”按 kind 重新验证；Git 只读 `rev-parse/status/log/remote`，非 Git 只用文件系统元数据。目录缺失／外部盘离线只记录 `UNAVAILABLE` 与原因，保留上次快照，不改 `ACTIVE/ARCHIVED`，不删任何 Project／路径／历史；下次成功验证恢复 `AVAILABLE`。共享一个当前不可访问的已登记根会建立 UNAVAILABLE 关联，待验证恢复。
- **归档／恢复：** 详情页按钮打开确认弹窗；只切换 `projects.status`（变化时更新 `updated_at`），不验证路径、不动 availability／快照／任何行。`/projects` 默认只显示 ACTIVE，`显示项目` 筛选可查看 `已归档`／`全部`（真实计数）；已归档卡片可进详情并恢复，归档列表不会把归档数据当作不存在。
- **移除关联：** `移除关联…` 打开确认弹窗；数据库是软移除（`removed_at`、清 `is_primary`），保留 Project、`ACTIVE/ARCHIVED`、其他路径、快照行和所有历史（因此也不触发 0002 的快照 `ON DELETE CASCADE`）。主路径被移除时在同一事务提升最早登记的剩余有效路径；允许移除最后一个路径（Project 仍保留、状态不变、详情显示“这个 Project 暂无关联路径”和添加入口）。再次添加／共享同一根会在原行复活（`added=true`）而不重复。V1 没有 Project 硬删除、级联删除或清空历史入口。
- **Schema：** 新迁移 `0003_project_path_lifecycle.sql`（SQLx version 3）只做加法：`project_paths.path_kind`（默认 `'GIT'`，CHECK `GIT/NON_GIT`）、`project_paths.removed_at`、有效关联索引、部分唯一索引 `idx_project_paths_one_primary`。0001／0002 未改；v1／v2 旧库升级保留全部 Project、路径、可用性、快照与探针（见升级测试）。不新增任何表。
- **IPC：** `set_project_archived`、`add_git_project_root`、`add_non_git_project_root`、`share_project_path`、`remove_project_path`（`api.ts` 对应 `setProjectArchived`／`addGitRootToProject`／`addNonGitRootToProject`／`shareProjectPath`／`removeProjectPath`）；`ProjectPath.kind`、`AddProjectPathResult { project, added }`。错误仍是固定文案 `ProjectError`。
- **只读：** 0004 所有操作只写 DevDesk 元数据；Git 仍仅只读命令（新增的 `probe_git_worktree` 仅 `rev-parse --show-toplevel`）。只读指纹测试对脏工作副本的完整工作树＋`.git` 及非 Git 目录逐文件哈希前后一致。
- **边界：** 不做 Project 合并／拆分、ProjectRepo 关联／remote 同步、Task／ActivityEvent／AgentSession／GitHub／通知、路径修复 UI、自动归档、保留期清理或物理清除。

## Projects：从本地 remote 证据确认 ProjectRepo 关联（0005）

0005 的完整语义、规范化规则、schema、IPC、UI、限制与测试见 [docs/design/project-repo-association-0005.md](../../docs/design/project-repo-association-0005.md)。要点：

- **证据 ≠ 关联：** 本地 Git 快照中的 remote URL 仍是观察证据；详情页新增 `ProjectRepo 关联` 区块，把只读推导的 `remote 候选证据`（规范化地址＋每条 path／remote name／原始已脱敏 URL／观察时间／是否来自上次成功观察）与用户确认的 `已确认的 ProjectRepo 关联` 分开显示。观察、扫描、刷新都不会创建 ProjectRepo；只有点击候选的 `确认关联…` 并在弹窗再次确认才写入。非 Git 根和无 remote 不产生候选；路径不可用保留旧证据并标注「上次成功观察 · 路径当前不可访问」。
- **身份与去重：** 候选身份是 **`(locatorKind, normalizedLocator)`** 二元组（UI 按候选显示类别与地址；确认时把被点击候选的两者原样传 API／IPC，服务端**逐字精确校验，绝不重新规范化已规范化 locator**——避免 `example.com:2222/team/mirror` 这样的显式端口 key 被重新解析成另一个 SCP-like 候选 `example.com/2222/team/mirror`）。`project_repos.id` 是 UUID 身份；`locator_kind`、`repo_url`、`normalized_repo_url` 是用户确认的候选身份与显示元数据，**不是**外部仓库身份，也不合并 Project 或其他 Project 的关联。一个 Project 可确认多个候选（同一 remote 多种 URL 形式归为一个候选，证据全部保留；同字符串不同 kind 是两个独立候选）；同一候选身份可由多个 Project 各自确认，各得自己的 UUID 行（无全局唯一约束）。重复／并发确认同一精确候选身份是幂等无操作（`created=false`，不改写已确认 locator／`updated_at`）；软移除后再次确认复活同一行（保留 `created_at`）。
- **修正／解除：** `修正关联…` 弹窗可从所有已观察的原始 remote URL 选择，或手动编辑地址（保存时按 §设计文档清洗：`scheme://`／protocol-relative `//`／SCP／scheme-less URL 形状去掉 userinfo、query、fragment，明确本地路径保留、仅丢弃 `?` 尾巴）；保留同一 UUID 和 `created_at`，只改这一条关联的地址／类别（由新地址规范化结果决定），不改 Project 名称／状态、ProjectPath、快照或 Git 配置（会更新关联与所属 Project 的 `updated_at` 时间记录，无变化时不更新）；同 Project 内 `(locatorKind, normalizedLocator)` 冲突返回 `project-repo-exists` 且两条都不变。`解除关联…` 是确认后的软移除（`removed_at`）：不删除 Project、ProjectPath、快照、其他关联、其他 Project 数据或未来历史，只更新该关联与所属 Project 的 `updated_at` 时间记录；重复解除幂等；已归档 Project 同样可修正／解除。
- **规范化：** 纯函数 `normalize_remote_locator`／`sanitize_confirmed_locator`（`git.rs`）。网络形式（SCP、ssh://、git://、http(s)://）归为 `host[:port]/path`（小写 host、去 scheme／user、默认端口、尾部 `.git` 与 `/`，保留 path 大小写与非默认端口）；`file://`／本地路径为 `local:<路径>`；不能安全归类的为 `raw:<清洗原文>`（仍可确认的通用候选）。同字符串可跨 kind 出现（如网络 host 为 `local` 且带端口 vs 相对本地路径），故 kind 参与候选身份与唯一索引。仅作候选分组／查重，不做网络验证、不推断仓库身份。
- **尚未远程同步：** 详情页常驻 `远程同步未实现` 徽标与说明。没有 GitHub API／gh／fetch／ls-remote／HTTP／令牌、没有后台任务或通知；0005 当时没有 GitHubRepo／Task／ActivityEvent／AgentSession 表或占位（Task／ActivityEvent 由 0006 新增；GitHubRepo／AgentSession 仍无）。
- **Schema：** 新迁移 `0004_project_repo_associations.sql`（SQLx version 4；round 2 在合并前修订，尚无已发布 v4 数据库）只加 `project_repos` 表与两个索引：`id`、`project_id`（FK ON DELETE RESTRICT）、`provider`（本切片恒 `local`）、`external_repo_id`（预留，恒 NULL；本地复活／修正置 NULL）、`locator_kind`（`NETWORK`／`LOCAL`／`GENERIC`）、`repo_url`、`normalized_repo_url`、`created_at`、`updated_at`、`removed_at`；部分唯一索引 `idx_project_repos_active_locator(project_id, locator_kind, normalized_repo_url) WHERE removed_at IS NULL` 只是同 Project 有效候选身份去重。0001–0003 未改；v3→v4 升级保留全部旧数据（探针、Project、路径、快照、软移除行），旧 remote 只成为未确认候选。未来 0026／0027 可追加 GitHubRepo 与显式外部 ID 关联，不把 URL 当身份。
- **IPC／api：** 命令 `confirm_project_repo(projectId, locatorKind, normalizedLocator)`／`update_project_repo(projectId, repoId, locator)`／`remove_project_repo(projectId, repoId)`（`api.ts`：`confirmProjectRepo(projectId, locatorKind, normalizedLocator)`／`updateProjectRepo`／`removeProjectRepo`）；`Project.repos`／`repoCandidates`、`ProjectRepo.locatorKind`、`ConfirmProjectRepoResult { project, repo, created }`。错误仍为固定 `ProjectError`（新增 `repo-candidate-not-found`／`repo-not-found`／`project-repo-exists`），不含 URL／路径／stderr。
- **测试：** 新增 `src-tauri/tests/project_repo_associations.rs` 12 个真实临时仓库／嵌套子模块／回归测试（含端口-SCP 误配、跨 kind 同字符串、scheme-less／protocol-relative 清洗）+ `git.rs` 3 个规范化单元测试（断言扩展）；`Projects.test.tsx` 新增 11 个 ProjectRepo UI 流程（含精确候选身份回归）；迁移版本断言更新到 4。共 77 前端、76 Rust 测试。

## Tasks：个人看板与原子 `TASK_*` 活动（0006）

> 0007 后记：以下 0006 节保留当时切片范围与验收记录；优先级／截止日期的编辑、校验、显示与排序已由 0007 扩展，API 签名与排序以 [0007 节](#tasks优先级本机日历截止日期与稳定排序0007) 和 [task-priority-due-date-0007.md](../../docs/design/task-priority-due-date-0007.md) 为准。

0006 的完整行为、schema、事件映射、测试与限制见 [docs/design/task-kanban-0006.md](../../docs/design/task-kanban-0006.md)。要点：

- **UI 流程：** `/tasks` 由 `src/pages/TasksPage.tsx` 渲染真实看板（不再是占位页；其余 Overview／Activity／Agents／GitHub 仍诚实显示未接入）。六列固定顺序为 `BACKLOG / TODO / IN_PROGRESS / REVIEW / DONE / CANCELLED`，列头同时显示原始状态、中文标签与真实计数；卡片显示标题、描述、Project 名称或「未关联」、状态徽标，DONE 卡片显示「完成于」时间而 CANCELLED 不显示。每张卡片有带 Task 标题的可访问名称的状态 `SelectField`（`移动 Task「标题」`，六值、键盘可操作、不依赖拖拽或颜色），可任意状态互转；`新建 Task`／`编辑 Task` 弹窗用共享 `Modal`、`TextField`、`TextAreaField`、`SelectField`、`Button` 与既有 tokens。加载、空、读取错误（带重试）、写入 pending 禁用、错误 `role=alert` 与成功 `role=status` 都使用共享控件与真实状态；失败保留全部输入可重试，pending 中取消／Escape 不关闭弹窗。1280 宽为 6 列，≤1180px→3 列、≤860px→2 列、≤560px→1 列，不产生横向文档溢出；真实窗口走查由控制器合并后执行。
- **归属：** Task 直接归属至多一个 Project（`projectId: null` 合法），表单可选「未关联」或任何已确认 Project；归档 Project 仍可选、在选项与卡片上标注「（已归档）」。不自动猜测／分配 Project；Project 列表为空时页面与创建／编辑照常可用并给出提示。Project 列表读取失败时页面显示诚实错误而不是隐藏归属；选择器若遇到未知 Project 会保留当前关联选项。
- **状态与 `completed_at`：** 创建恒为 `BACKLOG`、`completed_at` 为 NULL；进入 DONE 写 `now`，离开 DONE 去任意非 DONE（含 CANCELLED）清空；CANCELLED 绝不带完成时间；DONE 重复移动为 no-op 保留原完成时间，离开后重进写新的完成时间。编辑标题／描述／Project 从不触碰 `status` 或 `completed_at`（DONE 任务保留完成时间）；相同值保存不改 `updated_at`。`priority` 与 `dueDate` 在 schema／DTO 中可空且本切片恒为 NULL（0007 才实现编辑／排序）；`deleted_at` 仅为 0008 预留且 0006 无删除／恢复端点或 UI。
- **事件映射：** 创建 → 恰好一条 `TASK_CREATED`（payload `{"status":"BACKLOG"}`）；任何实际状态变化且目标为 DONE → 恰好一条 `TASK_COMPLETED`（payload 含 `fromStatus`/`toStatus`）；其他实际状态变化（含离开 DONE、跳入 CANCELLED）→ 恰好一条 `TASK_STATUS_CHANGED`；同状态重复移动与非状态编辑不写事件。事件 `source_type='TASK'`、`source_id=Task UUID`、`project_id` 为操作当时归属（后续编辑不改写历史）、`title` 为操作当时标题快照、`occurred_at=collected_at=now`（不同列；用户操作同步确认）、`time_source='user_operation'`、`is_backfilled=0`，`dedupe_key` 唯一（创建用 `task:<id>:created`，流转用 `<EVENT_TYPE>:<taskId>:<eventId>`）。没有定时扫描、没有补造历史、没有 fire-and-forget。
- **原子性：** `TaskRepository` 用短 `BEGIN IMMEDIATE` 事务在同一连接写 Task 行及对应事件；创建与编辑在同一事务内校验非空 Project 存在（不存在返回 `project-not-found` 且不写任何行）。测试用临时 SQLite 触发器让 `activity_events` 插入失败，验证创建、普通流转、进入 DONE、离开 DONE 时 Task 行、`updated_at`／`completed_at` 与事件一起回滚；8 并发重复移动只产生一次变化和一条事件（后续请求在写锁内读到新状态后成为 no-op）。参数化 SQL，不拼接值；无生产 failpoint。
- **Schema：** 新迁移 `0007_tasks.sql`（SQLx version 7；version 6 是并发合并的 0024 `0006_github_auth.sql`，两份加法迁移共存）只做加法：`tasks`（UUID `id`、`title` CHECK 1–200 字符、可空 `description` CHECK ≤10000、`status` 六值 CHECK、可空 `priority` 四值 CHECK、可空 TEXT `due_date`、可空 `project_id` FK→projects **ON DELETE RESTRICT**、`created_at/updated_at`、可空 `completed_at` 与 `(status='DONE')=(completed_at IS NOT NULL)` CHECK、可空 `deleted_at` 预留；状态／项目部分索引）与 `activity_events`（DATA_MODEL §2.9 全部字段、`source_type` 五值 CHECK、`is_backfilled` 0/1 CHECK、`dedupe_key` 唯一索引、project+occurred 与 source+occurred 索引、可空 `project_id` FK→projects RESTRICT）。0001–0006 未改；v5 旧库升级保留所有 probes、Project、ProjectPath、Git 快照、ProjectRepo、Source／SyncRecord／Coverage 行（有升级测试）。不建 TaskLink／通知／AgentSession／GitHubRepo 表。
- **IPC／api：** `list_tasks`、`create_task(title, description, projectId)`、`update_task(taskId, title, description, projectId)`、`set_task_status(taskId, status)`；`api.ts` 为 `listTasks`／`createTask`／`updateTask`／`setTaskStatus` 与 `Task`／`TaskStatus`／`TaskPriority` 类型；错误为固定文案 `TaskError { code, message }`（`invalid-input`／`task-not-found`／`project-not-found`／`database-error`／`database-unavailable`），不回显原始 SQL 错误。`Task` DTO 使用 camelCase；`priority`／`dueDate` 可空且恒为 null。
- **隐私：** Task 标题／描述是允许的 Task 内容，只写数据库；Task 命令不调用 logger，不把标题、描述、Project 名称或原始 SQL 错误写日志；既有 `logging.rs` 脱敏规则与其它调用方未改。
- **测试：** 新增 `src-tauri/tests/tasks.rs` 19 个真实临时 SQLite 集成测试（创建默认值与 DTO、Project 归属与校验、归档 Project、编辑／清空／no-op、全部 30 个有序状态对、重复流转 no-op、完成时间全生命周期、事件字段与历史快照、4 类触发器注入回滚、关闭／重开持久化、8 并发幂等、schema 约束／索引／表集合、v5 旧库升级到最新 v7 保留全部既有数据）；既有迁移版本／表集合断言更新到 7，保留边界断言与「scanner 不创建事件」改为行数为 0。合并 0024 后，表集合同时包含 `github_connection` 与 `activity_events`／`tasks`。新增 `src/Tasks.test.tsx` 12 个测试（加载、空、Task／Project 错误与重试、六列顺序、创建／编辑／清空归属、校验与失败保留草稿／重试、pending 禁止关闭、取消丢弃草稿、任意状态流转与完成视觉、重挂载后读取已持久化状态、归档 Project 标签）；`App.navigation.test.tsx` 增真实 `/tasks` 断言并缩减占位列表，其余 DesktopApi mock 补四方法。合并时 Task 测试为 93 前端；合并 0024 后组合套件全部通过。Rust 合并时 105 项，组合后全部通过。
- **边界：** 不做 0007 的优先级／截止日期编辑与排序、0008 的逻辑删除／恢复、TaskLink（0020 起）、Activity 时间线／查询 API、通知、筛选／搜索／分页／拖拽；不修改 PRD／ADR。真实 Tauri／WebView2 窗口启动与 1280／500 宽度实机走查按约束留给控制器合并后执行。

## Tasks：优先级、本机日历截止日期与稳定排序（0007）

0007 的完整行为、校验规则、排序 tie-breaker、API、测试与限制见 [docs/design/task-priority-due-date-0007.md](../../docs/design/task-priority-due-date-0007.md)。要点：

- **无新 migration：** 复用 `0007_tasks.sql`（SQLx version 7）中已预留的可空 `tasks.priority`（CHECK 四值）与 `tasks.due_date`（可空 TEXT）；未修改 0001–0008，没有 version 9；当前最新 schema 仍是 0025 已有的 version 8（`0008_github_sync_repositories.sql`，本切片未触碰 GitHub 逻辑）。
- **优先级：** 创建／编辑弹窗原生 `select`（`未设置` + `LOW · 低` / `MEDIUM · 中` / `HIGH · 高` / `URGENT · 紧急`），默认并清空为 `null`（未设置，不是 LOW）；没有自定义优先级。服务端仅接受精确四个大写值或 null；其它值返回 `TaskError { code: "invalid-priority", message }` 且不写库；既有 DB CHECK 为第二道防线。
- **本机日历日期：** 原生 `<input type="date">` +「清空日期」按钮；空值发送 `null`。服务端只接受 `YYYY-MM-DD` 的真实公历日期（ASCII 4 位年 0001–9999、2 位月／日，闰年规则，无时刻／时区／非规范格式），精确空串→NULL，不做 trim；非法值返回 `{ code: "invalid-due-date", message }`，不存部分更新。日期原样作为 TEXT 保存，卡片用 `<time dateTime="YYYY-MM-DD">YYYY-MM-DD</time>` 原样显示；不创建 `due_at`，不通过 `new Date('YYYY-MM-DD')`。不提供提醒、临近截止／逾期警示或剩余天数。
- **确定性排序：** 优先级权重降序 `URGENT(4) > HIGH(3) > MEDIUM(2) > LOW(1) > 未设置(0)` → `due_date` 升序（未设置最后）→ `created_at` 升序 → `id` 升序。`TaskRepository::list_tasks` 的 SQL 与 `TasksPage` 的 `sortTasks` 一致；加载、创建、编辑、状态移动与重挂载后都重排；六列状态顺序固定，DONE／CANCELLED 无排序特例。
- **编辑与事件：** 优先级／日期编辑与标题／描述／Project 一起原子更新；同值 no-op 不改 `updated_at`；真实变化才更新 `updated_at`；不触碰 `status` / `completed_at`（DONE 保留完成时间），不新增 ActivityEvent，不改写历史事件。`TASK_CREATED` payload 保持 `{"status":"BACKLOG"}`；既有 `TASK_STATUS_CHANGED` / `TASK_COMPLETED` 与来源归属语义不变。`createTask` / `updateTask` 增加 `priority`、`dueDate` 参数（null 可清空），`list_tasks` 返回新顺序。
- **Schema 边界：** `due_date` 的格式在应用服务写入时校验；未加 DB CHECK / migration，绕过应用的 raw SQL 写入不在本切片保障范围。`priority` 的 DB CHECK 仍有效。
- **测试：** `tests/tasks.rs` 27 个临时 SQLite 集成测试（新增 8 个：全优先级与日期边界、非法值零写入、设置／清空／no-op、无部分更新、DONE／事件历史、21 条排序矩阵、编辑／流转后排序、关闭重开持久化）＋ `tasks.rs` 5 个单元测试；`Tasks.test.tsx` 19 个（新增 7 个：未设置与控件、创建、设置／清空、服务端日期错误保留草稿重试、排序矩阵、live 创建／编辑／移动／重载、跨时区显示）。最终：前端 118 个测试通过（10 文件）；Rust 138 个测试通过（lib 17 + 集成 121）；`pnpm --dir apps/desktop build`、`cargo fmt -- --check`、`cargo clippy --all-targets -- -D warnings` 均通过。真实 Tauri／WebView2 走查仍由控制器合并后执行。

## Tasks：逻辑删除、恢复与历史保留（0008）

0008 的完整行为、事件映射、Activity 可见性读取契约、测试与限制见 [docs/design/task-soft-delete-0008.md](../../docs/design/task-soft-delete-0008.md)。要点：

- **无新 migration：** 复用 `0007_tasks.sql` 的 `tasks.deleted_at`（可空 UTC ms，CHECK `deleted_at IS NULL OR deleted_at >= 0`）；未修改任何 migration，未新增表／索引／TaskLink 占位；当前最新 version 仍是 0026 的 version 9（`0009_github_repos.sql`）。
- **生命周期：** 实际删除写 `deleted_at = now` 与 `updated_at = now`，保留其余全部字段（`status`／`completed_at` 不变，DONE 仍完成、CANCELLED 仍取消、不产生完成事件）与同一 SQLite 行；实际恢复清 `deleted_at`、写 `updated_at = now`，保留同一 UUID／状态／Project／优先级／日期／`created_at`／`completed_at`，按原四级排序回到原列原位。重复删除／恢复 `changed:false`、不写库不改时间戳不追加事件；恢复后再删除是新操作（新 `deleted_at`／事件，同一行）。未知／空白 ID 返回 `task-not-found`；`update_task`／`set_task_status` 对已删除 Task 返回 `task-not-found` 不复活。
- **事件与原子性：** 实际删除／恢复各与 Task UPDATE 在同一个 `BEGIN IMMEDIATE` 事务中写恰好一条 `TASK_DELETED`／`TASK_RESTORED`：`source_type='TASK'`、`source_id=Task UUID`、`title`／`project_id` 为操作时快照、payload 仅 `{"status":"<当前枚举>"}`、`occurred_at=collected_at=now`、`time_source='user_operation'`、`is_backfilled=0`、dedupe `<EVENT_TYPE>:<taskId>:<eventId>`。测试用临时 `RAISE(ABORT)` 触发器让事件插入失败，验证删除与恢复两个方向的 Task 行／时间戳／事件一起回滚并可重试成功。原有 0006／0007 事件与签名不变；重复 no-op 无事件。
- **可见性：** `list_tasks` 及看板六列／计数只含 live Task（0007 排序不变）；新增 `list_deleted_tasks` 仅返回已删除 Task，按 `deleted_at DESC, id ASC`；两者不交。删除成功后看板即时移除并重算总数与 DONE 数；恢复后同一 UUID 回到原列原排序。后续 Overview／Needs Attention／TaskLink 查询必须使用同一 `deleted_at IS NULL` 约定（本切片不实现这些页面／不建 TaskLink 表）。
- **默认可见 Activity 读取：** 新增通用 Rust `activity::list_visible_activity_events`（`activity_repository::ActivityRepository::list_visible_events`，typed camelCase `ActivityEvent`）；`TASK_*` 事件仅在其 Task 存在且 `deleted_at IS NULL` 时返回，删除期间全部隐藏、恢复后同一批原始行（id／title／payload／occurred_at／collected_at）原样重新可见；所有非 TASK 来源（GIT／GITHUB／AGENT／SYSTEM）始终可见，即使 `source_id` 与已删除 Task UUID 相同。排序：已知 `occurred_at DESC`（再 `collected_at DESC`、`id ASC`），未知 `occurred_at` 最后。**本切片不注册 Activity IPC、不建 0009 的页面／时间线／日期范围。**
- **IPC／typed API：** `list_deleted_tasks`→`listDeletedTasks(): Promise<Task[]>`；`delete_task(taskId)`→`deleteTask`；`restore_task(taskId)`→`restoreTask`；后两者返回 `TaskLifecycleResult { task, changed }`。`Task` 新增可空 `deletedAt`（live 为 null）。错误仍为固定 `TaskError`，未新增 code。
- **UI：** 每张 live 卡片新增「删除」ghost 按钮（可访问名称 `删除 Task「标题」`）→ 共享 Modal「删除 Task？」确认（说明可恢复、历史保留、无物理删除／清理入口；取消／pending 禁用／Escape 遮罩阻止／失败保留可重试）→ 成功移除卡片与计数。页头新增「已删除 Task…」按钮（不新增导航）→ 共享 Modal「已删除 Task」按需加载：loading／error+重试／empty／列表；每行显示标题、原状态徽标、优先级、截止日期、Project、删除时间与「恢复」按钮（`aria-label=恢复 Task「标题」`），pending／失败／重试／成功移除条目并回到原列原位。复用共享控件／tokens，无新色值／远程资源；≤560px 纵向铺满。
- **测试：** `tests/tasks.rs` 38 个（新增 11 个 0008 真实临时 SQLite 测试：字段保留与重开、DONE／CANCELLED、恢复原排序／身份、已删除列表顺序、幂等与再删除、事件快照与 payload、双向失败注入回滚重试、可见历史隐藏／原样重现、非 TASK 与排序、8 并发幂等）；`Tasks.test.tsx` 25 个（新增 6 个：确认／取消／成功计数、删除 pending／错误／重试、已删除面板 loading／empty、错误重试与元数据／防御过滤、恢复原列原排序、恢复 pending／错误／重试）；其余四个 `DesktopApi` mock 补新方法。最终前端 142、Rust 167 测试通过；`pnpm --dir apps/desktop build`、`cargo fmt -- --check`、`cargo clippy --all-targets -- -D warnings` 通过（真实 Tauri 窗口仍由控制器合并后走查）。

## Activity：只读时间线与本地日期范围（0009）

0009 的完整行为、范围语义、未知发生时间处理、事件映射、API、测试与限制见 [docs/design/task-activity-timeline-0009.md](../../docs/design/task-activity-timeline-0009.md)。要点：

- **只读页面：** `/activity` 由 `src/pages/ActivityPage.tsx` 渲染，不再是占位页；`PLACEHOLDER_KEYS` 与 `PlaceholderKey` 只剩 `overview / agents`。仍在唯一 `AppShell`／既有 Activity 导航内，复用 `PageHeader`、`StatePanel`、`Button`、`StatusBadge`、`TextField` 与既有 tokens；新增 `.activity-*` 仅布局，无新色值、依赖或远程资源。卡片／时间线内没有任何按钮，只有页头只读「刷新 Activity」、范围按钮与错误「重试」。
- **新 IPC 与查询复用：** Tauri 命令 `list_activity_events()`（无参数）→ `activity::list_visible_activity_events` → `ActivityRepository::list_visible_events`；后两层查询／排序与 0008 完全一致（未改 `activity_repository.rs`、未复制可见性谓词）：逻辑删除 Task 的全部 `TASK_*` 事件隐藏、恢复后原行重现、孤儿 TASK 隐藏、非 TASK 来源不受 Task 删除影响。`api.ts` 新增 `ActivityEvent` 与 `listActivityEvents(): Promise<ActivityEvent[]>`。数据库不可用时返回 `TaskError { code: "database-unavailable", message: "本地数据库尚未就绪，无法读取 Activity。" }`，其他数据库错误用固定 Activity 文案；无 migration、无新字段、无新事件生产者、无写 API。
- **本地日历范围：** 默认 Today = 今天本地 00:00 至明天本地 00:00；Yesterday = 昨天本地 00:00 至今天本地 00:00；This Week = 本地周一 00:00 至下周一 00:00（周一为起点、整周）；Custom Range 为两个本地日历日期（均含）→ `[from 00:00, to 次日 00:00)`。所有边界用本地 `Date` 字段与本地日历加减（DST 安全，不用 UTC 日期）；空／畸形／`from > to` 的自定义范围显示 `role="alert"` 错误且不渲染结果。范围切换只在内存中过滤，不重新查询、不写库；当前范围通过 `aria-pressed`、可见摘要与本地时区名称表达。
- **分桶与排序：** 已知 `occurredAt` 事件按本地日期分到 `section.activity-day[data-date]`，日期组新→旧；组内 `occurredAt DESC → collectedAt DESC → id ASC`（与 0008 SQL 一致，前端再防御性稳定排序）。日期标题“今天 ·／昨天 · 日期 · 周X”。未知 `occurredAt` 事件（含异常非有限值）**不进入任何日期桶、不填充 occurredAt、不计入范围确认计数**，始终显示在独立的「发生时间未知 · 仅检测到」分区，按 `collectedAt DESC → id ASC` 排序，以 `collectedAt` 的本地时间作「检测到（DevDesk 确认时间）」并保留 `发生时间未知` 文本（无 occurred `<time>`）。范围无已知事件时显示 `StatePanel kind="empty"`：「所选范围内没有已确认发生时间的记录…这不代表没有发生」，如有未知观察会说明其数量且不计入本范围。
- **事件呈现：** 每条显示来源标签＋raw `sourceType`、Project、raw `eventType`、`发生时间`、`DevDesk 确认时间`（或“检测到（DevDesk 确认时间）”）、可选 `timeSource`、来源对象 ID。Project 来自真实 `listProjects()`：名称、归档追加「（已归档）」、null→「未关联 Project」、找不到→「未知 Project（未在 Project 列表中找到）」且事件不消失；`listActivityEvents()` 或 `listProjects()` 任一失败显示真实 `StatePanel kind="error"`＋「重试」并重读两者。`isBackfilled` 显示「历史回填」徽标＋说明，不标成实时。Task 五种 `TASK_*` 映射：创建（初始状态）／状态变更（双方本地化 `FROM · 中文 → TO · 中文`）／完成（from → DONE）／删除（可恢复，删除时状态）／恢复（恢复时状态）。畸形 payload 不崩溃、不显示原始 JSON、不编造状态，降级到标题快照＋事件类型动作＋“状态数据不完整／未知”；未知 `TASK_*` 类型与非 TASK 未来来源（GIT／GITHUB／AGENT／SYSTEM 等）只用存储的标题、来源、raw 类型、描述（非 TASK 不套用 Task payload 语义），没有 AI 摘要或评分。
- **可访问性与响应式：** 范围组 `role="group"`、按钮 `aria-pressed`、原生 date 输入有可见 label／hint、错误 `role="alert"`、计数 `role="status"`；事件卡是 `article`，`aria-label` 含动作、标题、来源、发生时间（同一 Task 标题的多条事件可区分），`data-event-id` + 事件 UUID 作为 key；标题层级唯一 h1→h2→h3。≤760px／≤560px 下范围按钮换行、自定义日期单列、卡片标题与元数据 `flex-wrap`、长字符串 `overflow-wrap:anywhere`，无固定宽度横向溢出（CSS 规则＋jsdom 结构测试；真实 500px 窗口走查仍由控制器合并后执行）。没有午夜自动刷新定时器；跨零点后的标签／范围在下一次重渲染（范围切换或刷新）时重算。
- **测试与结果：** `activityModel.test.ts` 16 个纯本地日历／分桶／排序／DST 边界测试；`activityFormat.test.ts` 9 个事件映射／畸形 payload／未来来源测试；`Activity.test.tsx` 14 个页面测试（加载／错误／重试／空、默认 Today、范围边界、自定义日期校验、确定性排序、未知区始终独立且无 occurred `<time>`、五种 Task 事件、畸形与未知 payload、通用未来来源与 Project 上下文、重复切换＋3 次刷新不重复且不调用写 API、键盘／窄屏 CSS 守卫）；`App.navigation.test.tsx` 占位用例缩减为 Overview／Agents 并新增真实 `/activity` 路由用例；其余完整 `DesktopApi` mock 补 `listActivityEvents`。`tests/tasks.rs` 38→39（新增 `visible_activity_read_is_repeatable_pure_and_hides_then_restores_original_history`：三次读结果与事件计数不变、未知时间保持 NULL、删除隐藏后恢复原行，并编译期引用新命令）。**最终：前端 14 文件 181 测试通过（新增 39）；Rust 168 测试通过（lib 17 + 集成 151）；`pnpm --dir apps/desktop build`、`cargo fmt -- --check`、`cargo clippy --all-targets -- -D warnings` 通过**；`TZ=America/New_York` 下三个 Activity 前端文件 39 测试同样通过。TDD：纯模型与页面的新模块在实现前分别以 import 解析失败红灯确认，修正测试自身的断言问题后全绿；Rust 新测试验证的是 0008 已绿的读取边界＋薄命令，未单独观察到产品红灯（详见设计文档 §8.3）。未启动真实 Tauri／WebView2。

## Git 提交回填与新提交 Activity（0010）

0010 的完整设计、边界、事务与已知限制见 [docs/design/git-commit-history-0010.md](../../docs/design/git-commit-history-0010.md)。要点：

- **首次有界回填：** 内部固定值为最近 **30 天**（`GIT_HISTORY_BACKFILL_WINDOW_MS = 2_592_000_000`）且最多 **200 条**（`GIT_HISTORY_BACKFILL_MAX_COMMITS`）当前已验证 HEAD 可达的本地提交。下界是 `committer_at >= now - 30 天`（**含 cutoff**），无上界（未来时钟偏差的 committer 时间原样保留、不夹到 now）；先按 Git `log -n 200` 新→旧取候选再过滤窗口下界。更老、条数之外与初始不可达的其他分支／tag／remote 历史不导入。unborn HEAD 成功建立空基线且不写事件。初始回填每条 `is_backfilled=1`、`time_source='git_committer'`、`occurred_at` 是 `%ct` 的 UTC 毫秒（不取 author 时间）、`collected_at=now`；commit body、author 身份／邮箱不读取不保存。
- **持久 model：** 新 migration `0012_git_commit_history.sql`（SQLx version **12**，只加两张表；version 11 是并发合并的 0029 `0011_github_issues.sql`，两迁移共存）创建 `project_path_git_commit_cursors`（每 ProjectPath PK、可空 `last_observed_head_oid`＝unborn、`backfill_completed_at` 首次成功基线、`last_success_at`、`generation`、时间戳；OID CHECK 40/64 位小写 hex 或 NULL）与 `project_path_git_commit_baseline_anchors`（首次观察时本地 `refs/heads` tips＋detached HEAD，仅用于后续排除已存在历史；最多 256 个）。两表 FK→`project_paths(id)` 均 `ON DELETE RESTRICT`；软移除／不可用不删除游标、anchors、事件。未改任何既有 migration 或表。
- **增量与幂等：** 后续采集读取 `git log -z --reverse <validated-head> ^<last-observed-head> ^<baseline-anchor>...`，**不使用 `--since` 时间窗口**，因此新提交 committer 时间异常偏旧／未来仍会被发现；基线后新提交 `is_backfilled=0`，`occurred_at` 仍取 committer 时间、`collected_at` 为观察时 now。无变化重刷仅推进 `last_success_at`／coverage confirmation／generation，不写／不改事件。分支切换／merge／rewrite 旧 OID 不重复、旧事件保留；merge 新带入提交逐条记录。事件 dedupe key 为 `git_commit:<project_id>:<oid>`（既有唯一索引 + `ON CONFLICT DO NOTHING`，旧行绝不重写）；同一 Project 的主 worktree／linked worktree 只一条，显式共享根到多个 Project 时每个 Project 各有一条归因事件。collector 只读、不写库。**常规 GC 风险：** 固定基线 anchors 是 commit OID；reset／rebase／删分支后旧 tip 若经常规 reflog 过期与 `git gc` 被剪除，之后采集会把缺失 anchor 传给 `git log` 而 fail-closed（coverage 未刷新、cursor／事件不推进，不静默成功），当前无自动 anchor 修复路径。
- **解析与只读：** 仍用 `git.rs` 同一安全参数／环境／15 秒总超时与无 shell 参数数组；输出上限是真正的流式上限（评审整改 I-1）：stdout/stderr 同时用固定 8 KiB chunk 增量读取，每个管道最多保留 16 MiB，下一 chunk 超过上限即不复制、kill 子进程并 `wait` 回收，返回既有 `git-output-too-large`；超时同样 kill/回收。峰值保留量最多两个流各 16 MiB（约 32 MiB）加固定 chunk 开销，不再由 `Command::output()` 全量缓冲后检查；新增只读命令仅 `for-each-ref --format=%(objectname) refs/heads` 与 `log -z --no-show-signature --no-color --format=%H%x09%ct%x09%s ...`（原始 stdout 字节）。NUL 分隔记录、前两个 TAB 分字段、主题为剩余字节（可含 tab／换行／控制字符）；整批拒绝截断／非 hex／非 40/64 位／非法时间。`sanitize_commit_title` 折叠 Unicode 空白／控制／双向零宽字符、截断到 200 scalar 加 `…`、空主题存 `（无提交主题）`。真实 SHA-1/SHA-256 仓库、特殊主题、以及脏工作树＋完整 `.git` 逐文件 SHA-256／`git show-ref` 前后相同的只读指纹测试均覆盖。不 fetch、不读取或写入 remote、不写 refs／index／worktree／objects。
- **Source 集成与原子性：** `refresh_source("git")`、`refresh_project`、`scan_directory` 的已验证 Git 路径最终都走共享 `record_git_path_refresh`。它读取 cursor → 只读采集 → 单短 `BEGIN IMMEDIATE` 事务中依次写该批全部 `GIT_COMMIT_CREATED`、cursor／anchors 与 `SourceRepository::insert_sync_in` 的 Git SyncRecord＋coverage。某路径只读采集失败或 generation 冲突只记该路径 `refreshed=0` 与固定原因、不写事件／不推进 cursor；其余路径可成功，结果 `PARTIAL`／`FAILED` 如实。任何 SQL 错误（含事件、cursor、anchors、SyncRecord、coverage 插入）整事务回滚并返回 `database-error`，不写成功 SyncRecord／coverage。已有 snapshot／availability 写入在事务前（沿用 0004 边界，不声称 snapshot+commit 原子）；health／TTL／coverage 的 0011 语义不变，无新 Source、命令或调度器。
- **Activity UI：** `activityFormat.ts` 只对 `GIT` + `GIT_COMMIT_CREATED` 增加聚焦映射：标题 `提交「<存储主题>」`，详情 `提交哈希 <sourceId 前 8 位>`（仅接受 40/64 hex；不合法不编造哈希），空标题显示安全占位；其他来源／事件仍通用降级，Task 与未知时间规则不变。复用现有回填徽标“历史回填”与说明、独立的 committer 发生时间／DevDesk 确认时间、`git_committer`、Project 归因与本地日期桶；历史提交按历史日期落入范围而非“今天”，真实新提交不显示历史回填。无新样式／tokens／写 API／按钮。
- **测试：** 新增 `tests/git_commit_history.rs` **18** 个真实临时仓库／SQLite 集成测试（窗口 cutoff 边界、200 条上限、committer vs author 时间与时区、无变化重刷、窗口外新提交、unborn、不可用／soft remove、事件／cursor／SyncRecord 触发器注入回滚与重试、两路径部分 coverage、全文件 SHA-256 只读指纹、SHA-256 特殊／空／长主题、共享根与 linked worktree、分支切换与 reset/rewrite、v10→v11 升级、schema 约束／RESTRICT FK、256/257 baseline-anchor 边界与重试、coverage-INSERT 触发器回滚）；新增 3 个 parser／sanitizer、2 个流式输出（bounded reader 小限制不消费全流、真实 Git 大输出小限制提前终止）与 1 个 stale-generation/重试单元测试；更新前端 `activityFormat.test.ts`（11）与 `Activity.test.tsx`（15）及 Rust 既有迁移版本／表集合／日志 context 断言。详细清单与最终结果见设计文档 §8 和任务报告。

## 分层

```
React App（StartupGate → AppShell → 页面；只调用 typed invoke 包装）
  → Tauri IPC commands（get_startup_status / retry_startup / get_database_health / 探针 / projects / sources / tasks / activity 命令）
    → application（健康检查 / 探针验证 / UTC 毫秒）、projects、sources、tasks 与 activity（只读）应用服务
    → repositories / project_repository / source_repository / task_repository / activity_repository / git_commit_repository（参数化 SQL）；git（只读 Git CLI 适配器）＋ git_commit_history（只读历史 collector）
      → SQLite（%APPDATA%\com.devdesk.desktop\data\devdesk.db）
  startup（Logger → initialize_database → migration；失败分类与诊断）
```

- `src-tauri/src/database.rs`：数据目录、SQLite 连接池、SQLx Migrator，以及带 `phase` 的 `DatabaseInitError`。
- `src-tauri/src/repositories.rs`：查询健康指标与持久化探针。
- `src-tauri/src/application.rs`：健康判定、输入验证与业务编排。
- `src-tauri/src/git.rs`：只读 Git CLI 适配器/工作树发现器（porcelain v2 解析、remote 清洗/规范化、共享 remote 提示、路径规范化/哈希、有界发现；0005 的 `normalize_remote_locator`／`sanitize_confirmed_locator` 纯函数；含纯函数单元测试）。
- `src-tauri/src/projects.rs`：Projects 应用服务（`list_projects` / `get_project` / `scan_directory` / `confirm_candidate` / `refresh_project` 与 0004 的 `set_project_archived` / `add_git_root` / `add_non_git_root` / `share_registered_path` / `remove_project_path`、0005 的 `confirm_project_repo` / `update_project_repo` / `remove_project_repo` 与派生候选 `compute_repo_candidates`／`enrich_project`、日志 helper）。
- `src-tauri/src/project_repository.rs`：`ProjectRepository`（Project/ProjectPath/Git 快照 SQL、原子观察更新、`BEGIN IMMEDIATE` 幂等确认、添加／共享／复活、软移除与主路径提升、归档状态；0005 的有效 ProjectRepo 读取、幂等确认／复活、原地修正、软移除）。
- `src-tauri/src/sources.rs`：0011 的 Source 健康／TTL／刷新编排；0010 让 `record_git_path_refresh` 在现有路径验证后调用历史 collector，并在单事务中持久化提交事件、cursor／anchors、SyncRecord 与 coverage；`src-tauri/src/source_repository.rs` 提供 `insert_sync_in` 等参数化 SQL。`src-tauri/src/git_commit_history.rs` 是只读 Git 提交 collector（常量 30 天／200 条、NUL 解析、committer 时间、主题规范化）；`src-tauri/src/git_commit_repository.rs` 拥有 cursor／anchor／事件写入和 generation 乐观并发检查。
- `src-tauri/src/tasks.rs`：Task 应用服务（`list_tasks` / `create_task` / `update_task` / `set_task_status`，0008 新增 `list_deleted_tasks` / `delete_task` / `restore_task` 返回 `TaskLifecycleResult { task, changed }`；0006 的标题 trim 与 1–200 字符校验、描述空白→NULL 且 ≤10000 字符、Project ID 规范化、`TaskError` 固定文案；0007 新增严格优先级解析与公历日历日期校验／`invalid-priority`／`invalid-due-date`，全部字段校验先于事务、无部分写入）。不调用 logger。
- `src-tauri/src/task_repository.rs`：`TaskRepository` 与 `TASK_*` 事件写入（`BEGIN IMMEDIATE` 单事务：Task 行 + 对应事件；Project 存在性在同一事务校验；同状态不写库；`completed_at` 与六状态映射；`TASK_CREATED`／`TASK_STATUS_CHANGED`／`TASK_COMPLETED`；0008 新增 `list_deleted_tasks`（`deleted_at DESC, id ASC`）、幂等 `delete_task`／`restore_task` 与 `TASK_DELETED`／`TASK_RESTORED` 原子事件，`deleted_at` / `updated_at` 只在真实操作写，其余字段全部保留；0007 在创建／更新的同一 UPDATE／INSERT 中写 `priority` / `due_date`，同值 no-op 覆盖全部可编辑字段；`list_tasks` 仅 live 且按优先级→日期→created_at→id 排序；参数化 SQL；无生产 failpoint）。
- `src-tauri/src/activity.rs`：Activity 通用只读服务 `list_visible_activity_events(&Database)`（0008 提供的可复用读取边界；0009 由 `commands::list_activity_events` 暴露为无参数 typed IPC，数据库错误映射为固定 Activity 文案，查询／签名不变）；`src-tauri/src/activity_repository.rs`：**0009／0010 未修改**；`ActivityRepository::list_visible_events`（`TASK` 事件按其 Task 的 `deleted_at IS NULL` 过滤，非 TASK 来源始终保留；`occurred_at DESC` 已知时间在前、未知最后，再 `collected_at DESC`、`id ASC`；只读、不改历史）仍是唯一可见性／排序规则，0010 的 Git 事件自动进入该查询。
- `src-tauri/src/logging.rs`：本地 JSON Lines 日志与写入时的脱敏规则（不依赖数据库／网络）。
- `src-tauri/src/startup.rs`：启动编排、失败分类与恢复建议、脱敏诊断文本、`StartupStatus` 序列化契约。
- `src-tauri/src/commands.rs`：IPC 适配；`lib.rs` 组装 Tauri、剪贴板插件、`AppState` 与启动。
- `migrations/0001_initial.sql`：`persistence_checks` 表（未修改）；`migrations/0002_projects.sql`：0003 的 `projects`、`project_paths`、`project_path_git_snapshots`（未修改）；`migrations/0003_project_path_lifecycle.sql`：0004 的 `path_kind`、`removed_at` 与索引（只做加法）；`migrations/0004_project_repo_associations.sql`：0005 的 `project_repos` 表、有效关联索引与同 Project 去重部分唯一索引（只做加法）；`migrations/0005_sources.sql`：0011 的 `sources`、`source_sync_records`、`source_sync_coverage`（未修改）；`migrations/0006_github_auth.sql`：0024 的 GitHub 授权元数据表（未修改）；`migrations/0007_tasks.sql`：0006 的 `tasks`（含 0008 使用的可空 `deleted_at`）与 `activity_events` 表、CHECK 约束、RESTRICT 外键与索引（只做加法）；`migrations/0008_github_sync_repositories.sql`：0025 的 GitHub 同步仓库选择表（未修改）；`migrations/0009_github_repos.sql`：0026 的 GitHubRepo 表（未修改）；`migrations/0010_github_pull_requests.sql`：0028 的 GitHub PR 表与分页游标表（未修改）；`migrations/0011_github_issues.sql`：0029 的 GitHub Issue 表与分页游标表（未修改）；`migrations/0012_git_commit_history.sql`：0010 的 `project_path_git_commit_cursors` 与 `project_path_git_commit_baseline_anchors`（只做加法，OID CHECK、generation、RESTRICT FK）。Migration 已发布后只能追加；当前最新 version **12**（共 12 个 migration）；0012 是 0010 在合并时顺延后新增的 migration，既有 0001–0011 均未修改。
- `src/api.ts`：前端唯一 IPC 入口（含 `StartupStatus` / `StartupFailure` 类型）；`src/clipboard.ts`：分层剪贴板适配。
- `src/StartupGate.tsx`、`src/pages/StartupRecovery.tsx`：启动门禁与失败恢复页。
- `src/pages/DiagnosticsPage.tsx`：Settings 真实健康页与持久化探针。
- `src/pages/ProjectsPage.tsx`、`ProjectDetailPage.tsx`、`ProjectLifecycleModals.tsx`、`ProjectRepoSection.tsx`、`ProjectRepoModals.tsx`、`ProjectEvidence.tsx`、`projectFormat.ts`：Projects 扫描/候选/确认/列表（活跃／已归档筛选）/详情，以及添加路径、共享、归档／恢复、移除关联的确认弹窗与共享格式化；0005 的 ProjectRepo 确认关联／候选证据分区与确认／修正／解除弹窗。
- `src/pages/TasksPage.tsx`：真实 Task 看板（六列、卡片与状态选择、创建／编辑弹窗、加载／空／错误、pending／错误／成功反馈）；0007 新增优先级 select、原生日期输入与「清空日期」、卡片「未设置」元数据、前后端一致的确定性 `sortTasks`；0008 新增卡片「删除」确认弹窗（可恢复／历史保留文案、pending／失败重试）、页头「已删除 Task…」入口与已删除面板（loading／error+重试／empty／列表／逐项恢复 pending／错误／成功）、`sortDeletedTasks`（`deletedAt DESC, id ASC`）与防御性 live-only 过滤；`loadBoard` 排除 `deletedAt !== null` 行；使用共享 `PageHeader`、`StatePanel`、`Modal`、`TextField`、`TextAreaField`、`SelectField`、`Button`、`StatusBadge` 与既有 tokens。
- `src/pages/ActivityPage.tsx`、`activityModel.ts`、`activityFormat.ts`：0009 只读 Activity 时间线（范围面板／自定义 date 输入／摘要、加载／错误+重试／空、日期分组与未知时间分区、事件卡）；`activityModel.ts` 是本地日历范围解析、日期键、排序比较器、分桶的纯函数；`activityFormat.ts` 是受控 `TASK_*` payload → 可读文案／降级映射，0010 另对 `GIT_COMMIT_CREATED` 映射 `提交「<存储主题>」` 与校验后 8 位 `提交哈希`。页面只调用 `listActivityEvents` 与 `listProjects`，不访问 SQLite、无写 API。
- `src/App.tsx`、`AppShell.tsx`、`navigation.ts`、`ui.tsx`、`ui.css`、`styles.css`：唯一应用壳、路由、共享控件与 tokens。
- 测试：`src/App.test.tsx`（0001 健康页原行为）、`App.navigation.test.tsx`（0037 导航；`/projects`、`/tasks`、`/activity`、`/github` 为真实页面，Overview／Agents 仍为诚实占位；新增真实 `/activity` 用例）、`ui.test.tsx`（10）、`StartupRecovery.test.tsx`（恢复／复制／重试）、`clipboard.test.ts`、`Projects.test.tsx`（39 个 Projects 前端测试，含 0005 的 11 个 ProjectRepo 流程）、`Tasks.test.tsx`（**25** 个 Task 看板测试：0006 的 12 个 + 0007 新增 7 个 + 0008 新增 6 个）、`activityModel.test.ts`（**16**）、`activityFormat.test.ts`（**11**）、`Activity.test.tsx`（**15**）；`src-tauri/tests/database.rs`（6）、`logging.rs`（10）、`diagnostics.rs`（6）、`dialog_permission.rs`（1）、`installer_config.rs`（3）、`projects.rs`（14 个真实临时 Git 仓库/升级/日志测试）、`project_path_lifecycle.rs`（12 个 0004 生命周期集成测试）、`project_repo_associations.rs`（12 个 0005 ProjectRepo／嵌套子模块／升级／评审回归集成测试）、`sources.rs`（10）、`git_commit_history.rs`（**18** 个 0010 真实仓库／SQLite 提交历史集成测试）、`tasks.rs`（**39** 个 Task／原子活动／v5 升级／0007 优先级日期排序／0008 逻辑删除恢复／0009 只读边界集成测试）；lib 单元测试 **24** 个（含 0010 的 3 个 NUL 解析／主题规范化、2 个流式输出有界读取与真实 Git 提前终止、1 个 stale-generation／重试测试与 0007 的 5 个日期／优先级解析测试）。当前共 **233** 个前端测试（16 文件）、**226** 个 Rust 测试（24 lib + 202 集成）。
- `scripts/verify-windows-bundle.mjs`：安装器配置与产物验证（`pnpm desktop:verify:bundle`）。

## 本地数据

数据库路径从 `app.path().app_data_dir()` 得到，再加 `data/devdesk.db`。Windows 实机位置：

`%APPDATA%\com.devdesk.desktop\data\devdesk.db`（`-wal` / `-shm` 同目录）

日志位置：`%LOCALAPPDATA%\com.devdesk.desktop\logs\devdesk.log`（轮转文件 `devdesk.log.1`）。不要硬编码这些目录到产品逻辑；不要只复制主 DB 文件当作备份。0032 的手工备份／校验／恢复入口在 Settings：备份是一致性自包含快照，恢复经确认且失败还原原库。没有自动清理／保留期／物理清除入口，也不自动上传或删除旧备份。

## UI 约束

[`DESIGN.md`](../../DESIGN.md) 与 [`UI_UX_SPEC.md`](../../DevDesk_Documentation/design/UI_UX_SPEC.md) 约束页面：Awesome Design MD 的 `linear.app` 风格、深色表面、淡紫蓝主操作、文字和颜色双重状态表达、无远程字体或 CDN。窗口默认 1280×860，最小 760×560，窄屏布局在 760px 以下切换单列。启动恢复页复用相同 tokens／控件并在 980px 以下改为单列；没有远程资源或新设计系统。

## 本切片边界

- 本地 Git 只读扫描与 Project 确认已按 0003 实现，ProjectPath 身份／共享根／可用性／归档恢复／移除关联已按 0004 实现，ProjectRepo 候选／确认／修正／软解除已按 0005 实现（仅本地证据与本地 SQLite 元数据）；GitHub 只读授权／仓库快照与 GitHubPullRequest 同步已按 0024–0028 实现；没有 Agent 采集，不读取任何 Agent 正文／工具输出，也不做 Git fetch／push 或 GitHub mutation API。
- 导航中的 Agents 仍是诚实的未接入页，Overview 已由 0012 接入真实只读数据汇总（见下节）；Settings 保持 0001/0002 的诊断行为与 0011 的来源状态面板；Projects、Tasks、Activity 与 GitHub 是真实页面（Tasks 看板含六状态自由流转、原子 `TASK_*` 事件、编辑、Project 归属、0007 的优先级／本机日历截止日期与确定性排序，以及 0008 的可恢复逻辑删除、「已删除 Task…」恢复入口与恢复原状态／原排序；Activity 是 0009 只读时间线，复用 0008 可见性边界，0010 起还展示来自真实 Git Source 刷新的 `GIT_COMMIT_CREATED`，并区分历史回填与真实新提交）。没有 TaskLink、通知、提醒、AI 摘要或虚构业务指标。
- 不引入自动更新、云服务、分析／遥测；安装器不联网收集数据。仅当系统缺少 WebView2 时，NSIS bootstrapper 按 Tauri 默认行为联网安装运行时。
- 不实现 Project 合并／拆分（0014）、路径修复 UI、自动保留期／彻底删除、备份恢复或安装器签名；V1 没有 Project 硬删除、级联删除或清空历史入口。迁移当前为 version **12**（`0012_git_commit_history.sql` 为 0010 的 Git 历史游标／基线 anchors；`0011_github_issues.sql` 为 0029；`0010_github_pull_requests.sql` 为 0028；`0009_github_repos.sql` 为 0026；`0008_github_sync_repositories.sql` 为 0025；`0007_tasks.sql` 为 0006 的 Task／ActivityEvent 表）。ProjectRepo 仅是用户确认的本地关联。Tasks 不读取或写入任何外部 Agent／GitHub 数据，不根据 Session／PR 状态自动改 Task；不实现 TaskLink（0020 起）、通知／提醒／Needs Attention、搜索／筛选／拖拽。Activity IPC 只有 `list_activity_events`（无参数、纯读），没有 ActivityEvent 写／改／删／清空入口、AI 摘要或评分；0010 的真实生产者只有 Git Source 本地提交历史（`GIT_COMMIT_CREATED`），GitHub／Agent 未来来源仍以通用标题＋来源＋原始类型呈现；无分页、无午夜自动刷新定时器。0010 没有新 Source、调度器、网络调用或 IPC。
- 不修改全局 DSH 设置；本任务仍在自己的 worktree 开发、测试并提交。

## Overview：真实 Project、Task 与 Activity 汇总（0012）

完整定义、排序／截断规则、刷新语义、测试与限制见 [docs/design/overview-0012.md](../../docs/design/overview-0012.md)。要点：

- `/overview` 不再显示占位页：由 `src/pages/OverviewPage.tsx` 在唯一 AppShell 内渲染，复用 `PageHeader`、`Button`、`StatePanel`、`StatusBadge` 与既有 tokens；`PLACEHOLDER_KEYS`／`PlaceholderKey` 只剩 `agents`，导航入口与唯一 `h1` 不变。**无后端改动、无新 migration、无新 API**：页面只调用既有 `listProjects()`、`listTasks()`、`listActivityEvents()`、`getGitHubConnection()` 四条只读 IPC，React 不接触 SQLite。
- **最近项目：** 仅已确认、`active`、至少一个 `availability === 'available'` 的路径且有真实证据的 Project。证据优先取最新提交（可用路径的 `recentCommit.committedAt`）或归属该 Project 的最新已知发生时间 Activity；两者都没有才用扫描／确认时间兜底。排序 `evidenceAt DESC → 提交／活动／确认 → 名称 → id`，最多 5 个；归档、无可用路径、无证据的分开计数显示，不伪装为活跃项目；候选与失联路径的旧 snapshot 不参与。
- **今日 Task 与状态分布：** 输入是 `listTasks()` live Task；纯函数再排除任何 `deletedAt !== null`。今日 = 本机日历日 `localDateKey(nowMs)` 下 `dueDate === 今日` 或 `createdAt` 落在今日（本机日历边界，重复形态只计一次）。状态分布覆盖全部未删除 Task 的六个固定状态，显示 raw＋中文＋真实计数；今日列表最多 6 个，按未完成优先→今日到期→优先级→创建时间→id 排序。空状态提供 `/tasks` 链接。
- **最近活动：** 复用 0009 的 `describeActivityEvent`／`isKnownOccurrenceTime`／比较器。按 id 去重后再截断；已知（最多 5）与未知发生时间（最多 3，单独列表）严格分开；未知只显示 `collectedAt` 与“仅检测到”，不进入已确认计数；已知同时显示发生与确认时间；`isBackfilled` 保留并显示“历史回填”徽标及“不代表 DevDesk 刚刚观察到它”，按真实 `occurredAt` 排序。
- **诚实上游状态：** GitHub 只按真实 `getGitHubConnection()` 显示已连接／需要重新授权（含真实 `lastError.message`）／尚未连接，链接到 `/github`，不虚构 PR／Issue 数量、不联网。Agent 用共享 `StatePanel kind="unavailable"` 显示“尚未接入 Agent 数据”。Needs Attention 是 0013 的明确预留容器，不计算或显示任何条目／数量。
- **刷新与错误：** 挂载即用 `Promise.allSettled` 并行读取四个来源；各面板独立 loading／error＋“重试”（共享 `StatePanel`）；刷新期间保留已有真实数据，失败时保留上次成功数据并同时显示页级与面板级 `role="alert"` 过期提示，不替换成 0／空状态；GitHub 失败只影响 GitHub 面板。页头“刷新 Overview”手动重读，完成后显示本次 UI 读取时间（非数据鲜度）。没有定时器、轮询或事件订阅；其他页面手动同步后重新进入或刷新 Overview 即可看到变化。
- **测试：** `src/pages/overviewModel.test.ts` 20 个纯函数测试；`src/Overview.test.tsx` 8 个页面测试（加载／错误／重试／空状态／部分失败保留旧数据／手动刷新反映变化／可访问性）；`src/App.navigation.test.tsx` 更新为 Overview 真实页面、占位仅剩 Agents（9 个测试）。聚焦命令 `pnpm --dir apps/desktop exec vitest run src/pages/overviewModel.test.ts src/Overview.test.tsx src/App.navigation.test.tsx` → 37 passed；`pnpm --dir apps/desktop build` 通过。未新增依赖、颜色、迁移或需更新的 `DesktopApi` 方法。未运行全量前端／Rust 套件（controller 最终闸门）；真实 1280px／约 500px 窗口走查由 controller 合并后执行。

## Git 当前检出／工作区粗类别变化（0016）

完整状态模型、失效钩子、去重键、原子性与限制见 [docs/design/git-change-activity-0016.md](../../docs/design/git-change-activity-0016.md)。要点：

- 只新增 `GIT_CHECKOUT_CHANGED`（命名分支身份变化，或命名分支↔分离 HEAD）与 `GIT_WORKTREE_CHANGED`（`CLEAN`↔`CHANGES`↔`CONFLICTED`）；不生产分支创建／更新／tag／remote 事件，不改变 `GIT_COMMIT_CREATED`。
- migration 顺序当前到 **14**：`0013_github_activity_baselines.sql`（0030）之后新增 `0014_git_change_baselines.sql`，按 `(project_id, project_path_id)` 持久保存粗基线、单调转换序号与乐观并发 generation。
- 首次完整观察、停用后恢复、路径移除后恢复、Project 归档／恢复与 merge/split 后的首次观察都只建立基线；矛盾和失败证据先作废该路径基线。两条事件 `occurred_at`／`time_source` 为空，只在 Activity 的“发生时间未知 · 仅检测到”区段显示检测时间。
- 新事件、新基线、0010 commit 批次与 SyncRecord／coverage 在同一 `BEGIN IMMEDIATE` 事务；去重键由转换序号组成（`git_change:{projectId}:{projectPathId}:{sequence}:{eventType}`），不是永久状态对。Activity UI 增加这两种类型的受控粗转换映射，沿用既有通用兜底；无新 IPC、Source、通知或后台任务。

## Projects 扫描体验：隐藏 Git 控制台、目录过滤与结构化上限（0040）

完整契约、算法与边界见 [docs/design/project-scan-ux-0040.md](../../docs/design/project-scan-ux-0040.md)。要点：

- **Windows 隐藏 Git 控制台：** 所有生产 Git 子进程统一设置 `CREATE_NO_WINDOW`：`git::build_git_command`（扫描／确认／刷新）与 `sources::check_git_health`。保持原有只读参数、超时与输出上限；修复后打包态扫描多个工作副本不再闪黑窗。
- **主动目录过滤：** 不跟随符号链接／junction／重解析点，只计数不逐条产生 warning。扫描根以下默认跳过 `.git`、`.hg`、`.svn`、`node_modules`、`build`、`dist`、`target`、`.next`、`.turbo`、`.nuxt`、`.output`、`.vite`、`.parcel-cache`、`.cache`、`__pycache__`、`.venv`、`venv`、`.pytest_cache`、`.mypy_cache`、`.tox`、`.ruff_cache`、`coverage`。匹配 ASCII 大小写不敏感；扫描根自身不因名字过滤，先检查 `.git` 标记再过滤无标记子目录，所以名为 `build`／`target` 的真实工作副本仍会被识别。被过滤目录不会进入，不产生候选或 warning，也不使 Source 变为部分同步。
- **不再用 `truncated`：** 扫描结果新增 `coverage`：`visitedDirectories`、`filteredDirectories`、`skippedLinks`、`limitHits`（`kind`＝`directory-limit`／`depth-limit`／`worktree-limit`，含 `limit`、`observed`、相对 `directory`）与 `warningsOmitted`。默认上限仍为 5,000 目录／8 层／200 工作副本／100 条 warning；warning 达到 100 条后只累计 `warningsOmitted` 并继续发现，不再中止扫描或算作覆盖上限。Source 对 warning、limit hit、warnings omitted 继续记录未刷新 coverage 与 `PARTIAL`；纯过滤统计不产生 gap。
- **界面：** 摘要显示检查目录数、候选／已确认数、提示总数、过滤目录数与跳过链接数。上限按具体 kind 用中文说明实际值和可执行建议；`warningsOmitted` 单独说明；warning 展示中文类型标签、目录和消息，原始 `code` 放在可展开的技术详情中。无新增 IPC 方法、依赖或 migration。
- **日志：** `projects.scan_completed` 新增 `warningsOmitted`、`visitedDirectoryCount`、`filteredDirectoryCount`、`skippedLinkCount`、`limitKinds`；仍然不记录路径、remote、Git stderr 或原始 warning 文本，只经既有脱敏 logger 写入允许字段。
- **边界：** 扫描结果仍只是候选，不自动确认、合并或关联；不提高／取消上限，不提供排除列表编辑，不改只读 Git 行为或 schema。

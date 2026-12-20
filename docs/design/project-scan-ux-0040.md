# Project 扫描体验：隐藏 Git 控制台、目录过滤与结构化上限（0040）

## 问题

1. Windows 打包版的 Tauri 程序是 GUI 子系统，没有控制台；它启动的 `git.exe` 是控制台程序。扫描一个仓库会依次调用 `rev-parse`、`status`、`log`、`remote`，Git Source 健康检查还会调用 `git --version`。生产代码没有给这些子进程设置隐藏控制台窗口标志，于是可能出现瞬时黑窗。
2. 扫描遍历没有跳过常见依赖、构建或 VCS 元数据目录，大目录很快消耗目录数／警告上限。
3. 扫描只有一个 `truncated` 布尔值，把目录数、深度、工作副本数和警告记录上限混在一起；界面无法说明具体原因，日志也只有计数和这个布尔值。

## 行为

### 1. Windows：所有生产 Git 子进程隐藏控制台

`git::hide_console_window` 在 Windows 上给 `tokio::process::Command` 设置 `CREATE_NO_WINDOW`（`0x0800_0000`）。它应用于所有生产 Git 启动入口：

- `git::build_git_command`，供扫描／确认／刷新／Git 历史读取使用；
- `sources::check_git_health` 的 `git --version`。

只改变子进程创建标志，不改变只读 Git 参数、环境、超时、输出上限或进程回收。测试里的 Git helper 不属于产品进程，不改。

### 2. 遍历过滤

扫描根由用户显式选择并规范化。遍历仍只在根内递归，不跟随符号链接、junction 或其他 Windows 重解析点；它们被计入 `skippedLinks`，不再逐条产生 warning。目录条目统计时的 warning 仍保留在受上限约束的 warning 列表中。

`git::DEFAULT_SCAN_IGNORED_DIRECTORY_NAMES` 默认跳过扫描根以下的这些目录名（ASCII 大小写不敏感）：

`.git`、`.hg`、`.svn`、`node_modules`、`build`、`dist`、`target`、`.next`、`.turbo`、`.nuxt`、`.output`、`.vite`、`.parcel-cache`、`.cache`、`__pycache__`、`.venv`、`venv`、`.pytest_cache`、`.mypy_cache`、`.tox`、`.ruff_cache`、`coverage`。

规则细节：

- 扫描根自身不因名字被跳过；显式选择 `node_modules` 或 `target` 作为扫描根时仍会正常检查其子目录。
- 每一步先检查该目录是否有 `.git` 目录或 `.git` 文件标记，再应用名字过滤。因此一个真实 Git 工作副本即使名为 `build` 或 `target`，仍会被识别；只有没有 `.git` 标记的无关注释目录才会被名字过滤。被过滤目录不会被进入，其内部内容不会被当作候选。
- 发现带 `.git` 标记的工作树后不继续向下（monorepo 子目录、嵌套目录不会成为新候选）；linked worktree 各自是独立候选，行为与 0003 一致。
- 扫描根以下被名字过滤的目录计入 `filteredDirectories`，不进入 warning，也不使 Source 变成部分同步。

### 3. 结构化覆盖结果

`ScanResult.truncated` 被移除，改为 `coverage: ScanCoverage`：

| 字段 | 含义 |
|---|---|
| `visitedDirectories` | 实际检查过的目录数（包括被名字过滤的目录，因为已检查过其 `.git` 标记） |
| `filteredDirectories` | 按默认名字过滤跳过的目录数 |
| `skippedLinks` | 未跟随的符号链接／junction／重解析点数 |
| `limitHits` | 未覆盖的原因，每类最多一条：`kind`、`limit`、`observed`、相对目录 |
| `warningsOmitted` | warning 列表已满后未逐条记录的 warning 数 |

`limitHits[].kind` 为 `directory-limit`、`depth-limit` 或 `worktree-limit`。默认值保持 **5,000 个目录、8 层递归、200 个工作副本**；每类第一次命中时报告实际计数和上限，以及扫描到的相对目录。`warningsOmitted` 只表示提示列表截断，**不表示目录覆盖不完整**；warning 达到 100 条后只停止追加提示，不再中止目录发现。达到目录数／深度／工作副本上限时仍按原语义中止对应范围，但原因现在可以解释。

Source 记录：warning、`warningsOmitted` 或任一 `limitHits` 都使 Project Scanner 的 SyncResult 为 `PARTIAL`。每条 warning 和每个 limit hit 写未刷新 coverage（limit 使用 `gap:limit:<kind>:<directory>`，reason code 为对应 kind）；提示超过上限写 `gap:warnings-omitted`。纯过滤统计不产生 gap。

### 4. UI 文案

Projects 扫描结果摘要显示：检查目录数、候选数、已确认项目数、提示总数、按名称过滤的目录数和跳过的链接数。

- 上限提示由 `limitHits` 驱动，分别用中文解释：目录数上限、递归深度上限、工作副本数量上限。例如“已检查 5000 个目录，达到目录数上限（5000）。后面的目录没有继续扫描。可以把扫描目录改得更具体，或分成几个项目文件夹分别扫描。”
- 有 `warningsOmitted` 时单独说明“另有 N 条提示未列出（已达到提示记录上限）。目录扫描仍已继续。”
- warning 列表用中文类型标签显示（如“不是有效的 Git 工作副本”），保留目录和消息；原始 `code` 放在可展开的“技术详情”里。

没有新增 IPC 方法或依赖；类型变化只影响已有 `scan_project_directory` 返回值。

### 5. 日志

`projects.scan_completed` 保留扫描计数，新增允许字段：`warningsOmitted`、`visitedDirectoryCount`、`filteredDirectoryCount`、`skippedLinkCount`、`limitKinds`（命中类型的逗号分隔稳定 code；为空表示没有覆盖上限）。继续不记录绝对路径、相对目录、remote、Git stderr 或原始警告文本。`projects.scan_failed` 不变。

## 边界

- 不提高或取消默认上限；不引入可编辑排除列表。
- 仍只产生 Candidate Project；不自动确认、合并或关联 Project。
- 不修改产品只读边界、Git 只读参数、数据库 schema 或 migration。

## 验证重点

- Rust：默认过滤名单大小写匹配；真实临时目录中忽略嵌套仓库、保留有 `.git` 标记的被过滤名字根、显式扫描根不被跳过；深度上限进入结构化 `limitHits`；warning 上限只累计 omitted、不产生 limit hit；日志字段与脱敏断言；现有符号链接、只读指纹、linked worktree、Source 部分同步测试。
- 前端：扫描摘要、三种 limit 文案、`warningsOmitted`、友好 warning 标签与技术详情、原有无障碍／加载／错误／确认流程。

## 实现阶段验证（2026-12-20）

- 专用 `CARGO_TARGET_DIR=C:\Users\asd11\AppData\Local\Temp\devdesk-targets\0040`、`CARGO_PROFILE_DEV_DEBUG=0`（避免本机已知 MSVC `cl D8050`）。`cargo check --tests` 通过；`cargo test --lib` 41 passed；`--test projects` 17 passed；`--test sources` 10 passed；直接受影响的 `--test project_path_lifecycle` 12 passed。`cargo clippy --all-targets -- -D warnings`、`cargo fmt --all -- --check`、`git diff --check` 通过。
- 前端：`vitest run src/Projects.test.tsx --maxWorkers=2 --testTimeout=20000` 40 passed；`pnpm build`（`tsc --noEmit && vite build`）通过，只有既有 chunk size 提示。
- 隔离实机抽查：用 `--config` 把 `appDirectoriesOverride` 指到临时根目录（不改生产配置、不触碰真实 DevDesk 数据），在独立 `0040-release` target 做 `tauri build --no-bundle` release 构建（4m21s），启动构建出的 GUI 可执行文件后用 WebView2 CDP 操作同一个真实 Tauri 页面。扫描夹具（2 个真实 repo + 3 个被过滤目录名下的 repo）显示 `检查了 6 个目录，发现 2 个候选…按名称跳过 3 个目录`，候选仅 alpha／beta；扫描深层夹具显示 `扫描范围未覆盖全部目录 / 达到递归深度上限 / 扫描到“a/b/c/d/e/f/g/h”时达到 8 层递归上限…`。扫描期间用 WinEvent `EVENT_OBJECT_SHOW` 监听可见顶层窗口 25 秒，记录 0 个新的可见窗口；同一监听器对临时显示的表单窗口记录 1 个事件，确认监听有效。
- 全量回归在合入 main 后的最终树由 controller 执行一次。

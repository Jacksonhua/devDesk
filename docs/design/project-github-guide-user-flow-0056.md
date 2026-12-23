# Projects GitHub 引导：用户语言流程与自动继续（0056）

- 日期：2026-12-23
- 范围：Projects 卡片的 GitHub 引导、相关远程候选确认弹层文案，以及支撑该流程的 Settings GitHub 入口/文案。
- 不改：Project 详情页的 ProjectRepo／GitHub 匹配管理区、数据库结构或 migration、GitHub App 安装范围、GitHub 写 API、PAT 输入或第二个 GitHub 账号。
- 前置：0053 的 GitHub 连接、仓库目录、仓库快照、匹配与 ProjectRepo 关联能力。

## 1. 用户流程状态

每个已确认的 github.com `ProjectRepo` 在卡片上只有一个用户结果和一个动作：

| 事实 | 卡片文案 | 唯一动作 |
|---|---|---|
| 尚未确认 `ProjectRepo` 的 github.com remote 候选 | 发现了一个 GitHub 地址，还没确认 | `确认关联` → 打开带 remote 证据的确认弹层 |
| 账号尚未允许，或允许已失效 | DevDesk 还没有得到你的允许，不能读取你的 GitHub 仓库 | `登录 GitHub 并允许 DevDesk` → Settings 的 device flow |
| 账号已允许，但 App 未安装／仓库不在访问范围／组织待批 | DevDesk 现在读不到这个 GitHub 仓库 | `去 GitHub 允许读取这个 GitHub 仓库` |
| 检查遇到网络、限流或 API 异常 | DevDesk 现在读不到这个 GitHub 仓库 | `重新检查` + 按需展开真实错误 |
| 已可读取，自动加入读取列表／读取仓库资料／单候选关联过程中 | 正在读取… | 无按钮 |
| 自动读取失败 | 读取失败 | `重试` + 按需展开真实错误 |
| 多个候选 | — | `选择 GitHub 仓库` → 弹层中单选，不预选 |
| 读取成功但没有候选 | 没找到能和这个项目对上的 GitHub 仓库 | `重新检查` |
| 已有确认的 `ProjectRepo` ↔ `GitHubRepo` 关联 | — | `查看 GitHub 仓库` → `/github/<repositoryId>`（始终优先） |

没有 github.com remote、非 GitHub remote、local/generic remote 与没有 remote 都不显示 GitHub 区域。`Project.repoCandidates` 中未确认且规范化地址是 github.com 的候选使用现有 `ConfirmRepoModal`；通过新增的 `guide` 文案变体呈现同一份 remote 证据、调用同一个 `confirmProjectRepo` 写入。详情页继续使用原来的管理区文案。

## 2. 自动继续与只读边界

`useProjectGithubGuides` 由「等待用户逐步点击」改为「只自动走已经授权的只读步骤」：

1. 页面加载、扫描后项目集合变化、以及窗口从 GitHub 返回 `focus`（并合并同时出现的 `visibilitychange`）时，读取连接、已选仓库、已同步仓库、匹配与目录。
2. 连接为 `CONNECTED` 且目录中能找到这个 github.com remote 后：
   - 不在本地读取列表 → 自动 `addGithubSyncRepositories([repositoryId])`；
   - 已在读取列表但没有仓库资料 → 自动 `syncGithubRepos()`；
   - 读取成功且仅一个候选 → 自动 `linkProjectRepoGithubRepo(projectId, repoId, candidate.repositoryId)`；
   - 多个候选停在选择弹层，不预选、不自动关联。
3. 任何自动步骤抛错或返回失败时，在该目标上记录 `readFailures`，状态变为「读取失败 + 重试」，不再进入下一阶段；`重试`/`重新检查` 清除失败后重新加载并继续。
4. `lastFocusRecheckRef` 在 300ms 内合并焦点与可见性事件，避免一次返回触发两次读取。自动动作之间有 `pendingRef` 互斥，且在途检查用请求序号取消旧的写入状态。
5. 只调用现有只读查询与三个已有内部动作：加入 DevDesk 本地读取列表、读取仓库资料、建立本地 ProjectRepo↔GitHubRepo 关联。没有新增 Rust 命令、数据库 migration 或 GitHub 写 API；不会扩大 GitHub App 的仓库访问范围。
6. 已确认的关联算作持久事实：断开、`REAUTH_REQUIRED`、目录读取错误、自动读取失败都不覆盖 `查看 GitHub 仓库`。所有目标都有关联时，一次后续读取失败会保留上次全已关联视图，避免把关联入口退回授权／读取状态。

### 错误分类

目录问题码是只读检查的返回事实，不是 UI 猜测：

- `github-installation-access-blocked`、`github-installation-not-found`、`github-installation-suspended`、`github-repository-not-available` → 权限/仓库访问范围问题 → `DevDesk 现在读不到这个 GitHub 仓库` + GitHub 访问链接；
- `github-rate-limited`、`github-network-error`、`github-server-error`、`github-protocol-error` 及其他非权限问题 → 同样的短结果 + 真实错误详情 + `重新检查`；
- `github-authorization-revoked`、`github-reauth-required`、`github-credential-missing`、`github-credential-expired` → 回到 `登录 GitHub 并允许 DevDesk`。

## 3. Settings 与用户语言

- GitHub 连接面板标题和状态改为「允许 DevDesk 读取 GitHub」「DevDesk 还没有得到你的允许」等用户能理解的说法；按钮为 `登录 GitHub 并允许 DevDesk`。
- 账号允许后，在同一 Settings 区域显示「选择 DevDesk 可以读取的仓库」与外部链接 `去 GitHub 选择仓库`（沿用现有公开 GitHub App 安装/配置地址）；未允许时不提前显示这一步。
- 仓库管理区改为「DevDesk 可以读取的仓库」「已加入读取列表」等用户语言；本地列表和 GitHub 上的访问范围仍分开表达。
- 卡片／引导正常流程不出现 `ProjectRepo`、`GitHubRepo`、同步范围、确认匹配、安装 / 配置 GitHub App、获取仓库信息、连接 GitHub 等内部词；Project 详情页原管理区未改。

## 4. 主要改动

- [projectGithubGuideModel.ts](../../apps/desktop/src/pages/projectGithubGuideModel.ts)：新的互斥状态、github.com 未确认候选筛选、错误分类、单候选状态。
- [useProjectGithubGuides.ts](../../apps/desktop/src/pages/useProjectGithubGuides.ts)：自动继续、失败停住、重试、窗口焦点重查、互斥与取消。
- [ProjectGithubGuides.tsx](../../apps/desktop/src/pages/ProjectGithubGuides.tsx)：用户文案、单动作、README 状态行、多候选单选弹层、remote 候选确认。
- [ProjectsPage.tsx](../../apps/desktop/src/pages/ProjectsPage.tsx)：把本地确认结果写回 Projects 列表，并在项目变化时重新加载引导。
- [ProjectRepoModals.tsx](../../apps/desktop/src/pages/ProjectRepoModals.tsx)：仅新增 `guide` 文案变体，证据与写入逻辑不变。
- [GitHubConnectionPanel.tsx](../../apps/desktop/src/pages/GitHubConnectionPanel.tsx)、[GitHubRepositorySelection.tsx](../../apps/desktop/src/pages/GitHubRepositorySelection.tsx)：Settings 入口与仓库列表文案。
- 测试：`projectGithubGuideModel.test.ts`、`Projects.test.tsx`、`GitHubConnectionPanel.test.tsx`、`GitHubRepositorySelection.test.tsx`。

## 5. 验证

### 自动检查（任务 worktree）

- `pnpm --dir apps/desktop exec tsc --noEmit`：通过。
- 前端全量 `vitest run --maxWorkers=2 --testTimeout=20000`：**32 文件 / 464 项通过**。
- `pnpm --dir apps/desktop build`：通过（既有 >500kB chunk 提示）。
- 无 Rust 源码修改：未新增命令/migration；沿用 0053 的 Rust 能力。
- Rust 全量（main 合并后）：初次复用 `%TEMP%\devdesk-targets\0056-test`（profile `test`）时
  `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` 因既有 `libsqlite3-sys`
  bindgen 缺失失败（20:17:59，`debug\build\libsqlite3-sys\f8011f626ea2d1bb\out\bindgen.rs`）。
  未清理或复用坏缓存，改用全新独立 `CARGO_TARGET_DIR=%TEMP%\devdesk-targets\0056-rust-final`
  与 `CARGO_PROFILE_TEST_DEBUG=0` 重跑，**22 个测试 binary／298 项通过**（405.6s，20:25:02）。
- 测试覆盖：未确认 remote 确认流程、无 GitHub remote 不显示、账号登录、权限缺失、限流/网络失败、焦点重查（focus+visibility 合并为一次）、自动加入→读取→单候选免确认、读取中只显示「正在读取…」、读取失败重试、多候选不预选、无候选重新检查、已关联在断开/权限失效/后续读取失败时仍保留入口、多仓库汇总、关键字禁用词与单个动作。

### 真实窗口抽查（隔离 QA exe）

使用隔离 QA 配置：identifier `com.devdesk.desktop.qa0056`，`appDirectoriesOverride=%TEMP%\devdesk-0056-qa-app`，独立 `CARGO_TARGET_DIR=%TEMP%\devdesk-targets\0056-test`，`CARGO_PROFILE_DEV_DEBUG=0`，CDP 9236。QA 数据由上一轮 QA 数据库的 SQLite backup 复制，生产数据库未写入；在 QA 副本中把 `todo` 的已确认 ProjectRepo 行移除，使它成为未确认的 github.com remote 候选。

- 1280×860：`carr_demo` 无 GitHub 区域；`devdesk-github-test` 在 QA 副本无 GitHub 凭据（连接断开）时仍显示 `查看 GitHub 仓库`；`todo` 显示 `发现了一个 GitHub 地址，还没确认` 与唯一 `确认关联` 按钮，无其他 GitHub 读取调用。
- 点击 `确认关联` 打开 `确认关联这个 GitHub 地址？` 弹层，可见 remote origin 的 GitHub URL、来源路径、最后成功观察时间与 `取消／确认关联`，文案没有 `ProjectRepo`。
- 在真实 Tauri 页点击弹层 `确认关联` 后：弹层关闭、卡片进入 `login` 状态，显示 `DevDesk 还没有得到你的允许，不能读取你的 GitHub 仓库` + 唯一 `登录 GitHub 并允许 DevDesk` 链接；链接跳到 `#/settings`。
- Settings 实际页面显示 `允许 DevDesk 读取 GitHub`、`DevDesk 还没有得到你的允许`、`登录 GitHub 并允许 DevDesk`、`DevDesk 可以读取的仓库`；未允许时没有提前展示 `选择 DevDesk 可以读取的仓库` 或 `去 GitHub 选择仓库`。
- 760×900：`scrollWidth === clientWidth`（无横向溢出），匹配与登录两种引导均不超出卡片；`查看 GitHub 仓库` 与 `登录 GitHub 并允许 DevDesk` 是 `a`/`button` 原生可聚焦控件，`tabIndex=0`，不在项目详情链接内部。
- 真实窗口没有连接可用 GitHub 凭据，因此「已允许后的自动加入/读取/焦点重查」由上面的前端模型与集成测试覆盖，未在真实窗口调用 GitHub API；QA 也没有调用任何 GitHub mutation。

### 真实应用截图

- [1280 宽屏：已关联入口保留，未允许时显示唯一登录动作](evidence/project-github-guide-0056-projects-1280.png)
- [760 窄屏：引导无横向溢出](evidence/project-github-guide-0056-projects-760.png)
- [未确认 remote 的确认弹层：带 remote 证据与用户语言](evidence/project-github-guide-0056-confirm-dialog.png)

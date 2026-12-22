# Projects 卡片的 GitHub 关联引导（0053）

- 日期：2026-12-22
- 范围：Projects 首页的已确认项目卡片；Settings 的 GitHub 连接 / 同步仓库范围入口。
- 不改：Project 详情页的 ProjectRepo / GitHub 匹配区 UI、数据库结构或 migration、Rust / IPC 接口、Project Scanner、Git 采集、GitHub 同步与匹配规则、采集或指标。
- 依据：用户确认把 0053 从「Project 详情页引导」改到「Projects 列表卡片」，并要求卡片正常状态不展示说明文字和状态标签；只保留仓库地址与当前下一步按钮。

## 1. 版式

沿用 0044 的卡片层级：项目图标、名称、可选描述、Git 分支、工作区状态、最近活动不变。只有包含规范化地址为 `github.com/<owner>/<repo>` 的已确认 `ProjectRepo` 的卡片，才在底部增加一条窄带。

- 窄带第一行：GitHub 标记、`GitHub`、`owner/repo`。匹配后显示当前 `GitHubRepo.fullName`。
- 窄带第二行：当前动作。通常只有一个按钮，不显示状态标签，也不写解释句。
- 卡片上半部仍是进入 Project 详情的链接；窄带动作是同级元素，不能嵌在链接里。
- 窄带背景使用 `--ds-surface-inset`，文字与边框全部复用现有 Graphite Ledger / Daylight Paper 语义 tokens。
- 同一 Project 有多个符合条件的 ProjectRepo 时，用原生 `<details>` 汇总「N 个仓库」与待处理数，展开后每项显示相同窄带和动作。

## 2. 状态与动作

| 真实事实 | 卡片动作 | 说明 |
|---|---|---|
| 已有持久化已确认匹配 | 查看 GitHubRepo 详情 | 直达 `/github/<repositoryId>`；即使断连、重新授权或同步失败也保留，不把匹配说成丢失 |
| 未连接 / `REAUTH_REQUIRED` | 连接 GitHub / 重新授权 | 到 `/settings` 的现有 GitHub 连接区；不请求可选仓库目录 |
| 已连接但仓库不在可选目录 | 安装 / 配置 DevDesk GitHub App、刷新 | 打开公开安装页；保留真实 problem 的文案和错误码；目录请求失败显示读取失败和重试，不推断成未安装 |
| 仓库在可选目录但尚未选入同步范围 | 加入同步范围 | 用户点击才调用 `addGithubSyncRepositories` |
| 已选入同步范围但本地无 GitHubRepo 快照 | 同步仓库信息 | 用户点击才调用 `syncGithubRepos`，显示进行中、成功或失败 |
| 已同步但 URL 未命中候选 | 重新检查 | 短状态「没有匹配的已同步仓库」+ 重试；不会猜测或自动关联 |
| 一个或多个候选 | 确认匹配 GitHubRepo | 一个候选由点击直接确认；多个候选在当前页 `Modal` 列出全部 fullName / Repository ID，初始无选择，用户选定后再确认 |
| 目录读取失败 / 匹配状态缺失 / 核心读取失败 | 重试 | 显示短状态和真实错误详情；不伪装成空或「未连接」 |

正常状态不显示「未连接 / 无法访问 / 可访问·未加入同步 / 已加入·待同步 / 1 个候选 / 已匹配」这类内部状态标签；动作本身表达下一步。只有无明确动作的异常才有短状态和重试。

## 3. 数据与实现

- `projectGithubGuideModel.ts`：纯函数。`parseGitHubRepoRef` 镜像 Rust `normalized_github_match_key`（仅 `github.com` + 两个非空路径段，比较时小写）；`deriveProjectGitHubGuide` 基于已有事实选择一个下一步。
- `useProjectGithubGuides.ts`：仅当页面有符合条件的 ProjectRepo 才读取：
  - `getGitHubConnection`
  - `listGithubSyncRepositories`
  - `listGithubRepos`
  - `listProjectRepoGithubMatches(projectId)`
  - `listGithubAvailableRepositories`（仅 `CONNECTED` 时；未连接 / 重新授权绝不请求）
- 读取结果一次加载给所有卡片；不新增 IPC 或写接口。目录读取失败独立为 `catalog-error`，候选匹配（本地已同步证据）不被它阻塞。
- 已确认匹配先于连接状态判断；`linkProjectRepoGithubRepo` 失败、断连或授权失效都不清除本地关联。
- 所有写动作必须由点击触发。成功后只重读并停在下一步（例如加入成功后只出现「同步仓库信息」），不自动串联。读回失败显示真实错误和重试。
- 多个候选使用现有 `Modal`，无默认选中；每次打开重新创建选择状态。确认中禁用取消 / 关闭与重复提交。

## 4. Settings 安装入口

`GitHubConnectionPanel` 的标题区下方始终展示同一公开安装链接：

`https://github.com/apps/devdesk-jacksonhua/installations/new`

新窗口打开；文案说明安装到自己的账号或组织、只勾选要授权的仓库、DevDesk 不会修改 GitHub 安装范围。该链接位于读取连接之前，因此在读取失败、断连、空可选目录与 problem 状态下仍可见；不使用仅所有者可打开的 `settings/apps/...`，不出现 token 输入。

## 5. 验证

### 实现期自动检查（任务 worktree）

- `pnpm --dir apps/desktop exec tsc --noEmit`：通过。
- 聚焦测试 `Projects.test.tsx`、`GitHubConnectionPanel.test.tsx`、`GitHubRepositorySelection.test.tsx`、`projectGithubGuideModel.test.ts`：**4 文件 / 88 项通过**（其中新增 14 个 Projects 集成场景、10 个模型场景、1 个 Settings 安装入口场景）。
- 最终前端全量 `vitest run --maxWorkers=2 --testTimeout=20000`：**31 文件 / 444 项通过**。
- `pnpm --dir apps/desktop build`：通过；只有既有 >500kB chunk 提示。

### 真实窗口抽查

用隔离 QA 配置构建 debug Tauri exe：identifier `com.devdesk.desktop.qa0053`、`appDirectoriesOverride=C:\Users\asd11\AppData\Local\Temp\devdesk-0053-qa-app`、独立 `CARGO_TARGET_DIR=C:\Users\asd11\AppData\Local\Temp\devdesk-targets\0053-qa-debug`、`CARGO_PROFILE_DEV_DEBUG=0`、CDP 9233。启动前用 SQLite backup 把本机真实数据库复制到 QA 根目录的 `data\devdesk.db`；生产库保持原样（连接仍为 CONNECTED，`devdesk-github-test` 的 ProjectRepo 仍为 local / 未关联）。

- **1440×960**：三列，每列 369.3px，grid 宽 1140px，卡片/引导无横向溢出、动作全部在视口内；`carr_demo` 无 eligible remote 时不显示 GitHub 引导，另外两张卡片分别实际显示「确认匹配 GitHubRepo」与「安装 / 配置 DevDesk GitHub App + 刷新」。卡片内容高度由内容决定（有引导 179.6px，无引导 138px），不把无引导项目硬拉成有空白占位。
- **1024×900**：两列，每列 354px，无横向溢出；第三个项目自然换行，不再要求同一行所有卡片等高。
- **760×900**：单列，卡片宽 709px（15px 纵向滚动条后 `clientWidth=scrollWidth=745`），`documentElement.scrollWidth === clientWidth`，无横向溢出；引导动作 29px 高，均在视口内。
- 真实状态：连接态（真实数据库副本 + 只读 GitHub 目录）显示候选与安装/配置两种状态；点击（并在第二轮用键盘 Enter）确认后，下一状态为「查看 GitHubRepo 详情」，链接为 `#/github/1502873653`。把 QA 数据库的 GitHub 连接行移除后，已确认的卡片仍显示「查看 GitHubRepo 详情」，另一张变为「连接 GitHub」且不请求目录。
- 从卡片点击「连接 GitHub」：跳到 `#/settings`，`scrollY=1295`，`github-connection-title` 位于视口顶部 `2.8px`，可见；Settings 安装链接实际 href 为公开安装页、`target=_blank`、`rel=noreferrer`，无 token 输入框。
- 键盘：从页面顶部 Tab 依次可达卡片链接与引导按钮；聚焦「确认匹配 GitHubRepo」时 `:focus-visible` 为 true，outline 为 `2px solid rgb(139,153,228)`、offset 3px；Enter 实际完成确认并更新为匹配态。动作元素 tabIndex 均为 0，且不在 Project 详情链接内部。
- `pnpm test:board`：18 / 19 通过；失败项是既有 `round-trips CRLF and changes only the intended status and checkbox lines`（它假设 `0003` 仍是 open，与当前 done 状态不符），同一失败在 main 协调工作树可复现，与本次改动无关。

### 真实应用截图

- [1440 宽屏：候选确认 + 安装 / 配置入口](evidence/projects-github-guide-0053-wide.png)
- [1024 中宽：两列](evidence/projects-github-guide-0053-1024.png)
- [760 窄屏：单列，无横向溢出](evidence/projects-github-guide-0053-narrow.png)
- [断开连接后：已匹配入口保留，未确认状态给「连接 GitHub」](evidence/projects-github-guide-0053-disconnected.png)
- [Settings：GitHub 连接区顶部可见的公开安装入口](evidence/github-app-install-0053.png)

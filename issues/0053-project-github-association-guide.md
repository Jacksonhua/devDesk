---
id: 53
title: "Projects 的 GitHub 关联引导与 App 安装入口"
milestone: M3
type: AFK
label: ready-for-agent
status: done
blocked_by: [24, 25, 26, 27]
started_at: 2026-12-22T15:03:52.043Z
completed_at: 2026-12-22T15:33:05.024Z
---

# 0053 — Projects 的 GitHub 关联引导与 App 安装入口

## What to build

Projects 首页已经展示每个项目的 Git 分支、工作区状态和最近活动，但从项目到 GitHub 仓库的下一步藏在 Project 详情里，全产品也缺少 GitHub App 的安装入口。本任务把 GitHub 关联引导放到 Projects 首页的现有项目卡片底部；**Project 详情页保持不变**。只对有规范化地址 `github.com/<owner>/<repo>` 的已确认 ProjectRepo 显示引导，非 `github.com` remote、local / generic、没有 remote 的 ProjectRepo 不显示。复用既有只读查询、同步范围与匹配能力，不改数据库或 Project 身份规则，不新增 GitHub API、采集或指标，不调用 GitHub mutation。

1) GitHub 设置入口：
- 在 Settings 的 GitHub 连接 / 同步仓库范围区域，以及该区域的空态、问题态，提供可见的「安装 / 配置 DevDesk GitHub App」链接，打开 GitHub 托管的公开安装页 `https://github.com/apps/devdesk-jacksonhua/installations/new`（或该 App 的公开页），在新窗口打开。
- 说明它安装到用户自己的账号或组织，在 GitHub 只勾选要授权的仓库，且 DevDesk 不会修改 GitHub 上的安装范围。不得链接只有 App 所有者能打开的 `settings/apps/...` 管理页，不出现 token 输入。
- 该安装链接不依赖成功读取连接或仓库目录，空态、读取问题态和连接异常时仍可见。

2) Projects 卡片上的下一步：
- 保留现有 Projects 卡片的项目名、可选描述、Git 分支、工作区状态与最近活动。只在符合条件且需要引导的卡片底部增加一条窄带：GitHub 图标、规范化仓库地址（如 `owner/repo`）和当前下一步。**正常状态不显示状态标签，也不在卡片里写解释句**；动作本身表达下一步。只有没有明确动作的「没有匹配 / 读取失败」才保留一句很短的状态和重试。
- 卡片上半部的项目信息仍是进入 Project 详情的链接；引导动作是独立的按钮 / 链接，不能嵌套在进入详情的链接里，键盘可聚焦且焦点可见。
- 同一 Project 有多个符合条件的 ProjectRepo 时，卡片先显示一行汇总（仓库数量与待处理数），展开后逐项显示各自的下一步；不能只展示第一个或丢掉其余 ProjectRepo。

3) 状态与动作（沿用既有只读查询与 IPC，不新增写接口）：
- **已确认匹配**：即使断连、重新授权、清除凭据或后续同步失败，也保留并显示「已匹配 GitHubRepo」和直达 `/github/<repositoryId>` 的「查看 GitHubRepo 详情」入口。不能把持久化的匹配说成丢失。
- **未连接或 REAUTH_REQUIRED**（且尚未确认匹配）：提供「连接 GitHub」或「重新授权」，进入 Settings 的既有 GitHub 连接区；该状态不请求 `listGithubAvailableRepositories`，不显示候选或自动确认。
- **已连接但仓库不在可选仓库目录**（未安装 App、无权限、等待组织审批等导致的缺失）：提供「安装 / 配置 GitHub App」和「刷新」可用仓库，保留真实 problem 的文案与错误码。不能从目录缺失推断具体原因。目录请求本身失败时只显示读取失败和重试，不伪装成「未安装」。
- **仓库在可选目录但未加入同步范围**：只显示显式的「加入同步范围」；只能由用户点击 `addGithubSyncRepositories`，成功后停在下一步，不能自动继续同步。
- **已加入同步范围但还没有本地 GitHubRepo 快照**：只显示显式的「同步仓库信息」；点击 `syncGithubRepos` 时显示进行中、成功或失败。页面加载、Project 扫描、刷新引导都不能触发加入或同步。
- **已同步但规范化 URL 没有命中候选**：简短显示没有匹配的已同步 GitHubRepo，并保留重新检查 / 重试；不得自动猜测或建立匹配。
- **命中一个或多个候选**：显示「确认匹配 GitHubRepo」。一个候选也必须由用户点击 `linkProjectRepoGithubRepo` 才保存；多个候选在 Projects 当前页弹层里列出全部候选（fullName 与 GitHub Repository ID），用户选定后才能确认，绝不自动选择或预选。
- 所有变更动作都由用户显式点击；成功后只重读状态并显示下一步，不能自动串联执行下一个动作。失败时保留已有匹配与历史，显示错误并允许重试。

4) 边界：
- 不修改 Project 详情页的现有 ProjectRepo / GitHub 匹配区 UI。
- 不新增数据库结构 / migration，不新增 GitHub API 端点或 mutation，不修改 Project Scanner / Git 采集、GitHub 同步 / 匹配规则或读取模型。
- 页面加载和显式刷新可以调用既有只读查询（连接、同步范围、可选仓库目录、本地 GitHubRepo、现有匹配结果）；只有选中仓库要触网，未连接 / REAUTH_REQUIRED 时不请求可选仓库目录。

## Acceptance criteria

- [x] Settings 的 GitHub 连接 / 同步仓库范围区域在连接、空态和问题态都提供可见的「安装 / 配置 DevDesk GitHub App」链接，指向公开安装页并在新窗口打开；不链接仅所有者可用的设置页，不出现 token 输入。
- [x] Projects 只对规范化地址为 `github.com/<owner>/<repo>` 的已确认 ProjectRepo 显示引导；非 github.com remote、local / generic 或没有 remote 的 ProjectRepo 不显示。
- [x] 正常引导带只含 GitHub 图标、`owner/repo` 和当前下一步，不显示状态标签或解释句；Project 信息区仍能进入详情，引导动作独立且键盘可达。
- [x] 未连接 / REAUTH_REQUIRED 时显示「连接 GitHub」/「重新授权」到 Settings 连接区，不请求可选仓库目录，不显示候选或自动确认；已确认的匹配仍保留。
- [x] 已连接但不在可选目录时显示安装 / 配置 App 与刷新动作，保留真实 problem 文案和错误码；目录读取失败显示错误和重试，不伪装成未安装。
- [x] 在可选目录但未加入同步范围时显示并只执行显式「加入同步范围」；成功后只进入「同步仓库信息」状态，不自动同步。
- [x] 已加入同步范围但无本地快照时显示并只执行显式「同步仓库信息」，展示进行中、成功或失败；页面加载、Project 扫描与刷新都不触发加入或同步。
- [x] 已同步但无候选时给出简短无匹配状态与重新检查 / 重试；一个或多个候选时由用户显式确认，多个候选项在 Projects 当前页弹层列出全部 fullName / Repository ID，不自动选择或预选，确认后显示已匹配与 `/github/<repositoryId>` 详情入口。
- [x] 断开 / 清除凭据 / 重新授权 / 停用、同步失败或目录读取失败后，引导如实显示且不清除已确认匹配、历史快照或 ProjectRepo；保留重试与错误提示。
- [x] 同一 Project 的多个 GitHub ProjectRepo 能汇总并展开逐项处理，不隐藏或丢失任何一项。
- [x] 不新增 GitHub API、mutation、数据库结构 / migration、采集或指标，不改 Project 详情页、Scanner / Git 采集与 Project / ProjectRepo 身份规则。
- [x] 新增或更新前端测试覆盖：安装入口地址与空态可见性；所有状态推导、单 / 多候选、多 ProjectRepo、错误与重试、断连保留匹配、未连接不请求目录、无自动加入 / 同步 / 确认；聚焦测试、受影响旧测试、类型检查与 `pnpm --dir apps/desktop build` 通过，真实窗口检查桌面与窄屏无横向溢出且键盘可达。

## Blocked by

- [0024](0024-github-device-flow-token-lifecycle.md)
- [0025](0025-select-github-sync-repositories.md)
- [0026](0026-github-repo-sync.md)
- [0027](0027-project-repo-github-repo-matching.md)

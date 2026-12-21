---
id: 53
title: "Project 的 GitHub 关联引导与 App 安装入口"
milestone: M3
type: AFK
label: ready-for-agent
status: open
blocked_by: [24, 25, 26, 27]
---

# 0053 — Project 的 GitHub 关联引导与 App 安装入口

## What to build

当前从 Project 到 GitHub 仓库信息之间有一条用户看不到的路：扫描 Project 只产生本地 ProjectPath、Git 快照和 remote 证据；Project 详情里的 ProjectRepo 在还没有已同步 GitHubRepo 时只显示「未匹配 GitHubRepo」说明，没有任何可操作的下一步；全产品也没有 GitHub App 的安装入口。用户必须自己猜到 Settings → 连接 GitHub → 在 GitHub 安装 App → 选择同步仓库 → 同步仓库信息 → 回到 Project 确认匹配。本任务把这段「下一步该做什么」直接呈现在 Project 和相关 GitHub 设置里，复用既有只读连接、仓库选择、同步与匹配能力，不改数据模型、不新增采集或指标、不调用 GitHub mutation。

1) GitHub 设置入口：在 Settings 的 GitHub 连接 / 同步仓库范围区域及其空态、问题态提供「安装 / 配置 DevDesk GitHub App」链接，打开 GitHub 托管的公开安装页 https://github.com/apps/devdesk-jacksonhua/installations/new （或该 App 的公开页）；说明它安装到用户自己的账号或组织、在 GitHub 只勾选要授权的仓库，并明确 DevDesk 不会修改 GitHub 上的安装范围。不得链接只有 App 所有者能打开的 settings/apps/... 管理页，不出现 token 输入。

2) Project 引导：Project 详情中每个规范化地址为 github.com/<owner>/<repo> 的 ProjectRepo 的 GitHub 匹配块，在无已同步 GitHubRepo 时按真实状态给出一个主要下一步：
- 未连接或需要重新授权 → 「连接 GitHub」（到 Settings 的 GitHub 连接区），不请求可选仓库目录，不显示候选或已匹配；
- 已连接但 App 未安装、仓库无权限、等待组织批准等导致可选仓库目录里没有它 → 「在 GitHub 安装 / 配置 DevDesk GitHub App」，并说明把该仓库加入安装范围后回来刷新可选仓库；保留真实错误 / 问题，不写成「未连接」；
- 可选仓库目录里有它但未加入同步范围 → 显式的「加入同步范围」；
- 已加入同步范围但还没有已同步的 GitHubRepo → 显式的「同步仓库信息」；
- 已同步但规范化 URL 没有命中候选 → 说明当前没有匹配的已同步 GitHubRepo，并保留刷新 / 重试；命中一个或多个候选 → 显示现有候选与「确认匹配 GitHubRepo」，多个候选由用户选择，绝不自动选；
- 已确认匹配 → 维持「已匹配 GitHubRepo」与「查看 GitHubRepo 详情」链接（/github/<repositoryId>），作为 Project 内查看仓库信息的入口。
非 github.com remote、local / generic 的 ProjectRepo 或没有 remote 时，不要出现这条 GitHub 引导。

3) 约束：加入同步范围、同步仓库信息、确认匹配都必须由用户显式点击才发生，沿用既有 IPC 的语义、错误处理与提示；页面加载或 Project 扫描不得自动加入仓库、自动同步或自动确认匹配。不删除、不降级既有已确认匹配和历史快照；断开、重新授权、停用或同步失败后文案如实反映状态，不把历史匹配说成丢失。可复用现有 GitHub 组件与状态；为在 Project 推导上述状态可调用既有只读查询（连接、已选范围、已同步仓库、可选仓库目录等），不新增 GitHub API 端点、不新增 GitHub 写接口、不新 migration。

外部前置（不属于本工单代码范围）：DevDesk-Jacksonhua App 的所有者需在 GitHub 把 App 设为其他账号可安装（Public），并用第二个账号验证公开安装页可见；本工单只负责在产品内给出正确的安装入口，不能伪造或声称已验证其他账号可安装。

## Acceptance criteria

- [ ] Settings 的 GitHub 连接 / 同步仓库范围区域提供可见的「安装 / 配置 DevDesk GitHub App」链接或按钮，在新窗口打开 GitHub 托管的公开安装页（https://github.com/apps/devdesk-jacksonhua/installations/new 或该 App 公开页），不链接仅所有者可用的 settings/apps 管理页，不出现 token 输入。
- [ ] 未连接、已连接但可选仓库为空、或存在安装 / 权限 / 组织审批问题时，Settings 都给出同一安装入口及下一步说明（安装到自己的账号或组织 → 在 GitHub 仅选所需仓库 → 回到 DevDesk 点「刷新可用仓库」→ 勾选 → 加入同步），并保留真实 problem 的错误码 / 文案；刷新入口仍可用。
- [ ] Project 详情中规范化地址为 github.com/<owner>/<repo> 的 ProjectRepo 在尚无已同步 GitHubRepo 时不再只说明「未匹配 GitHubRepo」，而显示按真实状态推导的下一步；非 github.com remote、local / generic 或没有 remote 的 ProjectRepo 不显示该引导。
- [ ] 未连接或 REAUTH_REQUIRED 时，Project 引导提供到 Settings GitHub 连接入口的「连接 GitHub」动作；该状态不请求可选仓库目录、不显示候选或已匹配。
- [ ] 已连接但仓库不在可选仓库目录（未安装 App、无权限或等待组织批准）时，Project 引导给出安装 / 配置 App 的入口和刷新可选仓库的动作，说明要把该仓库加入 GitHub 的 Repository access，并保持真实错误 / 问题显示；不写成「未连接」。
- [ ] 仓库在可选仓库目录但未在同步范围时，Project 提供显式「加入同步范围」动作并在成功后进入下一步；仓库在同步范围但尚无已同步 GitHubRepo 时，提供显式「同步仓库信息」动作并显示进行中、成功或失败；扫描或加载 Project 本身不触发加入或同步。
- [ ] 已同步的 GitHubRepo 按规范化 URL 命中一个或多个候选时，Project 显示所有候选和既有「确认匹配 GitHubRepo」按钮，多个候选不自动选择；用户确认后显示「已匹配 GitHubRepo」与直达 /github/<repositoryId> 的「查看 GitHubRepo 详情」入口。
- [ ] 所有加入同步范围、同步仓库信息、确认匹配都必须由用户显式点击触发且复用既有 IPC 语义；页面加载、Project 扫描、刷新引导不得自动加入、自动同步或自动确认。
- [ ] 断开 / 清除凭据 / 重新授权 / 停用、同步失败或候选不存在的状态下，引导如实显示且不清除既有已确认匹配、历史快照或 ProjectRepo；保留重试与错误提示，不把历史匹配显示为丢失。
- [ ] 不新增 GitHub API 端点或 mutation、不修改数据库结构 / migration、不新增采集或指标、不改 Project Scanner / Git 采集与 Project / ProjectRepo 身份规则；复用现有 GitHub 组件与只读查询。
- [ ] 新增或更新前端测试覆盖：Settings 安装入口地址、未连接 / 重新授权、未安装或目录不可用、可见未选、已选未同步、已同步有单 / 多候选、已匹配、非 github.com remote、错误与重试、无自动加入 / 同步 / 确认；受影响前端测试、类型检查与 pnpm --dir apps/desktop build 通过，真实窗口检查桌面与窄屏无横向溢出且键盘可达。

## Blocked by

- [0024](0024-github-device-flow-token-lifecycle.md)
- [0025](0025-select-github-sync-repositories.md)
- [0026](0026-github-repo-sync.md)
- [0027](0027-project-repo-github-repo-matching.md)

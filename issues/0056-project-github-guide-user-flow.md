---
id: 56
title: "Projects GitHub 引导：用户语言流程与自动继续"
milestone: M3
type: AFK
label: ready-for-agent
status: done
blocked_by: [53]
started_at: 2026-12-23T11:57:32.413Z
completed_at: 2026-12-23T12:27:35.857Z
---

# 0056 — Projects GitHub 引导：用户语言流程与自动继续

## What to build

0053 的 Projects 卡片 GitHub 引导已经上线，但用户看到的还是 DevDesk 内部流程词（GitHubRepo、同步范围、确认匹配、获取仓库信息），而且把读取许可拆成多个手动阶段。用户不知道“我要干嘛、点这个按钮会发生什么”。本工单把 Projects 中的 GitHub 引导改成用户视角的完整流程，并让已经被用户授权的只读步骤自动继续。只改 Projects 引导和支撑它的 Settings 入口/文案；不改 Project 详情页的管理区。

## 约定流程

1. **仓库确认**
   - DevDesk 从本地 Project 的 Git remote 识别 `github.com/<owner>/<repo>`。当它只是 remote 候选、还没有确认成 `ProjectRepo` 时，在该 Project 的 Projects 卡片显示：`发现了一个 GitHub 地址，还没确认`，只有一个按钮 `[确认关联]`。点开当前页面已有的 remote 确认弹层（带 remote 证据）；确认后进入后续状态。
   - 不是 github.com 的 remote、local / generic、没有 remote：不显示 GitHub 区域。
   - 已确认的 `ProjectRepo` 直接走后面的检查，不再显示“发现地址还没确认”。

2. **允许 GitHub App `DevDesk-Jacksonhua` 读取你的 GitHub（正常只第一次）**
   - GitHub 账号还没允许过 GitHub App `DevDesk-Jacksonhua` 时显示：`DevDesk 还没有得到你的允许，不能读取你的 GitHub 仓库`，只有一个按钮 `[登录 GitHub 并允许 DevDesk]`。沿用现有 GitHub device flow 与凭据存储，不新增 token/PAT 输入。
   - 账号允许成功后，在同一设置流程里继续选择 GitHub 仓库：`选择 DevDesk 可以读取的仓库`，动作为 `[去 GitHub 选择仓库]`。这次首次流程结束后，下一个 Project 不再要求账号允许。

3. **允许读取这个 GitHub 仓库（已有账号允许，但当前 GitHub 仓库还读不到时）**
   - 对用户统一显示结果：`DevDesk 现在读不到这个 GitHub 仓库`。后台仍区分真实原因，但界面只给一个与原因相符的按钮：
     - GitHub App `DevDesk-Jacksonhua` 未安装、这个 GitHub 仓库不在它的仓库访问范围、组织审批未完成：唯一按钮 `[去 GitHub 允许读取这个 GitHub 仓库]`，打开 GitHub 的 App 安装 / 仓库访问设置页。
     - 检查失败（网络、限流、API 暂时不可用）：保留真实错误详情，唯一按钮 `[重新检查]`；不能提示用户去 GitHub 加权限。
     - GitHub 账号允许已失效：按钮 `[登录 GitHub 并允许 DevDesk]`。
   - 用户从 GitHub 完成了选择并回到 DevDesk（应用窗口重新获得焦点）后，DevDesk 自动做一次只读重新检查；正常返回不需要用户再点“重新检查”。

4. **DevDesk 自动读取这个 GitHub 仓库的资料**
   - 检查通过、DevDesk 已能读取这个 GitHub 仓库后，自动把这个 GitHub 仓库加入 DevDesk 的读取列表并读取 GitHub 仓库资料（GitHub 仓库 ID、owner/name、是否私有、是否归档、默认分支等）；不下载代码、不克隆、不修改 GitHub。
   - 卡片上不再出现 `加入同步范围` 或 `获取仓库信息` 按钮；读取期间只显示 `正在读取…`，失败显示 `读取失败` + 唯一按钮 `[重试]`，成功后不再重复无意义读取。
   - 页面加载 / 扫描可以自动进行这种已经授权的只读检查与读取（不再要求手动“获取仓库信息”），但不得自动扩大 GitHub App 的仓库访问范围。

5. **关联与查看**
   - 用户在第 1 步已确认本地 Project 对应这个 GitHub 仓库、第 2/3 步完成允许，自动读取成功且只有一个匹配的 GitHub 仓库时，直接建立 `ProjectRepo` ↔ `GitHubRepo` 关联，不再弹第二次 `确认匹配 GitHubRepo`；卡片只留一个 `[查看 GitHub 仓库]`，进入 DevDesk 的 `/github/<repositoryId>` 详情页。
   - 若规范化 remote 命中多个 GitHub 仓库候选，仍由用户明确选择一个，不自动选、不预选；没有候选时显示 `没找到能和这个项目对上的 GitHub 仓库` + `[重新检查]`。
   - 已关联的 Project 即使 GitHub 断开、许可失效、读取失败也继续显示 `[查看 GitHub 仓库]`，不退回授权或读取状态。

6. **文案与交互**
   - 任一张卡片、任一状态同一时刻最多一个引导动作按钮；没有并列的主按钮 + 文本“重新检查”。确认弹窗可以保留“取消 / 确认”。
   - 用户可见文案必须分得清 **DevDesk**（本地桌面应用）、**GitHub**（网站 / 账号 / 仓库）、**GitHub App `DevDesk-Jacksonhua`**（GitHub 侧）；不用含糊的 `连接 GitHub` / `接通 GitHub` / `授权 GitHub App` 指代读取许可。
   - 正常状态不堆状态标签和解释句；只有“读不到、读取失败、没找到候选”等需要说明时，才显示上面约定的一句短结果，详细错误按需展开。
   - 用户可见的正常流程不再出现 `ProjectRepo`、`GitHubRepo`、`同步范围`、`确认匹配`、`安装 / 配置 GitHub App`、`获取仓库信息` 等实现用语。
   - 沿用 0053：Projects 卡片上半部项目信息仍进入 Project 详情，引导动作独立可聚焦、键盘可达；一个 Project 有多个 GitHub 仓库时用可展开汇总逐个处理。

## 边界

- **不采用**在 DevDesk 内点确认后调用 GitHub API 修改 GitHub App 仓库访问范围（`PUT /user/installations/{installation_id}/repositories/{repository_id}`）。这需要给 GitHub App `DevDesk-Jacksonhua` 增加写权限并改变外部只读边界，另行决定。本工单仍由用户在 GitHub 网页允许 GitHub App、选择 GitHub 仓库；DevDesk 只调用既有只读 GitHub 能力。
- 不改 Project 详情页现有 ProjectRepo / GitHub 匹配管理区。不改 GitHub 的安装范围、仓库或账号状态；不新增 GitHub mutation API、PAT 输入或第二个 GitHub 账号。
- 不新增采集对象或指标；优先复用现有 Project、remote 候选、GitHub 连接、仓库目录、GitHub 仓库资料与 ProjectRepo / GitHubRepo 关系。

## Acceptance criteria

- [x] Projects 对未确认的 github.com remote 候选显示「发现了一个 GitHub 地址，还没确认」和唯一「确认关联」按钮，点击打开已有确认弹层并带 remote 证据；确认后进入读取许可流程。无 github.com remote、非 GitHub remote、无 remote 不显示 GitHub 引导。
- [x] 首次账号未允许 GitHub App `DevDesk-Jacksonhua` 时，卡片只显示约定的一句用户结果和唯一按钮「登录 GitHub 并允许 DevDesk」；完成账号允许后在同一流程继续「选择 DevDesk 可以读取的仓库」，之后的其他 Project 不再要求账号允许。
- [x] GitHub 账号已允许但 GitHub App 未安装、该 GitHub 仓库不在仓库访问范围或组织尚未批准时，统一显示「DevDesk 现在读不到这个 GitHub 仓库」并只给一个「去 GitHub 允许读取这个 GitHub 仓库」按钮；不出现内部状态词或第二个重试按钮。
- [x] 因网络、限流或 API 异常导致检查失败时，用户看到的仍是「DevDesk 现在读不到这个 GitHub 仓库」，保留真实错误详情，唯一按钮是「重新检查」，不误说成没有权限；账号允许失效时才给「登录 GitHub 并允许 DevDesk」。
- [x] 用户从 GitHub 完成选择返回 DevDesk 后（窗口重新获得焦点）自动做只读重新检查，正常返回无需再点“重新检查”；检查中的等待状态不要求用户操作。
- [x] DevDesk 已确认能读取某个 GitHub 仓库后，自动把它加入读取列表并读取 GitHub 仓库资料；界面不再出现「加入同步范围」或「获取仓库信息」按钮，读取中显示「正在读取…」，失败显示「读取失败」+ 唯一「重试」。
- [x] 自动读取成功且只有一个匹配的 GitHub 仓库时，直接建立 ProjectRepo 与 GitHubRepo 关联并只显示「查看 GitHub 仓库」，不再出现第二次确认；该入口进入 DevDesk 的 /github/<repositoryId> 详情页。
- [x] 同一 remote 命中多个 GitHub 仓库候选时，让用户选择一个且不预选；没有候选时显示「没找到能和这个项目对上的 GitHub 仓库」+ 唯一「重新检查」。
- [x] 已关联的 Project 在 GitHub 断开、许可失效、读取失败时仍只显示「查看 GitHub 仓库」并保留原关联，不退回授权或读取状态。
- [x] 正常用户流程不再出现 ProjectRepo、GitHubRepo、同步范围、确认匹配、安装 / 配置 GitHub App、获取仓库信息、连接 GitHub / 接通 GitHub / 授权 GitHub App 等实现或含糊用语；用户文案分得清 DevDesk、GitHub 和 GitHub App DevDesk-Jacksonhua。
- [x] 卡片任一正常状态同一时刻最多一个引导动作按钮，没有主按钮旁边的文本“重新检查”；确认弹窗可保留取消/确认。卡片原项目信息链接、动作独立可聚焦、键盘可达；多 GitHub 仓库汇总可展开逐项处理仍成立。
- [x] 页面加载/扫描不得自动扩大 GitHub App 的仓库访问范围；整个工单不调用 GitHub 写 API、不新增 PAT 输入、不修改 Project 详情页；用户仍在 GitHub 网页允许 GitHub App 及选择仓库访问范围。
- [x] 新增/更新前端测试覆盖以上各状态、按钮只出现一个、从 GitHub 返回自动重查、只读自动继续、唯一候选免二次确认、多候选必须选择、错误/重试、文案不含禁用词；受影响旧测试、类型检查和 apps/desktop build 通过，并在真实窗口验证桌面/窄屏无横向溢出且键盘可达。

## Blocked by

- [0053](0053-project-github-association-guide.md)

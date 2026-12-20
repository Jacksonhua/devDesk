# UX_IMPROVEMENT_PLAN — DevDesk 体验整改优先级与实施计划

- 日期：2026-12-20
- 依据：[UX_AUDIT.md](UX_AUDIT.md)、[PAGE_AUDIT.md](PAGE_AUDIT.md)
- 性质：**本阶段只定义计划，不实施代码。** 下列任务都限定在现有路由、现有只读 IPC、现有 Task 写入与现有数据模型内；不新增产品功能，不改外部只读原则。
- 规模符号：`S` = 局部、可用少量文件完成；`M` = 涉及多个区域或交互；`L` = 跨页面布局／组件整理。规模仅用于排序，不是工时承诺。

## 1. 优先级与原则

### P0：先修入口与找到主要对象

| 任务 | 关联问题 | 规模 | 目标 |
|---|---|---:|---|
| UX-01 默认入口改为 Overview | G-01 | S | 双击应用不再先看数据库诊断 |
| UX-02 Overview 重排为工作日简报 | OV-01–OV-06 | M | 首屏可回答四个问题；0 项与未接入不被夸大 |
| UX-03 Settings 分组 + GitHub 连接可发现 | ST-01–ST-03、GH-01（并定义 GH-04 的直达入口） | M | 从 GitHub 一次点击找到连接／同步范围与已选仓库状态 |

### P1：降低日常任务的阅读和操作成本

| 任务 | 关联问题 | 规模 | 目标 |
|---|---|---:|---|
| UX-04 GitHub 内容优先与同步语义 | GH-02–GH-04 | M | PR／Issue／仓库内容先出现；诊断只在需要时展开；按钮说真话 |
| UX-05 Projects 列表优先、Project Detail 摘要优先 | PR-01–PR-03、PD-01–PD-03 | M | 日常看项目不先填表单；“管理”回到次级 |
| UX-06 Tasks 空态与卡片密度 | TA-01–TA-03 | M | 空态只有一条 onboarding；有数据时先读到 Task 标题和关键属性 |
| UX-07 Activity 展示降噪与默认范围 | AC-01–AC-03 | S/M | 最近活动不再被“今天为空”或长证据卡挡住 |
| UX-08 共用标题层级、对比度与文案分层 | G-02、G-03，并支撑 OV-05、TA-03、AC-03 | M | 从 components/tokens 层统一降噪，不各页各改一套 |

### P2：把契约与占位打磨准确

| 任务 | 关联问题 | 规模 | 目标 |
|---|---|---:|---|
| UX-09 明确并验证真实最小窗口宽度 | G-04 | S | 文档、验收和 Tauri 配置一致；不把模拟器 500px 当实窗能力 |
| UX-10 Agents 占位收敛 | AG-02（能力缺口 AG-01 不在本任务内） | S | 保留诚实 unavailable，只去掉巨标题重复和无用 CTA |

**完整覆盖索引（PAGE_AUDIT 的 32 个问题均有归属）：**

| 任务 | 明确覆盖的问题 ID |
|---|---|
| UX-01 | G-01 |
| UX-02 | OV-01、OV-02、OV-03、OV-04、OV-05、OV-06 |
| UX-03 | ST-01、ST-02、ST-03、GH-01（GH-04 的直达入口部分） |
| UX-04 | GH-02、GH-03、GH-04 |
| UX-05 | PR-01、PR-02、PR-03、PD-01、PD-02、PD-03 |
| UX-06 | TA-01、TA-02、TA-03 |
| UX-07 | AC-01、AC-02、AC-03 |
| UX-08 | G-02、G-03（并支撑各页文案／密度整改） |
| UX-09 | G-04 |
| UX-10 | AG-02 |
| 非纯 UX（能力待 0017+） | AG-01 |

**未作为纯 UX 任务：** AG-01（接入 AI Coding Session）需要 0017–0022 的真实 Provider Adapter、数据契约与后端，不属于“不增加功能”的 UX 整改。GitHub／Agent 的**真实数据填充**同样不在本计划里另造；首页只为将来接入预留同一个位置。

## 2. 可直接进入实施阶段的任务

### UX-01 — 默认入口回到 Overview（P0，S）

**范围：** [App.tsx](../../apps/desktop/src/App.tsx) 根 index 与 `*` 路由；[App.navigation.test.tsx](../../apps/desktop/src/App.navigation.test.tsx)；[ui-foundation.md](../design/ui-foundation.md) 中过时描述。

**做法：**

- index 与未知路径的 `<Navigate>` 目标改为 `MODULES.overview.path`；保留直接访问 `/settings`、刷新任何 hash 路由的现有行为。
- 更新导航测试第 123 行一带的旧语义：root 和 unknown route 进入 Overview，Overview `aria-current="page"`，Settings 仅在其路由 active。不要改 API mock。
- 更新 ui-foundation 的根路径说明和历史注释；不改旧 migration 或任何业务服务。

**验收：**

- Windows 真窗口冷启动直接看到 Overview（而不是 Settings），左侧 Overview 高亮；直接 `/settings` 仍可打开。
- 未知 hash 路径进入 Overview 而不是 Settings；无 IPC 写操作被触发。
- 现有导航／键盘测试更新后全部通过；不删除任何有意义断言。

**为什么先做：** 根因单一、代码面最小，却直接决定用户是否知道从哪里开始。它是首页重排前的必要入口修复。

---
### UX-02 — Overview 重排为「工作日简报」（P0，M）

**关联：** OV-01–OV-06；概念见 [overview-redesign-desktop.png](concepts/overview-redesign-desktop.png)、[overview-redesign-current-empty.png](concepts/overview-redesign-current-empty.png)、[overview-redesign-compact-760.png](concepts/overview-redesign-compact-760.png)。

**范围：** [OverviewPage.tsx](../../apps/desktop/src/pages/OverviewPage.tsx)、[overviewModel.ts](../../apps/desktop/src/pages/overviewModel.ts)、[Overview.test.tsx](../../apps/desktop/src/Overview.test.tsx)、[overviewModel.test.ts](../../apps/desktop/src/pages/overviewModel.test.ts)、[styles.css](../../apps/desktop/src/styles.css) 的 `.overview-*`。若有共享 helper，先抽取而不是复制 ActivityPage 的整套组件。

**做法：**

1. **Layout：** 紧凑 header（本地日期、刷新、更新时间、目的句）；主区两行网格：第一行「我的项目｜AI Coding 最近」，第二行「昨天→今天发生了什么｜今天的 Task」；底部来源细带。≤760 单列顺序按相同优先级堆叠。
2. **Attention：** 0 项且数据完整时渲染单行紧凑状态带（带「查看依据」），不再渲染长规则正文；>0 使用现有 `buildNeedsAttention` 结果逐项紧凑展示。保持 `attentionComplete` 与部分失败提示，不把“未完整读取”当 0 项。
3. **Projects：** 重用 `buildRecentProjects` 的排序／排除／5 项上限与可用性证据；在首页改为每项目一条摘要行（名称、branch pill、脏净状态、最新提交／活动证据、可访问性提示），不显示长路径。保留「查看全部」。
4. **Activity：** 在 `overviewModel` 增加或重写基于现有 `localDateKey` 的 today／yesterday 分组；保留 known/unknown 分区、回填徽标、上限与去重。不要用 collectedAt 进入日期组；没有今天/昨天记录时一个简洁空态。
5. **Today Task：** 今日最多列 3–5 项；状态分布压为紧凑计数条（全部 live Task 的含义标注清楚），空／无今日事项各有单行提示；保留软删除排除、今日定义与 `TODAY_TASK_LIMIT` 对应能力。
6. **AI Coding／GitHub：** AI Coding 常驻右上位置，保持无来源时真实 unavailable（不造 Session）；GitHub 真实连接／选仓库状态移至底部细带，PR／Issue 活动走 daily timeline。使用现有 `getGitHubConnection`、`listSources`、`listProjects`、`listTasks`、`listActivityEvents`；无新 IPC/migration。
7. **部分失败：** 沿用各数据块独立加载与保留 last-good data 的 reducer；新布局中仍显示独立错误／重试与 stale alert，不能用“0 项”遮盖失败。

**验收：**

- 1280×860 真实窗口中不滚动即可看到四个问题的入口与真实摘要；AI Coding 的答案可以且必须诚实为「尚未接入」。
- 760px 真实窗口无横向滚动；卡片按「项目 → AI Coding → 昨天今天 → Task」顺序堆叠。
- 六种关键状态均有截屏／组件测试：真实空数据；有项目；有今天 Task；无今天但昨天有活动；有历史回填；有未知时间；至少一个来源失败保留旧数据。
- 0 项 Needs Attention 高度收为一行级（目标 ≤56px 内容块，含 padding），有事项时仍第一优先。
- 既有 occurrence／detected／backfill／软删除／上限测试保留；新增 yesterday boundary、日期跨日、回填在历史日期、只用现有只读调用。

**不做：** 不改 ActivityPage 与 Activity 后端查询；不在首页添加图表、趋势、AI 摘要、PR 优先级评分或伪计数。

---
### UX-03 — Settings 信息架构与 GitHub 连接可发现性（P0，M）

**关联：** ST-01–ST-03、GH-01、GH-04 的直达链接部分。

**范围：** [DiagnosticsPage.tsx](../../apps/desktop/src/pages/DiagnosticsPage.tsx)、[GitHubConnectionPanel.tsx](../../apps/desktop/src/pages/GitHubConnectionPanel.tsx)、[SourcesPanel.tsx](../../apps/desktop/src/pages/SourcesPanel.tsx)、[GitHubPage.tsx](../../apps/desktop/src/pages/GitHubPage.tsx) 顶部连接入口、相关测试与 README。

**做法：**

- `/settings` 顶部 h1 改为 Settings／设置，旧「本地优先，从可信的底层开始」不再作为 hero；一句简短用途说明 + 一行健康摘要（DB ready schema v14、GitHub已连接/未连接、来源异常数）替代巨型 foundation 区。
- 用现有组件实现页内 tab／二级导航，至少有稳定的三个区：**账号与连接**、**数据来源**、**数据与诊断**。为每个区提供可直达 URL 或可分享状态（具体用 query/sub-route，按现有 HashRouter 约定实现，但 GitHub 入口必须能第一跳定位到「账号与连接」）。
- 「账号与连接」首屏首位是 GitHub 连接卡（未连接显示「连接 GitHub」，已连接显示状态、刷新／断开、同步范围选择）；「数据来源」保留 Project Scanner／Git／GitHub 的启用／刷新／健康三轴；「数据与诊断」容纳 DB metrics、Migration ledger、持久化探针和日志入口，默认可折叠细节。
- **不要改授权与凭据逻辑：** device flow、一次性码、refresh、clear local credentials、selected repo scope、token 不进 DB/DOM 明文等现有行为原样保留。
- GitHub 页头显示真实状态摘要和「连接设置」按钮；点击到 `/settings` 的「账号与连接」而非顶部。若已连接、已选仓库但未同步，GitHub 页显示「已选 N 个仓库，尚未同步」并聚焦同步动作。
- 所有旧设置功能及真实错误／loading 仍存在；tab 切换用键盘可操作并保持可见焦点。

**验收：**

- 从 GitHub 页头／空态**一次点击**可达 GitHub 连接与同步范围；不再需要从 Settings 顶部滚三屏。
- 1280×860 打开 Settings 首屏可见 GitHub 连接状态与入口；Migration ledger／探针不在首屏主位置但仍在「数据与诊断」可用。
- 空态三分支测试：未连接 → 去连接；已连接无可选仓库 → 去选择范围；已连接已选 N 个 → 显示 N 并给同步。相同逻辑覆盖 GitHubRepo／PR／Issue 空态各自实际状态（PR/Issue 可用同原则，不要求本轮一次改完所有子页面）。
- 现有 GitHub connection/selection/source tests 全保留；新测试验证深链接、默认 tab、键盘切换、760px 无横向溢出。

---
### UX-04 — GitHub 首屏内容优先，动作与同步范围一致（P1，M）

**关联：** GH-02–GH-04。

**范围：** [GitHubPage.tsx](../../apps/desktop/src/pages/GitHubPage.tsx)、[GitHubPullRequestsPage.tsx](../../apps/desktop/src/pages/GitHubPullRequestsPage.tsx)、[GitHubIssuesPage.tsx](../../apps/desktop/src/pages/GitHubIssuesPage.tsx)、Repo／PR／Issue 详情中的来源诊断入口、`useGithubRepos.ts` 文案与相应测试。

**做法：**

- PageHeader 下先放真实内容：已选范围摘要（一行）、同步仓库列表（主要）或 PR／Issue 列表（各自页面）。把现有 `GithubSourceSummary`／PullRequest／Issue Diagnostics 改成可展开「同步诊断」或移入诊断 tab／侧栏；正常状态只留一行 compact status，部分失败／STALE 时自动显示 needs-your-attention 行并可展开。
- 同步按钮：至少改清名称与范围——主页面按钮改「同步仓库信息」，并写「PR／Issue 分别在各自页面同步」。若采用统一按钮，必须顺序调用既有 `syncGithubRepos` → `syncGithubPullRequests` → `syncGithubIssues`，显示三阶段各自结果；不能用主 page 成功掩盖另两类未运行。此任务只编排现有只读操作，不新增 GitHub API 能力。
- 空态状态感知：使用已存在的 connection／selected repos／repo list 数据，分支成未连接／未选范围／已选未同步／同步过但空／失败，各自下一步清楚且不互相矛盾。
- 保留真实覆盖／健康三轴，只在次要层；保留所有只读文案与明示不写 GitHub。

**验收：**

- 在有已同步仓库、PR、Issue 的数据状态下（可用现有测试 fixture／备份库做只读验证，不改用户真实数据）首屏可见列表首项或表头，不需要先滚过诊断。
- 未连接、已连接未选、已选未同步三种真实空态文案与 CTA 各自正确；本机“已连接且已选 1 个仓库”不再显示“请先连接”。
- 只有点击「同步仓库信息」时只调用 repo sync，并明确提示 PR/Issue 未同步；若实现统一动作，断言调用顺序、部分失败与最终状态。
- 手动刷新、部分失败保留旧数据、授权失效、只读边界不回归。

---
### UX-05 — Projects／Project Detail：先看项目，再管理

**关联：** PR-01–PR-03、PD-01–PD-03（P1，M）

**范围：** [ProjectsPage.tsx](../../apps/desktop/src/pages/ProjectsPage.tsx)、[ProjectDetailPage.tsx](../../apps/desktop/src/pages/ProjectDetailPage.tsx)、相关 modal 的触发入口与测试、项目相关 CSS。

**做法：**

- `/projects`：有已确认项目时把 `project-scan-panel` 折叠为「＋ 添加项目」按钮／抽屉（复用原表单、目录选择、扫描结果）；无确认项目时默认展开并加简短三步引导。列表卡主行显示项目名称、分支、脏净／失联、最新提交或活动摘要，绝对路径降为次级可展开；保留归档／别名状态 badge。最多扫描表单用 `<details>` 或按钮切换，扫描状态不可丢。
- `/projects/:id`：顶部（meta 后）增加 compact status summary（现有字段：ACTIVE/ARCHIVED、可访问路径、当前 branch/dirty、最近提交、最近观察）；下方页内 tabs／锚点「概览／路径与仓库／历史」或等效分区；「管理路径」和合并／拆分／归档进二级「管理」，默认折叠或菜单。
- 前置条件：候选数不足时合并／拆分按钮 disabled 或隐藏并提供可理解原因，不把用户带入“无法合并”空弹窗；保留所有要求确认的破坏性操作。
- 用户文字：使用「本地工作副本」「仓库关联」优先，把 ProjectPath／ProjectRepo 等技术词放辅助说明；旧安全声明放确认框。

**验收：**

- 有既有项目的 1280×860 首屏至少看到 1 个项目摘要及列表入口；扫描表单默认不再是首屏主导。
- 项目详情首屏看到状态摘要与主内容标题，不需要先经过路径管理；历史区在页内一个选择可达。
- 仅一个 Project 时合并／拆分不可用原因在控件旁；所有确认弹窗、焦点陷阱、错误保留输入、归档别名、拆分校验测试保留。
- 空项目 onboarding、长路径／缺路径／不可访问状态、760px 宽度测试通过。

---
### UX-06 — Tasks：空态只出现一次，卡片只留必要信息

**关联：** TA-01–TA-03（P1，M）

**范围：** [TasksPage.tsx](../../apps/desktop/src/pages/TasksPage.tsx)、Tasks CSS、[Tasks.test.tsx](../../apps/desktop/src/Tasks.test.tsx) 中受影响的视觉/结构断言。

**做法：**

- 当 `tasks.length===0` 时仅渲染一个空看板 onboarding（header 主 CTA 可以保留但不要出现两个 primary 互相竞争）；六列和六条“暂无 Task”隐藏。空态主按钮打开现有新建 modal，焦点与提交行为不变。
- 当有数据时保留六列看板，但简化卡片：
  - 去掉列内重复的状态 badge，保留状态列标题与带 `aria-label` 的原生 `移动 Task…` 控件（可更紧凑，不牺牲键盘）。
  - Project／优先级／截止日期仅非空时以紧凑行内信息出现；未设置不再每条占一全行。DONE 的完成时间保留。
  - 编辑／删除提供轻量图标或紧凑操作，仍是独立可访问按钮；不降低点击目标到不可用尺寸。
- 将排序算法／状态流转说明移到 PageHeader 的帮助／details；删除重复段落。文案要保留 DONE/CANCELLED 语义差异的可见性。
- 更新测试：已有功能测试应保留；只更新原先强制“每列空文案存在”“每卡一定含 StatusBadge／未设置全行”的布局断言，以新可访问设计验证替代。

**验收：**

- 空板截图只有一块 onboarding；有数据截图每列标题/计数清楚，标题是第一视觉元素，常见 1280×860 至少一屏可扫到多张卡的主要信息。
- 所有原生 select、按钮可键盘操作；屏幕阅读器仍有「移动 Task『标题』」名称与当前状态。失败／pending／错误保留草稿、删除恢复、弹窗焦点与 DONE 完成时间等既有测试保持。
- 760px 最小宽度无横向溢出；原有创建、编辑、流转、删除、恢复无需改变行为。

---
### UX-07 — Activity：范围更贴近“最近”，证据渐进披露

**关联：** AC-01–AC-03（P1，S/M）

**范围：** [ActivityPage.tsx](../../apps/desktop/src/pages/ActivityPage.tsx)、[activityFormat.ts](../../apps/desktop/src/pages/activityFormat.ts)、[activityModel.ts](../../apps/desktop/src/pages/activityModel.ts)、[Activity.test.tsx](../../apps/desktop/src/Activity.test.tsx) 的布局断言与 `activityFormat.test.ts`（仅必要时）。

**做法：**

- 默认范围从 `today` 改为既有 **`thisWeek`**（不增加新范围类型）；Today／Yesterday／This Week／Custom 四按钮原样保留，选中的本周显示真实本地周一至范围。这样侧栏“Activity”进入时可看到本周最近活动；若本周全空，空态给出「切换昨天／自定义」或真实下一步。Overview 自身的“昨天→今天”仍由 UX-02 负责。
- 卡片主层改为：标题／摘要行、来源、Project、发生时间或「仅检测到」，必要时短 hash；历史回填和未知徽标留主层。把 `事件类型` raw、完整 sourceId、`timeSource` 原值、完整 `collectedAt` 等放可展开「证据详情」。使用原生 `details/summary` 或现有 button+aria-expanded；可键盘展开、可复制。
- Task 的受控语义（完成/状态转移）仍主层显示，不让用户展开才能知道发生了什么；仅原始技术细节折叠。保留 source type raw 在展开中可追溯，不隐藏证据数据。
- 压缩范围卡：少一句重复 count，时区与 occurred 说明放小字／帮助；空态不再重复整个长日期句。

**验收：**

- 默认打开为本周；Today/Yesterday/Custom 与日期边界测试更新并保持；空周可看到可执行下一步。
- 有数据时 1280×860 比现在一屏能识别更多事件标题；展开详情后所有原始证据字段（sourceId、timeSource、raw eventType、occurred/collected）仍可读可复制。
- `occurredAt=null` 不进日期桶、未知检测时间只显示 collected、回填徽标和混排排序全部保持；没有事件操作按钮。

---
### UX-08 — 共用排版、对比度与文案分层（P1，M）

**关联：** G-02、G-03；支撑 OV-05／TA-03／AC-03／PD-03／ST-02／ST-03／ST-04 的共用部分。

**范围：** 全局共享 UI token 与样式、`PageHeader` 或新增可复用的 help/details 样式；不是给每页另起一套 CSS。

**做法：**

- 设计两类页头：Overview 工作台大标题适度收敛；操作页面紧凑标题（建议 28–32px），描述最多一行；已有用于 modal/表格的标题不放大。
- 调整 `--ink-tertiary` 或改其功能性用途，保证功能性文字对 surface-1/2 ≥4.5:1；最小功能性文字建议 11px 起。对比度用脚本验证并固定快速检查；不要只加粗或用纯颜色区分。
- 定义一套“规则说明／技术证据”渐进披露样式（原生 details/summary 或现有 Button 扩展），减少卡片内重复的长段落；保留必须邻近的诚实标签与错误。
- 更新 `ui.test.tsx`／样式相关测试与视觉证据；不改变控件语义、焦点行为、鼠标/键盘目标。

**验收：**

- 共享组件层的视觉改动可被所有页面一致继承；不出现第二个 token 体系。
- 小字对比度检查记录实际比值；最低可读性达到选定标准；在 100% 与 150% Windows 缩放下主要文字可读。
- 与 UX-02／04／05／06／07 同时实施时，由各页面任务负责自己的行为测试，UX-08 只负责基础层；同一文件的小范围修改要串行整合，不并发写同一 CSS 区域。

---
### UX-09 — 明确并验证真实最小窗口宽度（P2，S）

**关联：** G-04。

**做法：**

- 建议本轮**保持 `minWidth: 760`**（已有真实窗口最小宽度验证可用），不为了打勾降低到 500 再引入新布局风险。更新 [ui-foundation.md](../design/ui-foundation.md)、[apps/desktop/README.md](../../apps/desktop/README.md) 与其他仍声称 500px 实窗走查的文档；明确 CSS 的 ≤560 规则是可用的窄布局余量还是实际支持范围，不能把它写成已实窗支持。
- 若产品决定要窄于 760，则 `minWidth` 调低并另开任务用真实 CUA Resize 在 500px 验证所有页面、导航、模态和表格 + 无横向滚动；不要只信 DevTools `Emulation`。

**验收：**

- 文档、config、验收记录口径一致；真实最小窗口截图/尺寸日志存在。
- 760 最小宽度下主导航全七项可见、所有页面无横向滚动、主要操作可点到；如有回归则修复而非隐藏菜单。

---
### UX-10 — Agents 占位收敛（P2，S）

**关联：** AG-02；AG-01 仅作为能力背景。

**范围：** [ModulePlaceholder.tsx](../../apps/desktop/src/pages/ModulePlaceholder.tsx)（当前仅 Agents 使用）、对应 node/module 测试与文档。

**做法：**

- h1 保持 `Agents`，下面一个紧凑 unavailable 区一次说明「尚未接入／不会显示占位统计」；去掉 64px「Agents 尚未接入」和脚注的第三次重复。
- 将唯一 CTA 由不相关的「查看本地诊断」改为可解释的「查看接入说明」或纯文本计划（Codex → OpenCode → Claude Code）；如果没有可靠目标页，宁可不放按钮，不把用户送到无关 Settings。
- 不调用新 API，不渲染 Provider 计数或 Session 假数据，不为未来 Provider 写 UI 特判。

**验收：**

- 空状态仍真实、无 IPC 调用、无假数据；一屏内读完，标题语义正常。
- 除非 0017+ 真实能力已上线，否则不得把这里写成已连接／暂不可用等外部健康状态；也不把 AG-01 的本轮 UX 完成误报成 AI Coding 功能已交付。

## 3. 建议实施顺序与并行边界

1. **立即：UX-01。** 单点根因，最小改动，直接解除“启动进错页”。
2. **随后：UX-03（Settings/GitHub discoverability）与 UX-08 的基础 token/标题调整。** UX-03 解决用户刚遇到的具体挫败；UX-08 为首页和其余页提供统一层级。同一 `styles.css` 若要并行，先约定仅改不同选择器区域，避免再次共享文件冲突。
3. **UX-02 Overview 重排。** 在入口与基础样式确定后执行；需要 UX-02 的模型／页面／测试在一个任务内完成，不同 agent 不要同时改 `overviewModel.ts` 与 `OverviewPage.tsx`。
4. **UX-04 GitHub 与 UX-05 Projects／Project Detail。** 与 UX-03 的 GitHubPage header／Settings 链接有耦合，最好先做 UX-03 或同一 owner 接续；不要两边并行改同一空态区域。
5. **UX-06 Tasks、UX-07 Activity。** 互相独立，可并行（各自文件独立工作树与 target），但都要等 UX-08 的共享样式约定确定后收口。
6. **最后：UX-09、UX-10。** 文档/占位低风险，可独立收尾。

**停止条件：** 任一页面的改动若需要新增后端 API、新事件生产者、新数据表或伪造当前不存在的数据，应停止并回到产品范围评审；本轮 UX 整改不应以此实现。

## 4. 端到端验收与度量

### 4.1 真实窗口步骤（实施后）

1. 从安装版双击冷启动：首屏应是 Overview，Overview 导航项为当前；无需滚动，1280×860 中可定位存放「需要关注／我的项目／AI Coding 最近／昨天今天／今天的 Task」标题和实际摘要。
2. 点击 GitHub → 在页头一次点击「连接设置」应直达 GitHub 连接区；检查未连接、已连接未选仓库、已选未同步、已同步有空或内容四态呈现真实且下一步明确。
3. Projects：有项目时首屏看到项目列表；点击「添加项目」打开原扫描表单；无项目首次进入有 3 步引导。Project Detail 首屏看到摘要；管理区折叠；不足以合并时合并禁用且说明原因。
4. Tasks：先看空态（只有一个 onboarding），再用测试数据（可备份／恢复本地 DB）看多条任务：标题先于元数据，状态控件键盘可操作；完成、删除、恢复等原行为不变。
5. Activity：默认本周；检查 Today／Yesterday／This Week／Custom、回填、未知时间、Task 操作；展开证据详情可看到原字段。
6. 真正拖动 Windows 窗口到最小（约 760px）检查四问顺序、导航、卡片和操作，无横向滚动；不拿浏览器 emulation 代替。
7. 让一个来源读取失败（隔离测试 DB 或现有测试夹具）：首页仍保留旧真实数据并显示失败告警；Needs Attention 不把失败误显示为 0 项。

### 4.2 设计与测试验收

- 原有真实数据与只读契约不回归：`Source Health / Sync / Freshness`、Activity occurred/collected、history backfill、Task soft delete、Project alias/history 等测试全部保持有效；只更新与视觉结构强绑定的旧选择器/文案断言。
- 新组件与切换状态要有键盘 + 可访问名称测试；颜色不单独传达状态；对比度和 760px 实窗证据纳入交付。
- 外部审核时附：首屏前后截图（当前真实状态 + 示例填充态分开标注）、问题 ID 与修复对照、无新增后端/API 的 diff 说明。

### 4.3 衡量是否解决用户原始不满

| 用户原话／目标 | 实施的验收信号 |
|---|---|
| 打开应用不知道先看哪个 | 冷启动 Overview 高亮；四问区块首屏可见；无需额外点击或滚动定位主要答案 |
| 首页按工作过程，不是数据模块 | 布局顺序、标题和链接在可读性测试中让用户按「关注→项目/AI→变化→Task」叙述；根源不再是 API 返回顺序 |
| 想知道 AI Coding 最近在做什么 | AI Coding 位置真实且显著；未接入时清楚说明不造假；接入后同位置填真实 Session |
| 找不到 GitHub 登录 | GitHub 页面一次点击直达连接区；已连接且已选状态的文案与真实状态一致 |
| 简单、清晰、低认知负担 | 首屏规则文案减少，功能元数据可展开；功能性小字可读；空态不重复；各页有一个明显主任务 |

## 5. 本轮交付物清单

- [UX_AUDIT.md](UX_AUDIT.md)：整体诊断、四问检验、首页重设计说明、Top 5、建议重设计／保留、验证标准。
- [PAGE_AUDIT.md](PAGE_AUDIT.md)：全局 + 8 个页面 32 项问题（每项含当前表现、用户问题、原因、推荐、优先级与证据）。
- 整改后首页概念图（3 张，PNG）：[桌面示例数据](concepts/overview-redesign-desktop.png)、[当前真实状态](concepts/overview-redesign-current-empty.png)、[760px 最小宽度](concepts/overview-redesign-compact-760.png)；可编辑来源 [overview-concept.html](concepts/overview-concept.html) + [overview-concept.css](concepts/overview-concept.css)。
- [evidence/](evidence/)：本机当前 8 个页面的真实桌面／最小宽度截图，以及标注为历史参考的填充状态截图。

**本阶段到此只完成审查与方案；未修改任何产品代码、测试或运行数据库。**

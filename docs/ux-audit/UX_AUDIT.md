# DevDesk UX Audit

- 审查日期：2026-12-20
- 审查对象：已安装的 DevDesk `0.1.0`（本地 `main` `d22a058` 对应的 v14 构建；27 / 38 个任务完成）
- 审查范围：Overview、Projects、Project Detail、Agents、Tasks、GitHub（含其列表／详情入口）、Activity、Settings；Windows 真实窗口缩放至最小宽度
- 审查性质：**只审查与提案，不修改产品代码、不增加产品功能、不改变架构或外部只读原则**
- 配套交付：[PAGE_AUDIT.md](PAGE_AUDIT.md)（逐页问题清单）、[UX_IMPROVEMENT_PLAN.md](UX_IMPROVEMENT_PLAN.md)（优先级与实施计划）、[设计概念图](concepts/)、[窗口证据](evidence/)

## 1. 结论摘要

DevDesk 的**视觉语言、共用组件、真实数据态度和证据语义已经成型**：深色 linear.app 语言一致，Lucide 图标、共同的 `PageHeader` / `StatePanel` / `StatusBadge`、明确的 loading / error / unavailable、以及「发生时间 vs 仅检测到」「历史回填」等诚实表达都应保留。

当前最影响体验的不是视觉不统一，而是**产品把“数据模块”做得比“开发者的一天”更清楚**：

1. **启动根本不会进入 Overview。** `/` 与未知路径仍重定向到 `/settings`，实际打开看到的是数据库健康与 Migration 页面；测试甚至仍写着“root route to the only real page, diagnostics”。用户当然不知道应该先看哪。
2. **即使进入 Overview，第一个 1280×860 屏幕也不能回答四个问题。** 首页先是一块巨大的标题说明，再是一整块规则文字很多的 Needs Attention；「最近项目」「Agents」被压到首屏下方，GitHub 只露出状态卡。它仍是 API 结果平铺，不是工作简报。
3. **GitHub 登录隐藏在 Settings 的第三屏左右。** GitHub 页面的空态只给一个去 `/settings` 顶部的链接；Settings 同时堆着数据库诊断、GitHub 连接、同步仓库和来源诊断，没有页内导航。用户实际反馈“没有 github 登录功能”，我实际打开安装了 v14 的 DevDesk，登录入口确实存在且已连接，但入口被发现性不及格。
4. **几乎每个页面都先讲系统如何实现，再让用户做自己的事。** 规则定义、原始枚举、同步诊断先于项目列表、PR／Issue、Task 或活动。Settings、GitHub、Project Detail 尤其明显。
5. **日常扫描被小字、重复状态和长规则说明淹没。** Task 卡片在六列窄栏里重复显示列状态、状态徽标、状态下拉和未设置的元数据；Activity 每条卡片同时铺开六类技术字段；更小的文字使用低于 WCAG AA 的 tertiary 色。

一句话：**模块本身合理，问题在入口、默认落点与首页工作顺序；不需要推翻已交付页面，而应把“今天先看什么”做实。**

## 2. 审查方法与观察到的事实

### 2.1 读过的依据

- [PRD](../../DevDesk_Documentation/product/PRD.md)，特别是 §1–§5 的产品问题、Dashboard 优先级、各页面职责。
- [UI_UX_SPEC](../../DevDesk_Documentation/design/UI_UX_SPEC.md) §2 信息架构、§3 页面职责、§4–§8 视觉／状态／可访问性。
- [DESIGN.md](../../DESIGN.md) 的 linear.app 视觉方向与共享控件约束。
- [ARCHITECTURE.md](../../DevDesk_Documentation/architecture/ARCHITECTURE.md) 的分层、数据流、只读与证据边界。
- [ui-foundation.md](../design/ui-foundation.md)、[overview-0012.md](../design/overview-0012.md)、[needs-attention-0013.md](../design/needs-attention-0013.md)、[git-change-activity-0016.md](../design/git-change-activity-0016.md) 与 [ADR-0022](../../DevDesk_Documentation/adr/0022-git-change-events-from-observed-net-differences.md)。
- 当前页面与共享样式源码（具体位置见 [PAGE_AUDIT.md](PAGE_AUDIT.md) 每项「证据」）。

### 2.2 真实窗口审查

通过 CUA 打开本机已安装的 DevDesk，逐页导航并读取真实可访问性树与截图；没有修改任何表单、设置、项目或数据。审查时本机真实状态为：

- `carr_demo` 是唯一已确认 Project，路径可访问，`master` 有未提交变更；
- 有真实 GitHub 连接，已选择一个范围仓库，但还没有执行仓库快照同步；
- Tasks 为空、Activity 为空、Agents 尚未接入；
- Settings 显示 SQLite / WAL / 外键 / schema v14 / 2 条持久化探针。

桌面窗口约 1282×892（内容接近 1280×860），随后实际缩到最小宽度。**真实最小窗口为约 762×933**，不是 500px：`tauri.conf.json` 的 `minWidth` 是 760；虽然 CSS 有 560／500 规则，但从正常 Windows 窗口拖拽无法到达。所有当前状态截图在 [evidence/](evidence/)，包括：

- [Overview 桌面](evidence/overview-desktop.png) / [最小宽度](evidence/overview-narrow.png)
- [Projects 桌面](evidence/projects-desktop.png) / [最小宽度](evidence/projects-narrow.png)
- [Project Detail 桌面](evidence/project-detail-desktop.png) / [最小宽度](evidence/project-detail-narrow.png)
- [Agents 桌面](evidence/agents-desktop.png) / [最小宽度](evidence/agents-narrow.png)
- [Tasks 桌面](evidence/tasks-desktop.png) / [最小宽度](evidence/tasks-narrow.png)
- [GitHub 桌面](evidence/github-desktop.png) / [最小宽度](evidence/github-narrow.png)
- [Activity 桌面](evidence/activity-desktop.png) / [最小宽度](evidence/activity-narrow.png)
- [Settings 首屏](evidence/settings-desktop.png)、[GitHub 连接](evidence/settings-desktop-section-1.png)、[同步范围与来源](evidence/settings-desktop-section-2.png)、[来源状态](evidence/settings-desktop-section-3.png)、[最小宽度首屏](evidence/settings-narrow-top.png)

数据填充状态另参考了本版本验收留存的 [0016 Activity 截图](evidence/activity-populated-reference-0016.png)，以及结构基本沿用、但早于删除按钮的 [0007 Task 看板历史截图](evidence/tasks-populated-reference-0007.png)。后者只作密度参考，不当作当前构建截图。

### 2.3 限制

- 没有进行有主持人的可用性实验或量化计时；「10 秒四问」是按真实窗口首屏与页面结构做的专家走查，不包装成用户测试数据。
- 没有修改本机数据去制造每条 loading／error／stale；这些状态由当前源码、共享组件和既有测试核对。结论没有把未实际触发的状态当成已观察缺陷。
- 没有验证真实 GitHub 仓库同步后的 PR／Issue 列表外观；列表／详情代码与布局参与了阅读，但不伪造填充截图。
- 没有改代码或写产品功能。概念图中的示例项目、Task 和事件**明确标注为示例数据**；当前状态概念图只重排本机真实存在的 `carr_demo`、GitHub 连接状态与空状态，没有新增示例 Task／Activity／Agent。

## 3. 「10 秒回答四个问题」逐项检验

标准：从双击 DevDesk 到打开默认窗口，未滚动、未搜索、未点其他导航时，能否快速确定答案。

| 用户问题 | 当前默认打开时发生什么 | 结论 | 目标落点（见 §4 概念） |
|---|---|---|---|
| 1. 我现在有哪些项目？ | 默认先到 Settings，完全看不到；即使切到 Overview，最近项目也在 1280×860 首屏下沿／折叠以下，需要滚动。Projects 页则是大扫描表单在项目列表之前。 | **失败** | Overview 上部「我的项目」：名称、分支、脏净状态、最新提交，最多 5 个，一眼扫完；链接 Projects 查看全部。 |
| 2. 昨天和今天我的工作发生了什么？ | Overview 的最近活动在首屏可见，但它是全时段最近 5 条 + 3 条未知，不与今天／昨天对齐；Activity 默认仅「今天」，常常一打开是空。 | **部分失败** | Overview「昨天 → 今天发生了什么」按本地日期分组；已确认发生与「仅检测到」彻底分开，历史回填只待在真实历史日期及徽标内。 |
| 3. AI Coding 工具最近在做什么？ | Overview 的 Agent 卡在首屏下方；Agents 页没有会话、只有 unavailable。实际原因是 0017–0022 尚未实现，不能用文案解决成“已支持”。 | **当前不能回答（来源未接入）** | Overview 右上保留同等位置的「AI Coding 最近」诚实占位，写清计划来源和真实状态；接入后复用同一位置，不在首页制造假会话。 |
| 4. 有什么事情需要我关注？ | Overview 最上方 Needs Attention 最醒目，真实规则也给出了 0 项或具体条目；答案是“现在没有”。但 0 项时仍是一整块大规则说明，占掉约 166px。 | **基本通过，但可以更轻** | 0 项时收成一条状态带；>0 时才展开条目，仍排在最前。用紧凑行显示逾期 Task 或来源问题，动作只是跳转。 |

**判定：当前版本从默认启动到不滚动，四问不能全部回答。** 这不是因为模块不够多，而是首页默认落点、信息排序、零态占地和文案层级都还以“系统模块完整”为中心。

## 4. 建议：把 Overview 改成开发者的「工作日简报」

方向：**不新增模块、不推翻 Projects／Tasks／Activity／Agents／GitHub；让 Overview 成为四问的入口，所有子页面继续承担完整工作。**

### 4.1 信息顺序

1. **紧凑页头**：保留 Overview 名称、本地日期、刷新／最后读取时间；用一句目的说明取代实现术语。首屏标题不再占用 64px 级别的 hero 高度。
2. **需要关注**：优先级仍最高。有事项时展开紧凑行（原因、涉及项目、时间、链接）；0 项时只留一条可扫过的细状态带，带「查看依据」。不能把「0 项」说成系统全部健康，仅陈述没有命中确定规则。
3. **第一行：我的项目｜AI Coding 最近**
   - 左 60%「我的项目」：每项目一行，名称 + 分支／脏净 + 最新提交 + 最近活动证据；最多 5 项，全部项目链接。它直接回答“我有哪些项目”。
   - 右 40%「AI Coding 最近」：当前真实显示「尚未接入」及计划验证顺序；将来真实接入 Session 后填在这里。不展示假数量、假会话或假状态。
4. **第二行：昨天到今天发生了什么｜今天的 Task**
   - 左侧较宽时间线：按「今天」「昨天」本地日期分组；每行只保留时间、来源、标题、Project；历史回填保留明确徽标；没有严格发生时间的观察另列「仅检测到」，不混入日期计数。完整 Activity 链接保留。
   - 右侧今日 Task：最多列出今天到期／今天创建的 2–3 个关键项（当前 `TODAY_TASK_LIMIT` 可保留但视觉上收敛），含优先级、Project、状态；状态分布压成紧凑小计数，不让六状态统计抢走“今天做什么”的主位。
5. **底部细状态带**：GitHub 连接／已选仓库／最近同步、Project Scanner 与 Git 的状态作为一行次级信息。来源异常自然进入 Needs Attention；不需要在首页重复整套来源面板。

### 4.2 设计概念图

以下均为**静态概念图，不是已实现界面**；由 [overview-concept.html](concepts/overview-concept.html) + [overview-concept.css](concepts/overview-concept.css) 使用现有 tokens 的本地渲染。概念只复用现有信息与动作，不需新后端。

#### 桌面示意（1440×1040，示例数据）

![整改后的 Overview 桌面概念图（示例数据）](concepts/overview-redesign-desktop.png)

图中 1 项逾期 Task 触发顶部紧凑提醒；两行主区把「我的项目」「AI Coding」「昨天→今天」「今天的 Task」同时放进首屏；GitHub 连接状态收到底部细带。示例数据只用于展示版式，所有示例 Task／Activity 均不代表真实数据。

#### 依据当前本机状态重排（1280×900，无示例 Task／Activity）

![整改后的 Overview：当前真实状态](concepts/overview-redesign-current-empty.png)

仍然显示真实 `carr_demo`、Git 分支与脏状态、GitHub 已连接且 1 个仓库尚未同步、Agents 未接入、没有 Task／Activity；零项 Needs Attention 只占一条状态带。

#### 真实最小窗口宽度（760×1900，示例数据）

![整改后的 Overview 在 760px 下的堆叠](concepts/overview-redesign-compact-760.png)

最小宽度下保持品牌行与七项导航可见；四问顺序变为项目 → AI Coding → 昨天／今天 → Tasks，不靠横向滚动。概念图 760px 与当前真实最小宽度一致；不把它宣传为已支持 500px。

### 4.3 为什么这比继续堆卡片好

- 回答顺序与开发者的问候顺序一致：**有什么要关注 → 我的项目／AI 最近 → 昨天今天发生了什么 → 今天做什么**。
- 保留所有已有路由与深度：卡片上的「全部项目」「完整 Activity」「打开看板」「查看 Agents」把用户送到专门页面，而不是在首页复制全部页面。
- 把“说明规则”从视觉主路径移除，不以删除信息为代价：规则可以进可展开说明或文档，诚实标签（历史回填、仅检测到、未接入）必须留在数据旁边。
- 对 0 项、未接入、尚未同步有专门版式，不再用同样的粗面板和长段落对待每种状态。

## 5. 当前最影响使用体验的五个问题

1. **P0 `G-01`：默认入口错位。** 打开 DevDesk 进入 Settings，而不是 Overview；根因是 0037 时期的占位路由未随 0012 更新，[App.tsx:32,54](../../apps/desktop/src/App.tsx)、[App.navigation.test.tsx:123](../../apps/desktop/src/App.navigation.test.tsx)、[ui-foundation.md:24](../design/ui-foundation.md) 仍保留旧行为。这是最先要修、成本最小、收益最大的入口问题。
2. **P0 `OV-01`：Overview 首屏层级不回答四问。** 技术说明和巨大的标题占位、Needs Attention 零态很大、最近项目与 AI Coding 在折叠线下；[OverviewPage.tsx:435-444,467-566,568-904](../../apps/desktop/src/pages/OverviewPage.tsx)。
3. **P0 `ST-01` / `GH-01`：GitHub 连接入口难以发现。** GitHub 页空态链接到 Settings 顶部；Settings 无页内导航，登录／连接位于数据库诊断、Migration 和探针之后。用户实际反馈找不到 GitHub 登录。证据：[GitHubPage.tsx:396-405](../../apps/desktop/src/pages/GitHubPage.tsx)、[DiagnosticsPage.tsx:112-241](../../apps/desktop/src/pages/DiagnosticsPage.tsx)、[settings-desktop.png](evidence/settings-desktop.png)、[settings-desktop-section-1.png](evidence/settings-desktop-section-1.png)。
4. **P1 `GH-02` / `PD-01` / `ST-03`：诊断和内部管理先于用户内容。** GitHub 首屏先看到大块来源健康卡；Project Detail 先是「管理路径」和路径快照；Settings 首屏是 schema ledger。用户的主问题（PR/Issue、项目进展、连接账户）都被压后。
5. **P1 `OV-05` / `AC-02` / `TA-02` / `G-03`：日常视读过载。** 规则说明被写进每个面板的正文，Activity 卡片摊开所有技术证据，Task 卡片重复状态且显示未设置字段，小号弱文本对比度不足。页面“都有信息”，但眼球找不到今天真正重要的三件事。

## 6. 建议重新设计的页面

| 范围 | 建议 | 不改什么 |
|---|---|---|
| **Overview** | **重新组织信息架构**，采用 §4 的工作日简报（布局与层级可重做，数据与动作沿用现有 API） | 不增加假数据、不改事件语义、不动后端 |
| **Settings** | **结构重设计**：拆为「账号与连接」「数据来源与同步」「数据库与诊断」可发现的分组／页内导航；GitHub 连接是账号区首要内容；健康总览留顶部，Migration ledger／探针降为高级诊断 | 不暴露可编辑 TTL、不把凭据显示出来、不添新来源 |
| **GitHub 及其列表入口** | **部分重排**：首屏先显示连接／已选仓库／未同步或已同步状态 + 内容；诊断折叠为可展开区域；状态感知空态；写清各同步动作范围 | 只读限制、单一 github.com 账号、最小权限不变 |
| **Project Detail** | **部分重排**：顶部增加基于现有字段的状态摘要；主内容先显示当前项目状态／变更／历史；管理操作集中在「管理」区；无效的合并／拆分不可当作可用动作 | 合并／拆分安全预览、确认、别名与历史保留全部保留 |
| **Tasks** | **密度与空态重设计**：空看板只给一个 onboarding；已加载时保留六列，但卡片只留下必要信息、去掉列内状态徽标和全宽移动下拉的重复；移动／编辑／删除可放紧凑操作或浮层 | 六状态自由流转、键盘可用、DONE/CANCELLED 语义、删除／恢复不变 |
| **Activity** | **展示降噪**：保留日期分桶和证据字段，默认摘要只显示标题／来源／Project／发生或检测时间；technical evidence 可展开；提供更符合“最近发生了什么”的首屏范围 | occurredAt／collectedAt／回填／仅检测到规则不变 |
| **Projects** | **列表优先**：已有 Project 时默认折叠扫描表单为「添加项目」入口；项目名称、分支、脏净、最近变化升到卡片主层 | 显式扫描确认、不静默创建、ProjectPath 身份与归档规则不变 |
| **Agents** | 保留诚实 unavailable，但收成更简洁的占位，不要巨标题重复三次 unavailable；真正内容由 0017–0022 解锁 | **不能用文案、假 Session 或占位指标假装已接入** |

## 7. 建议保留的页面与交互

- **唯一 AppShell 与左侧导航**：七个入口、图标、分组、当前态 `aria-current`／焦点环、最小宽度下的顶部换行导航都清晰；不新增第二套导航。导航保持稳定；首页承接“先看哪个”，命名与分组微调只作 P2 优化。
- **整体视觉语言**：画布／表面层级、细线、淡紫蓝唯一强调、中文系统字体、Lucide 图标、克制的圆角与动效已经统一，具有产品辨识度。无需换肤、无需加渐变、阴影、插画或仪表盘图表。
- **Projects 的确认与生命周期模型**：扫描 → 候选 → 显式确认；归档与可访问性分开；合并保留别名、拆分显式移动、危险动作说明与确认，这些都应原样保留。只需把日常查看放在管理动作之前。
- **Tasks 的核心操作模型**：六列固定、任意状态流转、原生选择控件可键盘操作、优先级与本地日历日期、DONE／CANCELLED 规则、逻辑删除与恢复、模态焦点陷阱和错误保留草稿，都是成熟交互；不因去密度而牺牲可访问性。
- **Activity 的证据诚实性**：历史回填徽标、occurredAt 与 collectedAt 分列、未知时间独立「仅检测到」区、回填不伪装刚刚发生、原始来源对象 ID 可追溯。应保留数据，只把技术细节改为渐进披露，不可隐藏证据。
- **Overview 的部分失败保护**：独立读取各数据块、刷新失败保留上次真实数据并明确告警、不把错误变成 0／空，这些是做得好的可靠性基础；重排时保留。
- **GitHub 的授权与状态模型**：device flow 一次性配对、OS 凭据库、显式选择同步范围、不填 PAT、只读不写、健康／同步／鲜度三轴分离。需要的是让入口与主操作可发现，而非改授权协议。

## 8. 可直接进入实施阶段的改进任务

无需等待新功能即可开始的前四项：

1. **`UX-01` P0 默认入口修复**（S）：`/` 与未知路由改为 `/overview`；更新测试与过时设计说明。验收：双击安装版首屏直接是 Overview，Settings 仍可直接访问。
2. **`UX-02` P0 Overview 四问首页重排**（M/L）：按 §4 与概念图重排现有 5 个只读来源，压缩 hero、Needs Attention 零态、按今天／昨天分组活动、紧凑项目与 Task，诚实保持 Agents unavailable。验收：1280×860 首屏可见四问入口；真实最小宽度无横向滚动；现有刷新／部分失败／历史回填／未知时间测试继续通过。
3. **`UX-03` P0 Settings 与 GitHub 连接可发现性**（M）：Settings 分成可发现的三个分组（页内 tab 或锚点导航），GitHub 连接在第一分组；GitHub 页顶部直达该分组的链接，并让空态识别已连接／已选仓库／未同步。验收：从 GitHub 页最多一次点击到连接／同步范围；用户无需滚过数据库诊断找到登录。
4. **`UX-04` P1 GitHub 首屏内容优先与同步语义澄清**（M）：来源诊断折叠；仓库／PR／Issue 列表成为首屏主体；「同步所选仓库」改称「同步仓库信息」或明确三阶段同步范围／状态。验收：有数据时首屏可见列表；无数据时 CTA 与实际调用一致，不暗示一次同步所有内容。

其余可直接任务见 [UX_IMPROVEMENT_PLAN.md](UX_IMPROVEMENT_PLAN.md)：`UX-05` Projects/Project Detail、`UX-06` Tasks 密度与空态、`UX-07` Activity 降噪与默认范围、`UX-08` 共用排版／对比度／文案、`UX-09` 最小宽度契约、`UX-10` Agents 占位收敛。Agents 的真实采集能力仍属于后续产品纵向切片，不列入纯 UX 整改。

## 9. 验证下一步是否成功的标准

- 全新启动**默认落在 Overview**；窗口标题／导航当前态正确。
- 在 1280×860 内容区、不滚动时可以看到并回答四个问题（AI Coding 的真实答案可以是「尚未接入」）；在真实最小宽度 760 下按同一顺序堆叠、无横向滚动。
- Needs Attention 0 项时不再占一整块规则面板；>0 时仍是首屏最高优先级且有来源、原因、时间。
- Overview 的「昨天到今天」与 Activity 的日期分桶使用同一本地日期规则；回填、未知发生时间、部分刷新失败、无数据空态均不撒谎。
- 用户反馈过的问题有直接回归用例：**从 GitHub 页面一次点击能到 GitHub 连接／同步范围，且即使未滚动过数据库诊断也能找到已连接状态与登录／重新授权入口。**
- 不改后端数据模型、不增加事件生产者、不增加假数据、不添加通知、不影响只读与历史归因规则。

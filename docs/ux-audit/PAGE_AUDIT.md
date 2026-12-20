# PAGE_AUDIT — DevDesk 逐页面问题清单

- 日期：2026-12-20
- 对象：已安装 DevDesk `0.1.0`，schema v14，本地 main `d22a058`
- 证据目录：[evidence/](evidence/)（真实窗口；截图包含本机路径／测试仓库名，属本地审阅证据）
- 整体结论与首页重设计见 [UX_AUDIT.md](UX_AUDIT.md)；实施拆解见 [UX_IMPROVEMENT_PLAN.md](UX_IMPROVEMENT_PLAN.md)

## 优先级定义

- **P0：** 不修就会让用户进错页面、找不到核心入口，或首页无法完成主要目标；应先做。
- **P1：** 明显拖慢日常任务、增加认知负担或造成误导；下一轮整改。
- **P2：** 一致性和打磨；不阻塞当前使用。

## 总览

| 页面 | 当前主要任务 | 审查结论 | 主要问题 |
|---|---|---|---|
| 全局壳 | 在模块之间移动 | 视觉一致；默认入口错位 | G-01–G-04 |
| Overview | 一眼了解当前开发工作 | **需重新组织信息架构** | OV-01–OV-06 |
| Projects | 查看并确认本地项目 | 扫描表单压过项目列表 | PR-01–PR-03 |
| Project Detail | 看项目状态并管理路径／关联 | 管理信息先于项目状态 | PD-01–PD-03 |
| Agents | 看 AI Coding 最近工作 | 诚实占位；能力尚未接入 | AG-01–AG-02 |
| Tasks | 管理自己的任务与状态 | 空态重复；有数据时卡片过载 | TA-01–TA-03 |
| GitHub | 查看 PR／Issue 与同步状态 | 诊断先于内容，连接入口难找，动作名称含混 | GH-01–GH-04 |
| Activity | 看近期证据时间线 | 语义正确；默认范围与卡片密度拖累扫读 | AC-01–AC-03 |
| Settings | 连接账号、配置来源、诊断 | 三类内容混为一页，认证藏在深处 | ST-01–ST-04 |

---

## 0. 全局壳与共用模式

### G-01 启动默认落在数据库诊断，不落在 Overview

- **优先级：** P0
- **当前表现：** `/` 与 `*` 都 `<Navigate to="/settings">`。真实双击安装版后第一屏是「本地优先，从可信的底层开始」的 Settings 诊断页；`overview` 只在点左侧导航后出现。对应测试仍名为 “sends the root route to the only real page, diagnostics”，说明理由在 [ui-foundation.md:24](../design/ui-foundation.md) 也仍是“保证用户进入时不落在只有占位内容的页”。
- **用户遇到的问题：** 打开 DevDesk 后不知道从哪里开始；先被 SQLite、WAL、Migration 列表迎接，无法在 10 秒内看到项目、Task、活动或 GitHub 入口，容易以为这是开发调试工具。
- **问题产生的原因：** 入口默认值来自 0037 时 Overview 还是占位页的历史决定；0012 已交付真实 Overview 后，路由、测试和说明没有同步改为首页。
- **推荐改进方式：** `/` 与未知路由统一跳到 `/overview`，`/settings` 保留直达。同步改 [App.navigation.test.tsx:123](../../apps/desktop/src/App.navigation.test.tsx) 与过时的 ui-foundation 描述。验证冷启动、刷新、未知 hash URL 三种入口。
- **证据：** [App.tsx:32,54](../../apps/desktop/src/App.tsx)、[App.navigation.test.tsx:123](../../apps/desktop/src/App.navigation.test.tsx)、[ui-foundation.md:24](../design/ui-foundation.md)、[settings-desktop.png](evidence/settings-desktop.png)（实际启动画面）。

### G-02 每个页面都使用同等巨大的 hero 标题，工作区被挤到下方

- **优先级：** P1
- **当前表现：** 共用 `PageHeader` 的 h1 是 `clamp(40px, 5vw, 64px)`，描述 15px，下边距 30px；Overview、Projects、Tasks、GitHub、Activity 的标题都是巨幅英文单词加两行长解释。1280×860 下通常顶部 150–225px 是标题区；Settings 又是另一套同样巨大、max 58px 的「本地优先」hero。
- **用户遇到的问题：** 每个操作页看起来像营销 landing page；进入页面后先看到命名和复述，真正的列表、项目状态或行动按钮被推到下一屏；页面之间缺少「首页概览」与「操作画布」的层级差别。
- **问题产生的原因：** 同一个展示型 `PageHeader` 被所有页面无差别复用，缺少按页面角色区分的信息层级。
- **推荐改进方式：** 保留统一字体和相对节奏，但分两级：Overview 用 36–44px 并保持紧凑；Projects／Tasks／Activity／GitHub 等操作页用 28–32px 紧凑标题、最多一行目的描述，主要操作与标题同一行。把长规则移到帮助／说明，不改变共享控件体系。
- **证据：** [ui.css:1-4](../../apps/desktop/src/ui.css)、[ui.css:69-74](../../apps/desktop/src/ui.css)、[Overview](evidence/overview-desktop.png)、[Projects](evidence/projects-desktop.png)、[Tasks](evidence/tasks-desktop.png)、[GitHub](evidence/github-desktop.png)。

### G-03 关键小字的对比度低于 WCAG AA，且常常只有 9–11px

- **优先级：** P1
- **当前表现：** `--ink-tertiary` 是 `#62666d`，对 `--surface-1 #0f1011` 的对比度约 **3.30:1**，对 `--surface-2 #141516` 约 **3.17:1**，低于普通文本 4.5:1；它被用于任务卡字段标签（9px）、列内空态（10px）、排序说明（11px）及大量来源诊断时间（9–10px）。`--ink-subtle #8a8f98` 约为 5.86:1，说明 palette 中已有可用的更亮层级。
- **用户遇到的问题：** 在高 DPI 缩放、较小屏幕或视力受限时，Task 的 Project／优先级／截止日期、列空态、同步时间等真实内容变成“看得到字但很难读”的背景纹理；Windows 缩放越大，小号等宽标签越吃亏。
- **问题产生的原因：** tertiary 原本是装饰性弱标签色，却被逐渐用于功能性信息；用降低对比度来表达次要，而不是用字号、间距、展开层级。
- **推荐改进方式：** 功能性小字改用 `--ink-subtle` 或提亮 tertiary 至 ≥4.5:1；必要元数据最低 11–12px（当前 9–10 的标签优先清理或合并）；非必要技术标签则在渐进披露中处理。将对比度和最小字号纳入可访问性回归。
- **证据：** [styles.css:13-18](../../apps/desktop/src/styles.css)、[styles.css:44](../../apps/desktop/src/styles.css)、[styles.css:530](../../apps/desktop/src/styles.css)、[styles.css:539-552](../../apps/desktop/src/styles.css)、[styles.css:380-404](../../apps/desktop/src/styles.css)、[tasks-narrow.png](evidence/tasks-narrow.png)、[settings-desktop-section-3.png](evidence/settings-desktop-section-3.png)。

### G-04 实际窗口最小宽度是 760px，与文档中“500px 走查通过”不一致

- **优先级：** P2
- **当前表现：** `tauri.conf.json` 设置 `minWidth: 760`、`minHeight: 560`。本次真实拖动 / Resize 请求 520px 被 Windows/Tauri 限制到约 762×933。CSS 却在 560px、500px 写有列数／按钮规则，设计说明也写「500px 走查通过」。实际最小宽度下导航换行和页面重排是可用的，但无法真正达到 500px。
- **用户遇到的问题：** 想在窄一半屏幕上并排 IDE 与 DevDesk 的用户会发现窗口拖不下去；文档或验收声称的 500px 支持不是真实 Windows 窗口能达到的状态。
- **问题产生的原因：** 早期壳的 `minWidth` 未和后来增加的响应式规则一起校准；窄屏验证用的是浏览器 device metrics，而非真实窗口。
- **推荐改进方式：** 先做产品决定：若 760 是最低支持宽度，就在规范、README 和验收里统一写 760，删除 500px 实窗承诺；若要支持更窄，再降低 `minWidth` 且用真实 CUA Resize 在 500px 做截图、无横向滚动和键盘走查。概念图只按当前真实最小的 760px 示意。
- **证据：** [tauri.conf.json:17-20](../../apps/desktop/src-tauri/tauri.conf.json)、[styles.css:166-189](../../apps/desktop/src/styles.css)、[styles.css:573-584](../../apps/desktop/src/styles.css)、[ui-foundation.md:24-28](../design/ui-foundation.md)、本次 CUA Resize 请求 520px 返回 762×933。

---

## 1. Overview — 首页

**审查快照：** 真实页面，数据为 1 个 Project、0 Task、0 Activity、GitHub 已连接但尚无已同步仓库、Agent 未接入。

**证据：** [桌面首屏](evidence/overview-desktop.png) · [最小宽度](evidence/overview-narrow.png) · [源码 OverviewPage.tsx](../../apps/desktop/src/pages/OverviewPage.tsx)

**做得好的：** 所有面板来自真实数据；部分来源读取失败时保留上次成功数据并独立报错；Git 回填／未知时间有明确标记；Task 状态分布来自事实源；Needs Attention 规则与 0013 一致；语义 heading、region、aria-live 基本齐全。

### OV-01 第一屏不能回答四个问题，Overview 仍是平铺的 API 结果面板

- **优先级：** P0
- **当前表现：** 1280×860 第一屏依次看到大号 PageHeader、约占 166px 的 Needs Attention、左侧今日 Task 与右侧最近活动；最近项目只在下沿露出，GitHub 只露出顶部，`Agent 会话` 卡完全在折叠线以下。≤760px 最小宽度时顺序变成标题 → Needs Attention → 今日 Task → 最近项目 → 最近活动 → GitHub → Agent，项目与 AI Coding 更晚。
- **用户遇到的问题：** 用户打开首页是为了在 10 秒内知道“有哪些项目、昨天今天发生什么、AI Coding 做什么、什么要关注”。现在最先读到的是实现说明和一个 0 项规则面板；最重要的问题 1 和 3 必须滚动，问题 2 的时间语义又没有按昨天／今天组织，问题 4 的零项却占了最大面积。
- **问题产生的原因：** 现有布局按数据读取来源构造为两列等权面板（左：Tasks→Projects；右：Activity→GitHub→Agent），再在顶部塞入 Attention；没有按照用户每天的问询顺序、首屏视口或内容是否为空来分配面积。
- **推荐改进方式：** 用 [概念图](concepts/overview-redesign-desktop.png) 的「工作日简报」重排：紧凑页头；零项 Attention 收成细条（有项再展开）；第一行 `我的项目`（左，宽）与 `AI Coding 最近`（右）；第二行 `昨天到今天发生了什么`（左，宽，按日期分组）与 `今天的 Task`（右）；GitHub 连接收到底部细状态带。所有区块继续复用现有只读 API，不改后端。
- **证据：** [OverviewPage.tsx:435-444](../../apps/desktop/src/pages/OverviewPage.tsx)、[OverviewPage.tsx:467-566](../../apps/desktop/src/pages/OverviewPage.tsx)、[OverviewPage.tsx:568-904](../../apps/desktop/src/pages/OverviewPage.tsx)、[styles.css:878-886](../../apps/desktop/src/styles.css)、[overview-desktop.png](evidence/overview-desktop.png)。

### OV-02 Needs Attention 为 0 项时仍是整块大卡片 + 规则说明

- **优先级：** P1
- **当前表现：** `overview-attention` 在 `totalCount===0` 时仍保留 ATTENTION eyebrow、大标题、0 项徽标、两行规则正文「被动规则摘要：仅列出……不是通知，也不执行任何动作」以及「当前没有需要关注的事项」，实际高度约 166px，是首屏最大单块；只有最底部一句是真正答案。
- **用户遇到的问题：** 大多数正常时刻用户只想知道“现在有没有要处理的事”；现在需要读完规则才能知道没有事项，且空状态把最重要的首屏空间吃掉。用户会误以为面板中的红/黄警示或复杂规则是必须关注的系统问题。
- **问题产生的原因：** 把规则文档与安全声明作为常驻正文，把 0 项和有条目都套用同一个容器；缺少按结果数量变化的密度。
- **推荐改进方式：** 当 `totalCount===0` 且来源/Task 读取完整时，换成一条 40–52px 高的中性细条：「目前没有需要关注的事项」+「已检查已启用来源与已登记的 Task」+「查看依据」。>0 时仍保持最前优先并使用紧凑逐项行（类型、原因、涉及对象、时间、跳转）。规则进可展开说明或文档，不能用“一切正常”替代“规则未命中”。使用 `sources/tasks` 的完整状态避免把部分失败误显示为 0 项（现有 `attentionComplete` 逻辑保留）。
- **证据：** [OverviewPage.tsx:467-531](../../apps/desktop/src/pages/OverviewPage.tsx)、[styles.css:882-885](../../apps/desktop/src/styles.css)、[overview-desktop.png](evidence/overview-desktop.png)。

### OV-03 「最近活动」不按昨天／今天组织，历史回填与今日变化在同一列表竞争

- **优先级：** P1
- **当前表现：** `buildRecentActivity` 对所有可见事件按已知/未知时间取最多 5+3 条，不区分今天与昨天；UI 叫「最近活动」，只有一行总数与 badge。即使唯一记录是数月前回填的 commit，它也会出现为最近活动（虽有回填徽标）；而昨天发生但排在前 5 之后的事可能被隐藏。
- **用户遇到的问题：** 用户问的是「昨天和今天我的工作发生了什么」，必须先自己检查每条卡片的时间、徽标并判断年份/日期；无法快速知道今天有几条、昨天有几条，也不能确信看到的“最近”就是昨天的。到 Activity 后再默认只看今天，路径又不连贯。
- **问题产生的原因：** Overview 在 0012 复用了全局 active list 的前 N 条逻辑，没有按 Dashboard 的“today / yesterday”日常语境分组；与 Activity 的本地日期分桶各自实现。
- **推荐改进方式：** 复用 0009 的本地日期键与未知时间区分，明确输出「今天」和「昨天」两组及各自真实计数；每组最多 3–4 条，更多通过完整 Activity 查看。没有今天/昨天记录时合并为一个简明空态；未改变日期语义的历史回填仅在它真实 committer 日期落入范围时出现，并保留 `历史回填` 徽标；`occurred_at` 未知仍只在独立「仅检测到」区，不能算进今天/昨天。无新后端。
- **证据：** [overviewModel.ts:38-44](../../apps/desktop/src/pages/overviewModel.ts)、[overviewModel.ts:347-395](../../apps/desktop/src/pages/overviewModel.ts)、[OverviewPage.tsx:745-756](../../apps/desktop/src/pages/OverviewPage.tsx)、[ActivityPage.tsx:27-30](../../apps/desktop/src/pages/ActivityPage.tsx)、[activity-populated-reference-0016.png](evidence/activity-populated-reference-0016.png)。

### OV-04 今日 Task 在有数据时变成“半个 Tasks 页面”，无今日事项时又叠空态 + 六状态统计

- **优先级：** P1
- **当前表现：** `TODAY_TASK_LIMIT=6` 列出今日 Task，下面总显示六格状态分布；当有 live Task 但今天没有到期/创建的 Task 时，先渲染一个内部带图标、标题、描述、按钮的 `StatePanel`「今天没有到期或新建的 Task」，随后仍渲染六状态统计；无 live Task 时最外层大空态已占满，状态分布反而不显示。真实 1280×860 截图显示右栏「最近活动」与左栏「今日 Task」都是外层面板 + 内层空态边框 + 图标框的嵌套。
- **用户遇到的问题：** 用户要在首页快速看今天要做什么；现在需要读 6 条任务与六个分布格，今天没任务时却看到“今天没有”的空态和下方一堆非零统计共存，容易误读为有今天事项。大边框套小边框使空状态比实际内容更抢眼。
- **问题产生的原因：** 首页把“完整六状态分布”这一事实源指标照搬到摘要栏；空、无今日事项、有今日事项三种情况共用同一渲染结构。
- **推荐改进方式：** 今日 Task 主位只列到期今天或今天创建的最多 3–5 个真实事项（标题、Project、优先级、状态、到期提示）；把六状态分布压成一行小计或非零计数条，明确标注是全部 live Task，不抢占列表；无 live Task 时用一条普通空态行 + 「新建 Task」链接，不画三层嵌套边框；无今日事项但有 live Task 时只显示「今天没有…」一行 + 紧凑全量分布或链接到看板。保留现有 `TODAY_TASK_LIMIT` 上限与软删除排除规则。
- **证据：** [OverviewPage.tsx:580-659](../../apps/desktop/src/pages/OverviewPage.tsx)、[overviewModel.ts:40-44](../../apps/desktop/src/pages/overviewModel.ts)、[overview-desktop.png](evidence/overview-desktop.png)。

### OV-05 每个面板都常驻一段实现规范，正文被“验收说明”占满

- **优先级：** P1
- **当前表现：** 页面描述「从真实的 Project、Task 与 Activity 事实源汇总…不显示虚构的 Session、PR 或指标」；Needs Attention 的规则摘要；今日 Task 的定义公式；最近项目的过滤与排序规则；最近活动的时间解释；GitHub「只显示真实连接状态…不虚构 PR / Issue 数量」；Agent「接入真实来源后会复用这里，而不会创建假会话」——全部是常驻正文、11–15px 的低对比说明，贯穿每个面板。
- **用户遇到的问题：** 页面读起来像需求评审稿，用户要在 7 段元说明之间找实际项目名和任务。日常用户第二次打开已知道这些规则，仍需重复阅读；对于新用户，重要规则又和普通说明混在一起，无法分清哪些是操作提示、哪些是安全约束。
- **问题产生的原因：** 为保证“诚实”把实现层的验收语言直接保留在 UI；缺少 `<details>`／帮助浮层／文档分层，且空态也重复规则。
- **推荐改进方式：** 每个面板最多保留一句面向用户价值的副标题并把实现术语换成结果语言（如「今天到期或今天创建的 Task」）；复杂定义与过滤规则放到可键盘访问的「说明」或帮助链接（可复用 `<details>`／现有 Button+tooltip），不要再复制三遍；必须紧邻数据的诚实标记（历史回填、仅检测到、尚未接入、可能不完整）保留。保留所有错误／降级说明，但在出现时按需显示。
- **证据：** [OverviewPage.tsx:438](../../apps/desktop/src/pages/OverviewPage.tsx)、[OverviewPage.tsx:481-484](../../apps/desktop/src/pages/OverviewPage.tsx)、[OverviewPage.tsx:580-582](../../apps/desktop/src/pages/OverviewPage.tsx)、[OverviewPage.tsx:676-678](../../apps/desktop/src/pages/OverviewPage.tsx)、[OverviewPage.tsx:755-757](../../apps/desktop/src/pages/OverviewPage.tsx)、[OverviewPage.tsx:881-900](../../apps/desktop/src/pages/OverviewPage.tsx)、[overview-desktop.png](evidence/overview-desktop.png)。

### OV-06 GitHub／Agent 卡只是上游可用性面板，真正的工作摘要被压在底部

- **优先级：** P2
- **当前表现：** Overview 右栏底部依次是 GitHub（UPSTREAM · GITHUB、连接 badge、headline、说明、链接、脚注）和 Agent 会话（同样外框 + StatePanel unavailable）。Agent 卡只在折叠线下；GitHub 已连接也没有任何 PR／Issue 摘要，只有“GitHub 已连接／可在 GitHub 页面查看…”。一个卡片内标题 GitHub + 状态标题 GitHub 已连接 + 底部再次说明，信息重复。
- **用户遇到的问题：** 用户第三问「AI Coding 最近在做什么」在首页几乎看不到，且页面最终只能给 unavailable，无法形成日常入口；GitHub 是已连接却没给出下一步（选仓库／同步）。上游状态被当成和项目、任务同等的内容模块，而不是工作摘要的轻状态。
- **问题产生的原因：** 0012 时 GitHub 只有连接状态、Agent 未实现，卡片按来源健康摘要设计；0030 已产生 GitHub 活动，但首页卡片未提升为工作视角。
- **推荐改进方式：** 把 `AI Coding 最近` 提到第一行与项目并列，当前以诚实 unavailable 展示计划验证顺序，0017+ 接入后原位复用；将 GitHub 连接／同步简化为底部状态带或可展开 disclosure，只展示真实已存在的数据。PR／Issue 变化通过「昨天→今天」时间线呈现；不新增假计数或假会话。
- **证据：** [OverviewPage.tsx:842-902](../../apps/desktop/src/pages/OverviewPage.tsx)、[overview-desktop.png](evidence/overview-desktop.png)、[github-desktop.png](evidence/github-desktop.png)。

---

## 2. Projects — 项目列表

**证据：** [桌面](evidence/projects-desktop.png) · [最小宽度](evidence/projects-narrow.png) · [ProjectsPage.tsx](../../apps/desktop/src/pages/ProjectsPage.tsx)

**做得好的：** 自动发现候选与已确认项目分区清晰；候选不会自动变成 Project；已确认卡显示路径、可访问性、分支／脏净状态；扫描只读与不修改仓库说明明确；目录选择与手动输入并列，兼容键盘。

### PR-01 扫描表单常驻并占据首屏，已有项目时主任务（看项目）被压下

- **优先级：** P1
- **当前表现：** `/projects` 顶部的 `project-scan-panel` 永远展开，包含标题、说明、路径输入框、选择目录按钮、扫描按钮和另一段 hint。1280×860 时已确认项目区从约 y=532 才开始，第一张卡只露出一部分；最小宽度下表单、提示和筛选占据更多滚动距离。
- **用户遇到的问题：** 已有 Project 的日常用户来此是查看“我有哪些项目”，不是每次添加仓库；每天先看到一整个扫描操作台，已确认列表在滚动线下方。新用户的扫描表单也缺少步骤引导，实际并没有把两个任务区分开。
- **问题产生的原因：** 0003 以发现／确认纵向切片为中心，初始页面没有区分“无项目时的 onboarding”和“日常浏览模式”。
- **推荐改进方式：** 有已确认项目时，把扫描表单折叠为项目列表标题右侧的 `＋ 添加项目` 按钮／抽屉（复用原表单、校验与扫描结果）；仅无已确认项目时默认展开，并写成三步引导「选择目录 → 扫描候选 → 确认 Project」。保持候选、扫描结果和确认对话框的现有语义与数据。
- **证据：** [ProjectsPage.tsx:343-393](../../apps/desktop/src/pages/ProjectsPage.tsx)、[ProjectsPage.tsx:477-519](../../apps/desktop/src/pages/ProjectsPage.tsx)、[projects-desktop.png](evidence/projects-desktop.png)、[projects-narrow.png](evidence/projects-narrow.png)。

### PR-02 项目卡以路径和标签为主，分支／未提交／最近变化不够突出

- **优先级：** P1
- **当前表现：** 已确认卡主体是全宽等宽代码框里的长绝对路径；下方才是「Git 工作树／可访问」等 badge 与 branch · dirty 文案，再下一行才是最近扫描、确认时间。`CONFIRMED PROJECT` eyebrow、h3 名称、右上「已确认」与页面的「CONFIRMED／已确认项目」重复同一含义；最近提交 title 不在 Project 列表里，用户需点详情。
- **用户遇到的问题：** 想 5 秒扫一遍“我有哪些项目、哪个有未提交变动／最近在做什麼”时，视线先被长路径占据，真正的项目状态被压缩成一排小标签；任务越少，越像文件管理页而不是 dev workflow。
- **问题产生的原因：** 卡片从 ProjectPath 的证据字段出发组织，没有按项目日常状态摘要组织；路径是稳定身份但不需要成为列表的视觉主体。
- **推荐改进方式：** 列表行优先项目名称、分支 pill、脏净状态、最近提交/活动（已有 snapshot/events 数据），路径弱化为 hover／次级 mono 或复制按钮；只在异常时显示可访问性警告；去掉重复英文 eyebrow。保留 archived/unavailable 状态的真实标签与入口。
- **证据：** [ProjectsPage.tsx:125-190](../../apps/desktop/src/pages/ProjectsPage.tsx)、[projects-desktop.png](evidence/projects-desktop.png)、[overview-desktop.png](evidence/overview-desktop.png)（概念中以项目摘要行为对照）。

### PR-03 无已确认项目时只有一张表单，缺少把新用户带向首个结果的 onboarding

- **优先级：** P2
- **当前表现：** 无确认项目时页面直接呈现「扫描本地工作副本」表单：输入框 placeholder 示例路径、quiet「选择目录」和 primary「扫描工作副本」，下方还有 2 段说明；没有告诉用户完成需要“选择目录 → 扫描候选 → 明确确认”，也没有说明扫描结果会留在候选区而非直接成为 Project（只写在段落）。
- **用户遇到的问题：** 第一次使用面对空白输入框与两个按钮，不确定应先点什么、点击后发生什么、多久完成。当前功能可靠，但首次价值需要自己推理。
- **问题产生的原因：** 后续切片把扫描表单做得完整，但没有补首用引导；说明偏实现口径。
- **推荐改进方式：** 无项目时把扫描表单作为欢迎区，展示简短 3 步、明确首选「选择目录」作为主按钮，扫描中给出进度/取消状态；扫描完的候选卡成为下一主任务。已有项目时该区折叠（见 PR-01），不改发现、确认或归档逻辑。
- **证据：** [ProjectsPage.tsx:343-393](../../apps/desktop/src/pages/ProjectsPage.tsx)、[projects-desktop.png](evidence/projects-desktop.png)、[projects-narrow.png](evidence/projects-narrow.png)。

---

## 3. Project Detail — 项目详情

**证据：** [桌面](evidence/project-detail-desktop.png) · [最小宽度](evidence/project-detail-narrow.png) · [ProjectDetailPage.tsx](../../apps/desktop/src/pages/ProjectDetailPage.tsx)

**做得好的：** 当前分支、分区标题、工作区计数、最近提交、观察时间、remotes、可访问性均有真实来源；不可用时不伪造当前值；路径移除、归档、合并、拆分有确认／预览；历史按别名树保留且不改写原始归因。

### PD-01 管理路径先于项目进展，页面缺少一眼可读的项目摘要

- **优先级：** P1
- **当前表现：** `/projects/:id` 在 PageHeader/meta 后立刻渲染整个「管理路径」面板（包含添加路径、共享路径两个按钮）和大段解释，然后是 ProjectPath 详情，最后才是 ProjectRepo 与活动历史。1280×860 首屏只看到管理区与路径卡上半；最小宽度下更要多屏才能到近期活动。
- **用户遇到的问题：** 用户点进某项目想知道“它现在怎么样、最近有什么变化、是否失联／有无待办”，最先看到的却是很少用的路径管理和长说明；真正状态／历史需要滚动。重要信息被当成次要证据。
- **问题产生的原因：** 0015 等按回溯添加的能力依次向下堆叠在同一个长页面里，没有在后续迭代中重排为“状态优先、管理次级”。
- **推荐改进方式：** 顶部先放现有字段组织的项目摘要（状态 badge、可访问路径数、当前分支、脏净、最近提交、最近观察／最近活动）；下方用页内 tabs 或锚点分「概览／路径与仓库／历史」。把「管理路径」和合并／拆分／归档集中到「管理」区或抽屉，默认折叠。不删任何现有路径／仓库／历史内容。
- **证据：** [ProjectDetailPage.tsx:421-468](../../apps/desktop/src/pages/ProjectDetailPage.tsx)、[ProjectDetailPage.tsx:492-535](../../apps/desktop/src/pages/ProjectDetailPage.tsx)、[project-detail-desktop.png](evidence/project-detail-desktop.png)、[project-detail-narrow.png](evidence/project-detail-narrow.png)。

### PD-02 页头同级展示刷新、合并、拆分、归档；只有一个 Project 时合并／拆分仍是可用外观

- **优先级：** P1
- **当前表现：** PageHeader actions 内并排摆放 `刷新观察`、`合并 Project…`、`拆分…`、`归档 Project`；前三者多为 quiet 链接外观，归档是 ghost 按钮。`isActiveRoot` 即渲染合并／拆分，不检查是否有其他活跃候选；点击合并后才在弹窗里看到“没有其他可选的活跃非别名 Project，无法合并”。当前本机只有一个 Project，这两个操作仍显示且可点。
- **用户遇到的问题：** 日常高频的刷新与低频的破坏性重构同处一条文字链，用户要么担心误点，要么需要知道哪些操作现在不可用；只有一个项目时点“合并”进入死路，浪费一步且让人怀疑数据不正确。
- **问题产生的原因：** 操作按实现所属模块全部露出，没有 `管理` 收拢、前置条件或禁用原因；PageHeader 同时承担所有动作。
- **推荐改进方式：** 刷新作为普通按钮保留；把合并／拆分／归档收进「管理」菜单或详情管理页，低视觉权重但保留足够命中面积；在没有至少两个可合并 ACTIVE Project 时禁用合并并直接显示原因，拆分无可选项同理。确认对话框和原业务规则不变。
- **证据：** [ProjectDetailPage.tsx:421-458](../../apps/desktop/src/pages/ProjectDetailPage.tsx)、[ProjectGroupingModals.tsx:218](../../apps/desktop/src/pages/ProjectGroupingModals.tsx)、[ProjectGroupingModals.tsx:539](../../apps/desktop/src/pages/ProjectGroupingModals.tsx)、[project-detail-desktop.png](evidence/project-detail-desktop.png)。

### PD-03 领域术语与长免责声明直接进入日常界面

- **优先级：** P2
- **当前表现：** 页面正文大量出现 `ProjectPath`、`ProjectRepo`、规范化 URL、remote 候选、`别名树`、`不会…` 等实现概念；「管理路径」「ProjectRepo 关联」「活动历史」各自有 2–4 段解释，重复「不会修改磁盘」「不会自动创建关联」「不会访问网络」。技术用户能理解，但阅读负担高。
- **用户遇到的问题：** 用户只是要看项目是什么状态，却需要阅读类似后端模型规格的段落；重要例外（失联不会自动删除、归档可恢复）淹没在重复声明里。
- **问题产生的原因：** 把验收条款直接作为页面 copy，缺少面向任务的文案层与高级说明。
- **推荐改进方式：** 用动宾短句替代模型名（如「本地工作副本」「已确认的关联」），每区最多一句提示；保留必要安全说明（如移除不删磁盘/不删历史）并放在确认弹窗里；细节可展开「字段说明」。不改逻辑或数据归属。
- **证据：** [ProjectDetailPage.tsx:424](../../apps/desktop/src/pages/ProjectDetailPage.tsx)、[ProjectDetailPage.tsx:492-535](../../apps/desktop/src/pages/ProjectDetailPage.tsx)、[ProjectRepoSection.tsx](../../apps/desktop/src/pages/ProjectRepoSection.tsx)、[project-detail-desktop.png](evidence/project-detail-desktop.png)。

---

## 4. Agents — AI Coding 工具

**证据：** [桌面](evidence/agents-desktop.png) · [最小宽度](evidence/agents-narrow.png) · [ModulePlaceholder.tsx](../../apps/desktop/src/pages/ModulePlaceholder.tsx)

### AG-01 当前不能回答「AI Coding 最近做了什么」：来源尚未接入（产品范围缺口）

- **优先级：** P1（体验缺口；不是靠改首页即可完成）
- **当前表现：** Agents 只渲染 unavailable 占位，不调用任何 Agent API；没有 Session、Provider 状态、最近活动或下一步时间表。Overview 底部同样只显示「尚未接入 Agent 数据」。PRD 中 Codex→OpenCode→Claude Code 的 Adapter 分别是尚未完成的 0017–0022。
- **用户遇到的问题：** 产品定位承诺回答“AI Coding 工具最近在处理什么”，用户点 Agents 后只有“尚未接入”；对用户四问中的第 3 问，现有产品实际没有答案。若首页仍只展示巨大 unavailable 卡，用户会认为入口坏了，而非产品尚在逐 Provider 建设。
- **问题产生的原因：** 不是 UX 缺陷而是纵向切片的实际范围限制；现有产品正确选择不造假，但 Overview 没有把这一现实位置与说明组织好。
- **推荐改进方式：** **保留诚实 unavailable，绝不制造假 Session。** 在 Overview 把「AI Coding 最近」放在用户预期位置，用简短说明与计划验证顺序传达尚未接入，并链接到更完整的 Agents 说明页；不要以「查看本地诊断」当作主要下一步，因为本地诊断不能给出会话。实际能力按既有 0017+ 任务交付后再填充；本次 UX 交付只做占位收敛。
- **证据：** [ModulePlaceholder.tsx:10-25](../../apps/desktop/src/pages/ModulePlaceholder.tsx)、[OverviewPage.tsx:887-902](../../apps/desktop/src/pages/OverviewPage.tsx)、[PRD.md:42-68](../../DevDesk_Documentation/product/PRD.md)、[agents-desktop.png](evidence/agents-desktop.png)。

### AG-02 占位页用 64px 巨标题重复三遍“尚未接入”，CTA 与用户问题不相关

- **优先级：** P2
- **当前表现：** 页面 h1 是「Agents 尚未接入」，下方 StatePanel 再写「尚未接入真实数据」，脚注第三遍写「该区域将在对应的纵向切片中接入」，并给出唯一动作「查看本地诊断」。最小宽度下同样三层重复占满上部，剩大片空白。
- **用户遇到的问题：** 没有会话的诚实空态是对的，但巨大否定式标题像报错／坏掉；点「查看本地诊断」只会到 Settings 的数据库诊断，看不到任何 AI Coding 接入进度或 Provider 状态，不能帮助下一步。
- **问题产生的原因：** 通用 `ModulePlaceholder` 为所有未接入模块共用，内容只有“没有数据”而没有“这为什么空、会怎样、我能做什么”；在 0037 时合理，在多个来源已接入后的今天不合适。
- **推荐改进方式：** 页面标题保留 `Agents`，紧凑 unavailable 面板一次说清：尚未接入任何 Agent 来源、已验证顺序 Codex → OpenCode → Claude Code、当前不会显示占位统计；提供「查看计划/说明」到合适文档或只读状态区，否则不给无意义 CTA。若最近任务已进入实现后再展示真实 Provider 状态；本次不改功能范围。
- **证据：** [ModulePlaceholder.tsx:10-25](../../apps/desktop/src/pages/ModulePlaceholder.tsx)、[navigation.ts:53-59](../../apps/desktop/src/navigation.ts)、[agents-desktop.png](evidence/agents-desktop.png)、[agents-narrow.png](evidence/agents-narrow.png)。

---

## 5. Tasks — 任务看板

**证据：** [空板桌面](evidence/tasks-desktop.png) · [空板最小宽度](evidence/tasks-narrow.png) · [有数据密度参考：0007 验收截图](evidence/tasks-populated-reference-0007.png)（历史版本，无删除按钮；当前仍为同一卡片结构与更多操作） · [TasksPage.tsx](../../apps/desktop/src/pages/TasksPage.tsx)

**做得好的：** 六列顺序、计数、真实空/错误状态；状态选择是带 Task 名称的原生控件，支持键盘和任意流转；优先级、due date 按本机日历、DONE/CANCELLED 文案、可恢复逻辑删除、确认弹窗和焦点管理都很完整；窄宽度列数重排清楚。

### TA-01 空看板同时渲染一条大 onboarding 和六条“暂无 Task”

- **优先级：** P1
- **当前表现：** `tasks.length===0` 时先渲染带图标、标题、说明和 primary 按钮的 `StatePanel`「还没有 Task」，随后仍渲染整个六列看板，每列一条虚线框「暂无 Task」。页面同时有 header「新建 Task」与空态「创建第一个 Task」两个 primary。
- **用户遇到的问题：** 第一眼在同一屏读到七次“暂无 Task”，面积为真正创建动作的数倍；看起来像点坏了加载失败，而不是一个简洁的开始。两个紫色主按钮竞争，首个应做动作不唯一。
- **问题产生的原因：** 空态是后来加在已有列渲染之前的，没有按零数据情况切换布局；列表渲染与 onboarding 没有互斥。
- **推荐改进方式：** `tasks.length===0` 时只保留一个主 onboarding 面板（标题「创建第一个 Task」、一个 primary 按钮、说明可不关联 Project）；不渲染空列（或极轻量展示六状态流程示意，但不可重复六次“暂无”）。首要 CTA 只留一个；有至少一条 Task 后再显示六列和计数。保持空态下打开新建表单和键盘焦点。
- **证据：** [TasksPage.tsx:510-531](../../apps/desktop/src/pages/TasksPage.tsx)、[TasksPage.tsx:566-608](../../apps/desktop/src/pages/TasksPage.tsx)、[tasks-desktop.png](evidence/tasks-desktop.png)、[tasks-narrow.png](evidence/tasks-narrow.png)。

### TA-02 有数据时每张 Task 卡把列、状态徽标、全宽状态下拉和未设置字段全部重复显示

- **优先级：** P1
- **当前表现：** Task 卡在固定列内仍有 `IN_PROGRESS · 进行中` 的 StatusBadge；随后无条件显示 Project（即使「未关联」）、优先级（即使「未设置」）、截止日期（即使「未设置」）三行小字；再显示全宽 `移动 Task「标题」` 六选一原生下拉；底部「编辑」「删除」两按钮均占满卡片宽度。在 1280px 六列中单列约 145px 内容宽，Project、优先级、截止日期标签使用 9–10px 的弱色；0007 历史参考图中两列已堆到屏底，当时还没有现在的删除按钮。
- **用户遇到的问题：** 用户扫板需要快速读标题和紧急事项，但卡片充满重复状态与未设置项，标题在视觉上被徽标、全宽表单和按钮挤小；每张卡约占两倍高度，屏幕上可比较的任务数量少。长 Task 标题换多行；执行状态移动需先辨认与列/徽标重复的下拉，心智上是同一状态说三遍。
- **问题产生的原因：** TaskCard 把所有字段以 CRUD 表单视角全部展示，后加字段（优先级、日期、删除）逐项堆积；没有“信息密度按是否为空/是否在列内已表达”的条件优先级。
- **推荐改进方式：** 卡片首要 `h3` 标题→小号 Project／due date／priority 只在非空时以紧凑 chip 展示→次要操作。删除列内重复的 StatusBadge（列头已表达状态），保留 `移动 Task` 原生 select 的键盘可访问性但可收为更紧凑的 footer 操作（如标签隐藏、aria-label 保留，或「移动」菜单）；编辑／删除收为轻量图标按钮或 hover/focus 显示，保留 aria-label、回车可用。DONE 的完成时间保留，但只在需要时显示。全六列、排序与文案业务规则不变。
- **证据：** [TasksPage.tsx:121-230](../../apps/desktop/src/pages/TasksPage.tsx)（状态 badge 156-158、三条无条件元数据 161-181、下拉 193-204、全宽按钮 210-227）、[TasksPage.tsx:574-608](../../apps/desktop/src/pages/TasksPage.tsx)、[tasks-populated-reference-0007.png](evidence/tasks-populated-reference-0007.png)。

### TA-03 排序公式与状态机规则重复出现在页头、工具栏

- **优先级：** P2
- **当前表现：** 页头描述写了六状态、自由流转、DONE/CANCELLED；工具栏旁又用 11px 弱色文字写优先级完整顺序、日期、创建时间、ID 排序及“不依赖拖拽”；空态还解释可以未关联 Project。三者都是常驻正文。
- **用户遇到的问题：** 任务一多，这些规则占据有限工具栏并产生视觉噪声；用户更想知道有几个待办，而不是再看排序算法。规则本身对透明性有价值，可放到帮助。
- **问题产生的原因：** 验收描述和交互说明复制到多个位置，无帮助容器。
- **推荐改进方式：** 页头只留一句「你自己的任务看板」；排序／自由流转规则进 `?` 可展开帮助。列头与 native select 已表达关键状态，无需重复讲解；保留 DONE/CANCELLED 的本地可见差异（完成时间、取消不带完成）。
- **证据：** [TasksPage.tsx:510-518](../../apps/desktop/src/pages/TasksPage.tsx)、[TasksPage.tsx:574-582](../../apps/desktop/src/pages/TasksPage.tsx)、[tasks-desktop.png](evidence/tasks-desktop.png)。

---

## 6. GitHub — 仓库、PR、Issue

**证据：** [GitHub 桌面](evidence/github-desktop.png) · [最小宽度](evidence/github-narrow.png) · [GitHubPage.tsx](../../apps/desktop/src/pages/GitHubPage.tsx) · [GitHub 连接截图](evidence/settings-desktop-section-1.png) · [同步范围截图](evidence/settings-desktop-section-2.png)

**做得好的：** 只读与安全边界明确；连接和 token 不暴露；selected repositories 与授权可访问范围分开；仓库／PR／Issue 有各自真实空态、错误、覆盖／鲜度；没有任何 GitHub 写按钮；状态数据来自真实来源，不把 UNVERIFIED 伪装成成功确认。

### GH-01 GitHub 页面找不到登录入口，空态只把人带到 Settings 顶部

- **优先级：** P0
- **当前表现：** 本机实际已连接 GitHub 且 Settings 中已选 1 个同步仓库，但 `/github` 页面首屏只有「GitHub 来源状态」与「还没有同步的 GitHub 仓库」，没有连接状态摘要、连接／重新授权／断开入口；空态 CTA 是 `前往 Settings 选择同步仓库范围`，点击只到 `/settings` 顶部。真实 Settings 中登录／连接位于数据库 hero、Migration ledger、持久化探针之后，需滚约三屏才到 `GITHUB CONNECTION`。用户实际报告“没有 github 登录功能”。
- **用户遇到的问题：** 用户按左边的 GitHub 入口来到页面，找不到任何「登录」；从空态跳到 Settings 顶部，看到的仍是最初的数据库页，极难发现下方 GITHUB CONNECTION 和「连接 GitHub」／已连接状态。已连接的用户也看不到已选仓库的摘要，只见“还没有同步”，容易以为授权遗漏或应用没登录功能。
- **问题产生的原因：** GitHub OAuth／连接 UI 挂在 Settings 的 Diagnostics 页尾部，GitHub 页面只做已同步仓库展示；链接没有 section anchor／tab 直达；Settings 又没有信息架构。功能存在但入口路径按开发者模块边界而不是用户预期组织。
- **推荐改进方式：** 在 GitHub 页面头提供一行账户／连接状态与唯一入口（`已连接 · 同步范围 1 个仓库` + `连接设置`）；未连接时主 CTA 直接「连接 GitHub」；已连接但待同步时显示「已选 1 个仓库，尚未同步」。从该入口跳到 Settings 新分组的「账号与连接」锚点/tab（见 ST-01），不要只送 `/settings` 顶部。不要放 token；保留 device flow、刷新、断开确认与 OS 凭据管理。不得假装已连接或未连接。
- **证据：** [GitHubPage.tsx:339-356](../../apps/desktop/src/pages/GitHubPage.tsx)、[GitHubPage.tsx:386-405](../../apps/desktop/src/pages/GitHubPage.tsx)、[GitHubConnectionPanel.tsx:211-274](../../apps/desktop/src/pages/GitHubConnectionPanel.tsx)、[DiagnosticsPage.tsx:112-241](../../apps/desktop/src/pages/DiagnosticsPage.tsx)、[github-desktop.png](evidence/github-desktop.png)、[settings-desktop-section-1.png](evidence/settings-desktop-section-1.png)。

### GH-02 GitHub 页首屏先给同步诊断，仓库／PR／Issue 内容被推后

- **优先级：** P1
- **当前表现：** `GitHubPage` 的 header 后立刻 `GitHubSourceSummary`：GITHUB SOURCE DIAGNOSTICS 标题、长篇原则、三张大字指标 HEALTH/FRESHNESS/SYNC RESULT、未覆盖范围说明框、同步历史折叠、覆盖多层。无仓库时几乎整屏都是诊断，空态只在底部；有仓库时列表也在其后。PR 与 Issue 列表页同样把各自 Diagnostics 组件放在空态／列表前（`GitHubPullRequestsPage.tsx:401-410` 等）。
- **用户遇到的问题：** 用户点击 GitHub 是为了“有哪些 PR 和 Issue？需不需要处理？”；看到的却像运维监控面板，必须滚过健康／同步术语才到内容。无数据时最显眼的是“AVAILABLE / SUCCEEDED / UNVERIFIED”三种可能让用户误以为已同步成功，“还没有同步仓库”在底部。
- **问题产生的原因：** 0026 的实现把“同步诊断完整可见”作为页面首屏验收重点，随后 0028/0029 同模式复制；健康三轴确实是重要系统状态，但应是 secondary／on-demand。
- **推荐改进方式：** 内容优先：头部下方先显示已选范围／仓库列表／PR Issue；把来源诊断收进可展开「同步诊断」或独立侧栏／页面，顶部仅保留一行简明状态（如「GitHub 可用 · 仓库 2 · 最近同步 10:05」或「同步失败／部分完成」）。失败或 STALE 时在顶部显示可操作告警并自动展开详情；正常不必铺三大卡片。PR/Issue 页同样移除 header 与内容之间的整套 Diagnostics，只在异常时前置告警。
- **证据：** [GitHubPage.tsx:47-215](../../apps/desktop/src/pages/GitHubPage.tsx)、[GitHubPage.tsx:386-424](../../apps/desktop/src/pages/GitHubPage.tsx)、[GitHubPullRequestsPage.tsx:401-425](../../apps/desktop/src/pages/GitHubPullRequestsPage.tsx)、[GitHubIssuesPage.tsx:401-425](../../apps/desktop/src/pages/GitHubIssuesPage.tsx)、[github-desktop.png](evidence/github-desktop.png)。

### GH-03 「同步所选仓库」实际只同步仓库信息，却看起来像一键同步所有 GitHub 数据

- **优先级：** P1
- **当前表现：** GitHub landing 右上紫色主按钮「同步所选仓库」调用 `useGithubRepos.sync` → `api.syncGithubRepos()`。PR、Issue 同步分别是 `/github/pull-requests` 上的 `同步 Pull Requests`、`/github/issues` 上的 `同步 Issues`／控制；`api.ts` 明确是三个不同命令。主页面文案未说明当前按钮只刷新仓库快照，不会填 PR／Issue 列表。当前已选 1 个仓库但未同步，点击主按钮后仍只得到仓库元数据，PR/Issue 页仍是空。
- **用户遇到的问题：** 用户点击最显眼的“同步所选仓库”期待所有同步完成，回来却看到 PR／Issue 页面仍空，会判断同步失败或数据丢失；必须自行发现还有两个页面、两个按钮分别负责。
- **问题产生的原因：** 三个纵向切片各自实现 sync，前端按模块拆 action，没有提供统一用户任务词或进度反馈；文案“所选仓库”与数据同步范围不等价。
- **推荐改进方式：** 最直接：把 landing 按钮改称「同步仓库信息」（或「刷新仓库列表」），并在按钮／工具提示旁用短行说明「PR 与 Issue 在各自页面单独同步」；各列表页写清只刷新该类数据。更佳但仅组合现有命令：提供一个「同步 GitHub」入口按仓库→PR→Issue 顺序调用已有只读同步并反馈三阶段进度；不要假装一个成功按钮完成未做的事，也不新增 API 业务范围。
- **证据：** [GitHubPage.tsx:343-354](../../apps/desktop/src/pages/GitHubPage.tsx)、[useGithubRepos.ts:74-85](../../apps/desktop/src/pages/useGithubRepos.ts)、[api.ts:898-908](../../apps/desktop/src/api.ts)、[GitHubPullRequestsPage.tsx:362-371](../../apps/desktop/src/pages/GitHubPullRequestsPage.tsx)、[GitHubIssuesPage.tsx](../../apps/desktop/src/pages/GitHubIssuesPage.tsx)。

### GH-04 已连接且已选仓库时，空态仍说“请先连接 GitHub 并选择仓库”

- **优先级：** P1
- **当前表现：** 本机实际 Settings 显示 GitHub 已连接，已选同步范围 1 个仓库（等待首次同步），但 GitHub landing 的 empty state 固定文案是「请先连接 GitHub 并选择仓库，然后回到这里点击同步所选仓库」。它不区分未连接／未选仓库／已选但未同步。PR、Issue 页同样有固定“请先连接并选择”。
- **用户遇到的问题：** 已完成设置的用户被要求再做已经做完的事，会怀疑登录没生效、仓库选择没保存，或者找不到自己刚选的仓库。正确的下一步应是“点同步”而非“去设置”。
- **问题产生的原因：** empty state 文案在 0026 初版根据“没有已同步仓库”就一概用连接引导；前端未读取已有连接与 selected repository 数量来分支文案。
- **推荐改进方式：** 使用现有 `getGitHubConnection`、已选仓库列表等只读数据对空态分支：未连接 → 去连接；已连接、没有选中仓库 → 去选范围；已连接、已选 N 个、从未同步 → 「已选择 N 个仓库，尚未同步」+聚焦的同步按钮；同步过但结果空/失败 → 显示真实同步结果。链接可直达 Settings 连接分组。
- **证据：** [GitHubPage.tsx:396-407](../../apps/desktop/src/pages/GitHubPage.tsx)、[GitHubPullRequestsPage.tsx:412-423](../../apps/desktop/src/pages/GitHubPullRequestsPage.tsx)、[github-desktop.png](evidence/github-desktop.png)、[settings-desktop-section-1.png](evidence/settings-desktop-section-1.png)。

---

## 7. Activity — 活动时间线

**证据：** [空态桌面](evidence/activity-desktop.png) · [最小宽度](evidence/activity-narrow.png) · [有数据参考（0016 验收）](evidence/activity-populated-reference-0016.png) · [ActivityPage.tsx](../../apps/desktop/src/pages/ActivityPage.tsx)

**做得好的：** 本地时区与日期范围明确；已确认发生按 occurredAt 分桶，未知发生时间永远不混入日期分桶；历史回填显示徽标与说明；`发生时间` 与 `DevDesk 确认时间` 语义诚信；只读无事件操作按钮；范围与错误用共享控件；空态解释“这不代表没有发生”。这些是本产品最有辨识度的好设计。

### AC-01 默认只选「今天」，最近昨天／本周有记录时也先显示空

- **优先级：** P1
- **当前表现：** `rangeKey` 初始值为 `today`；事实页的页面标题是「Activity」、PageHeader 解释按日期浏览记录；进入即显示今天已确认发生 0 条和一个较大的空态，即使昨天或本周有数据。只有 Today／Yesterday／This Week／Custom，没有“全部/最近”直达；用户必须自己猜点「昨天」或「本周」。
- **用户遇到的问题：** 页面命名是“活动”，用户从 Overview 或侧栏进来通常想看最近发生什么；早上刚开工 Today 为空很正常，会被误读成没有活动／数据没采集；要跨日查又每次多点一步。
- **问题产生的原因：** 0009 为了强调本地日期证据默认 Today，语义正确；但没有把“默认今天”与总入口“最近发生了什么”区分，Overview 的最近活动也没有和它对齐（见 OV-03）。
- **推荐改进方式：** 默认范围改为既有的 **`本周`**（不新增范围类型、不改后端），让侧栏「Activity」作为最近总览打开；Today／Yesterday／Custom 全部保留。若本周为空，空态只给一行真实上下文与切换建议（例如「昨天有 N 条」），不推测未采集的事。复用既有 `resolveActivityRange` 的分组与本地日期边界；默认范围变化写回 UI 文档。
- **证据：** [ActivityPage.tsx:27-30](../../apps/desktop/src/pages/ActivityPage.tsx)、[ActivityPage.tsx:239-241](../../apps/desktop/src/pages/ActivityPage.tsx)、[ActivityPage.tsx:288-381](../../apps/desktop/src/pages/ActivityPage.tsx)、[activity-desktop.png](evidence/activity-desktop.png)、[activity-narrow.png](evidence/activity-narrow.png)。

### AC-02 每条事件卡同时铺开全部字段，技术证据抢过“发生了什么”

- **优先级：** P1
- **当前表现：** 有数据时每卡显示标题、`历史回填`/`发生时间未知·仅检测到` badge、可能说明段、`来源 Git GIT`、`PROJECT`、`事件类型 GIT_COMMIT_CREATED`、`发生时间`、`DEVDESK 确认时间`、`时间来源 git_committer`、`来源对象` 40/64 位全 OID；一屏只能容纳约 3–4 条。0016 对比截图中即使是很干净的两条变更 + 一条 commit，也占去整个下半屏；Task 事件还会显示备份来源和类型。
- **用户遇到的问题：** 用户想快速读最近变化，但每行要穿过 8–10 个技术字段；多条事件难以比较，Project 和标题的声音被 raw enum、长 OID 和确认时间等高亮/重复字段拉平。长 ID 虽可追溯，但无需每张卡常驻全宽显示。
- **问题产生的原因：** 0009 为证据可追溯把所有字段做成主层；0010/0030/0016 继续往同一通用卡堆 badge 和 detail，没有渐进披露。
- **推荐改进方式：** 卡片默认层：标题／摘要（如 `提交「…」`、动作结果）→ 来源徽标 + Project + 发生时间或「仅检测到」→ 必要时一行短哈希。`事件类型`、完整 `source_id`、时间来源枚举、`collectedAt` 在“详情/技术证据”可展开（或通过 `details`／行内展开），但保留可键盘访问、可复制和正确 ARIA 标签；紧急或历史语义 badge 仍留主层。Task/GitHub 等 JSON 摘要只显示受控文字，不回显 raw。保留读排序与日期分组。
- **证据：** [ActivityPage.tsx:80-140](../../apps/desktop/src/pages/ActivityPage.tsx)、[ActivityPage.tsx:185-220](../../apps/desktop/src/pages/ActivityPage.tsx)、[activity-populated-reference-0016.png](evidence/activity-populated-reference-0016.png)。

### AC-03 范围信息被标题、范围卡、当前范围行、计数行、空态重复

- **优先级：** P2
- **当前表现：** PageHeader 两行说明 → `LOCAL CALENDAR / 时间范围` 卡内四个按钮 + `当前范围：今天…（本地日历日，00:00 至次日 00:00）` + 本地时区与 occurredAt 分桶说明 → 卡片外「所选范围已确认发生 0 条」→ 空态再次完整重复「在『今天…』内没有…」。同一信息出现三到四遍，且标题大占空间。
- **用户遇到的问题：** 页面最重的是日期控制而不是活动；空态时各种“今天 0 条”重复让人更觉空。高级时区细节对每日常用没必要。
- **问题产生的原因：** 0009 为日期边界正确性把语义解释全部直接可见；没有主信息与帮助层级。
- **推荐改进方式：** 日期范围缩成一行 segmented control + 当前日期区间短标签；时区与分桶规则放小字或可展开说明；结果计数一次即可；空态只说一次并给下一步（切换范围／刷新／如何采集），别重复日期长句。保留清晰范围与键盘操作。
- **证据：** [ActivityPage.tsx:288-381](../../apps/desktop/src/pages/ActivityPage.tsx)、[activity-desktop.png](evidence/activity-desktop.png)、[activity-narrow.png](evidence/activity-narrow.png)。

---

## 8. Settings — 设置、连接与诊断

**证据：** [首屏](evidence/settings-desktop.png) · [GitHub 连接区](evidence/settings-desktop-section-1.png) · [同步范围](evidence/settings-desktop-section-2.png) · [来源状态](evidence/settings-desktop-section-3.png) · [最小宽度首屏](evidence/settings-narrow-top.png)

**做得好的：** 数据库／Migration／WAL 真实状态、失败恢复入口、脱敏日志；GitHub device flow、刷新／断开、OS 凭据边界文字清楚；同步仓库范围是显式选择；Source Health／Sync Result／Freshness 独立呈现实事求是；manual refresh 与启用开关齐全；所有表单与状态使用共享控件且窄屏会重排。

### ST-01 单页混合账号连接、同步范围、来源诊断与数据库探针，没有页内导航

- **优先级：** P0
- **当前表现：** `DiagnosticsPage` 一个页面从上到下依次为：58px 级（最大）「本地优先」hero + 数据库 5 个 metrics；14 项 Migration ledger；持久化探针 + 输入框；`GitHubConnectionPanel`（连接状态、token 到期、刷新、断开、同步仓库范围、选仓库）；`SourcesPanel`（Project Scanner、Git、GitHub 三张大卡，各有健康／鲜度／同步结果／覆盖／历史／手动刷新）。1280×860 首屏只有 hero+metrics+Migration 的开头；真实滚动三次才看到 GitHub 连接，再多次才到来源诊断。没有标签页、侧栏或跳到该区域的导航。
- **用户遇到的问题：** 用户要从 GitHub 页面去登录／选择仓库，被丢到 Settings 顶部，必须滚过数据库健康和 Migration 才能找到。功能名是设置，但体验像一条很长的开发诊断日志；用户实际报告“没有 github 登录功能”。
- **问题产生的原因：** Settings 从 0001 的数据库基础页不断追加 0024 GitHub、0025 选仓库、0011 Sources，未重新组织为独立任务域；GitHub 页只链接 `/settings` 普通路径，没有分区直达。
- **推荐改进方式：** 将同一页内容分为可发现的顶层组（页内 tab 或左二级导航，保留 `/settings` 路由与键盘状态）：①「账号与连接」：GitHub 连接、刷新、清除凭据、同步仓库范围；②「数据来源」：Project Scanner／Git／GitHub 的启用与手动刷新及同步摘要；③「数据与诊断」：DB 健康、WAL、Migration ledger、持久化探针、日志入口。默认打开时显示轻量总览（数据库 ready 一行 + 连接状态 + 来源异常），具体深页直达。无需新功能，只重排现有组件。
- **证据：** [DiagnosticsPage.tsx:112-241](../../apps/desktop/src/pages/DiagnosticsPage.tsx)、[GitHubConnectionPanel.tsx:211-312](../../apps/desktop/src/pages/GitHubConnectionPanel.tsx)、[SourcesPanel.tsx:361-407](../../apps/desktop/src/pages/SourcesPanel.tsx)、[settings-desktop.png](evidence/settings-desktop.png)、[settings-desktop-section-1.png](evidence/settings-desktop-section-1.png)、[settings-desktop-section-3.png](evidence/settings-desktop-section-3.png)。

### ST-02 页面标题还是「本地优先，从可信的底层开始」并自称最小桌面壳，已过时

- **优先级：** P1
- **当前表现：** Settings 的实际 h1 不是 Settings，而是两行超大宣言「本地优先，从可信的底层开始。」；lede 写「这是 DevDesk 的最小桌面壳。下面每个数字都来自当前机器的 SQLite，没有示例数据，也没有隐藏的业务仪表盘。」页面导航高亮 Settings，但内容介绍的是 0001 的 foundation demo。顶部最大 58px 的标题 + 说明比任何设置内容都大。
- **用户遇到的问题：** 用户来 Settings 找连接／来源设置，看到的是旧产品阶段（最小桌面壳）的自述，怀疑走错页或安装版还是原型；实际的 GitHub 连接、同步设置、启用开关埋在下面，层级 underrepresented。
- **问题产生的原因：** 0001 健康页的 hero copy 在后续 Settings 扩展中未替换；新内容只是 append，旧介绍继续当主标题。
- **推荐改进方式：** 将 h1 改为 `Settings`（或「设置」），副标题一句说明「管理连接、数据来源与本地诊断」。把「基础链路就绪」压缩为顶部一条可展开的 health chip/短卡，不再占据英雄区。旧「最小桌面壳」文字删除/更新为现产品；数据库细节进「数据与诊断」。
- **证据：** [DiagnosticsPage.tsx:112-136](../../apps/desktop/src/pages/DiagnosticsPage.tsx)、[settings-desktop.png](evidence/settings-desktop.png)、[settings-narrow-top.png](evidence/settings-narrow-top.png)。

### ST-03 数据库首屏把 Migration ledger 与持久化探针当主内容，GitHub 连接在第三屏

- **优先级：** P1
- **当前表现：** hero 下方五个 metrics 卡片中直接显示完整数据库绝对路径、SQLite 版本、WAL、外键、schema 版本；Migration ledger 逐条列 14 行 `v1 initial ... v14 git change baselines`；持久化探针包含输入框、保存按钮、2 条探针记录；三块占去页面顶部大部分高度。GitHub 连接、同步范围、来源诊断、启用/手动刷新都在后面。
- **用户遇到的问题：** Settings 最前与最显眼的是普通用户不需要的底层实现细节和开发探针；需要操作的连接/刷新设置要到下方找。新用户可能把「写入本地数据库」误以为要填的重要设置。
- **问题产生的原因：** 0001 的验证界面成为 Settings 默认首屏，后续功能向下追加；缺少按使用频率分级。
- **推荐改进方式：** 顶层仅保留「本地数据库可用 · schema v14」摘要与异常时的详细错误；数据库路径/TTL/迁移明细/探针归入「数据与诊断」并默认折叠（可保留原功能）。把账号与连接放 Settings 默认页首位，或在总览里直接给入口。避免在常态显示整条绝对路径（可复制）。
- **证据：** [DiagnosticsPage.tsx:138-191](../../apps/desktop/src/pages/DiagnosticsPage.tsx)、[settings-desktop.png](evidence/settings-desktop.png)、[settings-desktop-section-1.png](evidence/settings-desktop-section-1.png)。

### ST-04 来源状态卡把三轴指标挤进三列小格，正常状态也堆满技术细节

- **优先级：** P1
- **当前表现：** 每个 Source 卡大约半宽，再内嵌 `grid-template-columns: repeat(3,1fr)` 三格：HEALTH、FRESHNESS、SYNC RESULT；每格 9–12px 字号、长中文状态值折多行、日期和时间折断，例如 `内部 TTL：15 分钟（只读）` 分成多行；下方还有 coverage row、同步历史、手动刷新。页面底部来源状态为两列 Source 卡，1280×860 两张并排，各三小栏。再下一排 GitHub 卡只占左半，右边空出大块。
- **用户遇到的问题：** 用户真正需要的只是「哪个来源正常／异常，上次什么时候同步，点哪里刷新」。现在需要逐格读小字并拼出结论，正常状态也是大片高密度信息；STALE/UNVERIFIED/HEALTH 三种术语和中文混排增加认知成本。
- **问题产生的原因：** 为满足三轴独立展示把数据结构原样网格化，没有摘要视图；没有先给“正常／需关注”的总体结论。
- **推荐改进方式：** 每个来源一行摘要：名称+启用开关｜健康（中文状态）｜最近同步结果与时间｜鲜度；异常时行内展开或警报。正常的高级三轴详情、逐 scope coverage、历史放在展开「详情」。来源网格改为单列宽行或响应式两列但不再嵌套三格小卡。保持三轴分离和真实状态，不合并语义。
- **证据：** [SourcesPanel.tsx:133-234](../../apps/desktop/src/pages/SourcesPanel.tsx)、[styles.css:361-407](../../apps/desktop/src/styles.css)、[settings-desktop-section-3.png](evidence/settings-desktop-section-3.png)。

---

## 9. 审查后可直接复核的回归点

1. 真实 CUA 启动应直接展示 Overview（`G-01`）；刷新与未知 hash 路径也应回 Overview。
2. 默认本机状态 zero attention、zero Task/Activity、GitHub connected/selected/not-synced、carr_demo dirty：见 [当前状态概念图](concepts/overview-redesign-current-empty.png) 的四个答案都应在首屏可读。
3. 在「空数据」「有今天 Task」「有昨天但今天无事件」「有历史回填」「有仅检测到未知时间」「某来源失败保留旧数据」六种状态下，重排不得撒谎或丢数据。
4. 真实最小窗口宽度 760px 仍可操作全部导航、四问区块和卡片操作，无横向滚动。
5. 从 GitHub 入口一次点击可达 GitHub 连接／同步范围，并且已连接/已选但未同步的消息不再写“请先连接”。这是本次用户反馈的直接回归点。
6. 所有实施改动不新增后端采集、不改 Source Health／Sync／Freshness 与 Activity 发生时间规则、不新增假 Agent／PR／Issue 数据。

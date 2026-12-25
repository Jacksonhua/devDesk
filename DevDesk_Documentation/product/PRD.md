# DevDesk 产品需求文档（PRD）

**版本：** 1.0-draft  
**状态：** V1 基线  
**目标平台：** Windows 优先  
**产品名称：** DevDesk

## 1. 产品概述

DevDesk 是一个 Local-first 的个人开发者信息聚合与工作状态观察工作台。它将开发者分散在本地项目、AI Coding 工具、Git 和 GitHub 中的信息集中展示，并提供个人任务看板。

DevDesk 不替代 IDE、终端、Git 客户端或 AI Coding Agent，也不负责自动完成开发工作。它帮助开发者快速回答：

- 我有哪些项目？它们当前处于什么状态？
- AI Coding 工具最近在处理什么？
- 哪些代码、分支、PR、Issue 发生了变化？
- 我今天、昨天做了什么？
- 有哪些事项需要我关注？
- 我自己安排的任务推进到哪一步？

## 2. 产品定位与原则

### 2.1 定位

**Your Personal Developer Workspace**  
个人开发者的信息聚合、工作状态观察与任务管理工作台。

### 2.2 核心原则

1. **Collect, Don't Control：** 收集信息，不控制外部工具。
2. **Observe, Don't Modify：** 按语义只读观察外部系统，不改变用户可观察的源码、暂存、引用、远端、GitHub 或 Agent 状态；仅允许不改变这些语义的工具自身缓存刷新。
3. **Local First：** 本地优先存储和处理，远程服务只在必要时连接。
4. **Project Centric：** 以项目为中心组织信息。
5. **Human in Control：** 用户保留主动决策权。
6. **Privacy by Default：** V1 对 Agent 严格采集元数据，不复制、不生成摘要、不保存或展示原始对话与工具输出；不上传本地项目内容。
7. **Evidence Before Activity：** 时间线只陈述来源证据能够证明的发生或变化；未知发生时间保持未知，不补造活动。

## 3. 目标用户与核心场景

### 3.1 目标用户

使用多个本地项目、GitHub 仓库和 AI Coding 工具的个人开发者。V1 以单用户、单机使用为主。

### 3.2 核心场景

- 在一个页面查看多个项目的最近活动和状态。
- 查看已验证 Agent 来源（Codex、OpenCode、Claude Code、DeepSeek Harness）的会话元数据。
- 查看本地 Git 工作区、分支和提交变化。
- 查看 GitHub 仓库、PR、Issue 等待处理信息。
- 使用个人看板管理自己的开发任务。
- 查看今天、昨天、本周的统一活动时间线。
- 在 Dashboard 的 Needs Attention 中查看已启用 Source 的异常、TTL 过期和逾期 Task 等可解释事项。

## 4. 产品范围

### 4.1 V1 功能范围与首个可用切片

| 模块 | V1 能力 |
|---|---|
| Dashboard | 今日概览、最近项目、近期 Agent 活动、被动可解释的 Needs Attention、个人任务摘要 |
| Projects | 本地项目发现、项目管理、路径和远程仓库关联、Git 状态 |
| Agents | Agent 来源检测、会话元数据只读采集、会话列表和项目关联 |
| Tasks | 个人任务 CRUD、状态、优先级、项目关联、Kanban |
| GitHub | 授权后只读同步用户明确选择的仓库的 Repo、PR、Issue；Review 与远端 Branch 不进入 V1 验收 |
| Activity | 汇总 Agent、Git、GitHub、Task 事件并形成时间线 |
| Settings / Diagnostics | 数据源配置、扫描目录、同步状态、错误诊断和数据管理 |

上表是 V1 的最终功能范围，不是建议一次交付的顺序。首个可用纵向切片只交付：用户确认的 Project／ProjectPath／ProjectRepo、必要的关联编辑、本地 Git 只读、手动 Task 与 Kanban、基于真实数据的基础 Overview／Activity，以及被动的 Needs Attention。Agent 与 GitHub 在此闭环之后逐个接入；每个后续切片都必须进入同一个 Overview／Activity，不得等到最后才首次出现用户价值。

Notifications 已完全移出当前 V1 范围，不属于上表：V1 只交付 Dashboard 上的被动 Needs Attention，不做通知实体、通知中心、系统推送或规则引擎。

### 4.2 V1 明确不做

- 不启动、控制或编排 AI Coding Agent。
- 不自动修改项目源代码。
- 不自动执行 Git Commit、Push、Merge、Rebase。
- 不自动创建、关闭、评论或合并 GitHub PR / Issue。
- 不做团队协作、多人权限和 DevDesk 云端账号。
- 不做多设备实时同步或云端数据库。
- 不保存或展示 Agent 对话正文与工具输出，不生成对话摘要，不从内容推断标题；V1 仅采集来源明确提供的元数据、显式标题和来源引用。
- 不执行构建、部署或生产环境操作。
- 不实现 SQLite / MySQL / PostgreSQL 数据库切换 UI。
- 不做 Notifications／通知中心／系统推送，不交付后台通知规则引擎；被动 Needs Attention 不属于通知系统。
- V1 不连接 GitHub Enterprise Server；GitHub 只支持 `github.com` 单个已连接账号。
- V1 不做自动保留期清理，不提供 Project／Task／ActivityEvent 的物理删除或清空历史入口；归档、逻辑删除和未验证目标均保留数据。
- V1 不暴露可编辑的自动刷新周期或鲜度 TTL；使用按来源声明的内部固定默认值，仅提供启用／停用和手动刷新。

## 5. 功能需求

### 5.1 Dashboard

展示个人开发工作总览：
- 今日任务及任务状态分布。
- 最近活跃项目。
- 最近 Agent 会话及状态。
- GitHub 待关注 PR / Issue。
- 最近活动时间线摘要。
- 采集异常或数据源不可用的可解释 Needs Attention 项。

Dashboard 是信息入口，不应堆砌无意义统计卡片。信息排序优先级应由“需要用户关注的事项”和“最近活动”驱动。

首个切片的 **Needs Attention** 是被动的、可解释的查询结果，每项必须带来源、原因和时间，不是系统通知或自动动作。来源健康状况、最近同步是否完整、数据是否过期可以同时展示，不能用一个 `STALE` 状态覆盖“来源可用”或“部分同步成功”。

V1 的 Needs Attention 规则集合只允许两类确定事项：① 已启用 Source 出现权限拒绝／不支持／错误／不可用、同步部分完成，或数据超过 TTL；② 未逻辑删除且状态不为 DONE／CANCELLED 的 Task 已超过本机 `due_date`。每项固定显示来源、原因、时间；已停用 Source 不产生条目。不做 AI 推断、PR 优先级评分、积压预测、临近截止提醒或任意逾期通知；它不会发送系统通知。

### 5.2 Projects

- Project 是用户拥有的工作流／分组容器，不等于本地工作副本、Git Clone、Git 仓库或 GitHub 仓库。
- 自动发现只产生 Candidate Project。默认每个发现的本地工作副本或未关联远程仓库各提出一个候选；相同 remote 只能给合并建议，不得静默合并。同一 Repo 可以合法属于多个 Project。
- 支持用户指定目录扫描本地项目。
- 识别 Git 仓库、工作区路径、分支和远程地址。
- ProjectPath 是规范化的工作副本根：Git 取工作树顶层，每个 linked worktree 各自一条路径；非 Git 取用户确认的根；大小写、软链接／junction 按实际文件系统身份归一。同一 Project 不重复登记同一根，一个目录可由用户显式加入多个 Project。
- 一个 Project 可以有多个 ProjectPath。
- 一个 Project 可以关联多个远程仓库。
- 用户可以在 DevDesk 内确认、重命名、合并、拆分、归档 Project 并修正路径或仓库关联；这些是内部元数据编辑，不修改外部 Git 或 GitHub 状态。
- 合并时由用户选择保留的 Project；被合并者成为归档别名，不物理删除。已确认关联及当前 Task／AgentSession 转入保留者，历史 ActivityEvent 保留原归因并可经别名访问。拆分只移动明确选择的关联或条目。
- Project 的 ACTIVE／ARCHIVED 只表达用户意图；路径可访问性是独立观察状态。路径暂时不可访问不触发自动归档或删除，下次成功扫描可以恢复；移除关联不删除 Session、Task 或 Activity。V1 不做 Project 级联硬删除或物理清除。
- 本地 Git remote URL 只是观察证据，ProjectRepo 是用户确认的 Project 与远程仓库关联；关联时以稳定远程身份为准，URL 只用于候选匹配。
- 展示项目最近 Git 活动、Agent 会话和任务。

### 5.3 Agents

首批候选来源与验证顺序：
1. Codex（第一个真实版本与脱敏 fixture 验证）
2. OpenCode（第二）
3. Claude Code（第三）
4. DSH（DeepSeek Harness 0.3.0-rc.4；第四，只读会话元数据）

每个 Provider 均须按实际版本探测；此次本地观察到的内部 Schema 不是永久契约。AgentProvider 注册条目只保存稳定 key、显示名与 Adapter 映射，不拥有启用／健康状态；这些运行状态由对应唯一 Source 实例持有。

采集字段以可可靠获得的元数据为主：
- Provider
- 外部 Session ID
- 标题（如有）
- 项目路径或工作目录（如有）
- 开始和结束时间
- 最近活动时间
- 会话状态（仅在来源数据能够可靠判断时）
- 来源文件或记录引用

不得假定所有 Agent 的状态、标题和项目关联字段语义一致。缺失字段应为空，不得编造。

V1 严格 metadata-only：不生成对话摘要，不保存或展示消息正文、工具输出，不从首条提示或最后回复推断标题。只保存来源明确提供的元数据字段、来源明确给出的标题和来源引用。为定位元数据而必须瞬时解码包含正文的记录时，正文立即丢弃，不得进入日志、数据库或 UI。会话的最近确认状态与其新鲜度分开表达；来源暂时不可达不能把上次可靠观察到的状态改写为未知，也不能反过来说数据是新鲜的。

V1 只标准化来源证据支持的 `ACTIVE`、`COMPLETED`、`FAILED`、`UNKNOWN`：`FAILED` 只在来源明确表达失败时使用，`UNKNOWN` 不表示失败；`COMPLETED` 不是终态，来源之后可靠证明同一 Session 恢复运行时可再次变为 `ACTIVE`，只有证据证明真实状态转换时才生成事件。Provider 状态映射由各自脱敏样本和解析测试固定，不能从静默、时间流逝或文件消失推断。Session 工作目录只有精确命中或唯一归属于已确认 ProjectPath 时才自动关联；多个候选或仅共同 Git 仓库推断时只给建议。

### 5.4 Tasks

- 用户手动创建、编辑、逻辑删除并可恢复任务；逻辑删除后默认看板、待办计数与 Needs Attention 排除该 Task，其 TaskLink 与 Activity 历史保留并随 Task 隐藏。
- Task 是唯一由用户管理的工作项；Project 等内部编排元数据可编辑，不属于 Task 或外部写入。
- 支持标题、描述、状态、优先级、截止日期、项目关联。Task 最多直接归属一个 Project（可为空），跨项目引用用 TaskLink。
- 优先级为可空 `LOW`、`MEDIUM`、`HIGH`、`URGENT`，默认未设置；排序与权重为 URGENT > HIGH > MEDIUM > LOW > 未设置，V1 无自定义优先级。
- 截止日期为可空 `due_date` 本机日历日期，不含具体时刻、不按 UTC 瞬间解释、不做时区换算；V1 无截止时间型提醒。事件／创建／确认时间仍为 UTC Unix 毫秒。
- 支持 Kanban 视图。
- 固定状态：BACKLOG、TODO、IN_PROGRESS、REVIEW、DONE、CANCELLED。箭头只表示建议看板顺序，不是严格状态机，普通 Task 可以移动到任意状态。
- 进入 DONE 写入 `completed_at`，离开 DONE 清空；CANCELLED 不写完成时间。
- TaskLink 在 V1 只关联身份稳定的 AgentSession、GitHubPullRequest、GitHubIssue；Branch 不进入 V1 TaskLink。允许跨 Project 并显示目标所属 Project；目标因授权撤销、同步失败或删除而不可用时，链接保留并显示“不可用／目标缺失”，不静默删除。
- Agent Session 完成不自动代表 Task 完成。
- GitHub PR 合并不自动代表 Task 完成，除非用户未来显式配置规则；V1 不默认联动改状态。

### 5.5 GitHub

- 用户主动授权后，仅同步用户明确选择的仓库；授权可见范围不等于采集范围。
- V1 仅支持 `github.com` 的单个已连接账号；使用 GitHub App + device flow，仅安装到用户明确选择的仓库并只申请所需的最小只读权限。使用短时 user access token 与 refresh token，令牌只存 OS 安全凭据库；不以 OAuth App 宽泛 `repo` scope 或手填 PAT 为默认路径。
- V1 验收范围为所选仓库的 Repo、PR、Issue；Review 状态／请求与远端 Branch 快照不列入 V1 验收，V1 的分支状态仅来自本地 Git。
- GitHubRepo 以 GitHub 外部 Repository ID 为稳定身份；SSH／HTTPS 等 URL 规范化只用于候选匹配，仓库改名或转移沿同一 ID 更新，不生成新关联。V1 不对非 GitHub remote 做远程同步。
- 使用增量同步、分页、ETag / 更新时间游标等机制减少请求。
- 只使用与事件严格对应的语义时间作为 `occurred_at`（如 `created_at`、`merged_at`）；通用 `updated_at` 仅用于刷新／同步参考，不是事件时间。仅由轮询快照推断且没有对应事件时间的变化保持 `occurred_at` 未知，并显示为“检测到”。
- 对 GitHub API 限流和授权失效给出可理解的状态。
- V1 只读，不提供会改变远端数据的操作。

### 5.6 Activity

统一记录：
- Agent 会话开始、更新、完成（需来源可确认）。
- Git Commit、分支变化、工作区状态变化。
- GitHub PR / Issue 状态变化。
- DevDesk 内部 Task 创建、状态变化和完成。

每条事件区分：
- `occurred_at`：事件发生时间。
- `collected_at`：DevDesk 采集到事件的时间。

ActivityEvent 只记录来源证据能证明的已发生事项或变化。首次发现某对象只建立基线快照，不为历史对象补造事件；两次轮询之间只见最终状态时，只记录能够证明的最终变化，不重建未经证明的中间过程。实际发生时间未知时 `occurred_at` 保持未知（可为空），`collected_at` 只显示为“检测到／确认于”。Today／This Week 中已确认发生的事件按 `occurred_at` 分桶，时间未知的观察变化另行表达，不能混入已确认发生的分桶。成功但没有变化的扫描可以推进最后确认时间，不生成 ActivityEvent。

Project 的首次发现、确认以及普通内部编排变更不产生 ActivityEvent，只更新当前状态；需要 Project 审计记录属于未来另行定义的能力，不得以“刚发现项目”出现在时间线。

**有限历史回填的例外：** 首次登记 Git 仓库时，本地 commit log 是来源提供的历史事件记录。V1 在有限最近窗口内导入 `GIT_COMMIT_CREATED` 作为明确标记的 Historical Backfill：`occurred_at` 取 commit 的 committer 时间而非 author 时间，`collected_at` 取首次导入时间；窗口与条数有界，由实测和配置上限确定，不无界导入全部历史，也不把旧提交显示成“刚刚发生”。GitHub 等其他来源只有在自身提供语义明确的事件历史时才可做同类回填，不能把当前快照一律补造成历史事件。

**Git 分支与工作区变化（0015 已确认）：** V1 只从同一 Project 范围内同一 ProjectPath 的两次相邻、完整、成功的本地 Git 观察之间的净状态差异产生两类事件，见 ADR-0022。`GIT_CHECKOUT_CHANGED` 只表示当前检出身份变化：命名分支 A → 命名分支 B、命名分支 ↔ 分离 HEAD；同一分支名内 OID 变化、分离 HEAD 间的 OID 变化不产生该事件，真实新 commit 仍只由 `GIT_COMMIT_CREATED` 记录。`GIT_WORKTREE_CHANGED` 只表示粗粒度工作区类别 `CLEAN`（干净）、`CHANGES`（有未提交变更、无冲突）、`CONFLICTED`（存在冲突）之间的转换；计数抖动、staged／unstaged 分布变化与可疑或不完整快照不产生事件。V1 不生产 `GIT_BRANCH_CREATED`／`GIT_BRANCH_UPDATED`，不记录分支创建、删除、重命名、ref 更新或远端变化，也不读取 reflog、文件 mtime 或 commit 谱系来补造这些活动。两类事件均只有快照差异证据：`occurred_at = NULL`、`time_source = NULL`、`collected_at` 为第二次完整观察确认新状态的时间、`is_backfilled = 0`，只按“仅检测到”展示，不做历史回填，不放入 Today／This Week 日期桶。首次／恢复后的完整观察只建立基线；任何一次观察缺失、失败、不可用、不支持、不完整或禁用后再启用，都作废该路径的可比较基线，恢复后只重建基线，不跨缺口报告净差异或补造中间过程。事件主体是 ProjectPath、归因于观察时的 Project；同一 Project 的不同 linked worktree／共享路径各自独立，根路径被多个 Project 共享时按各 Project 分别归因。每次确认的净转换只记一次，但去重不能永久绑定状态对；事件、基线／转换序号与既有同步批次原子提交，失败回滚、重试不重复。标题不得推断用户动作或原因；不保存文件名、内容、diff 或命令历史，不新增轮询、通知或写 Git 动作。

Task 当前状态表是事实源。Task Service 处理创建、状态变更、完成等写入时，与对应内部 `TASK_*` ActivityEvent 在同一数据库事务中原子提交，禁止由定时扫描 Task 表反推活动。Task 操作的发生时间由 DevDesk 当时直接确认，因此 `occurred_at` 已知，`collected_at` 记录 DevDesk 接收／确认该操作的时间。

### 5.7 Notifications（不属于 V1）

Notifications 完全移出当前 V1 完成定义：V1 只做 Dashboard 上的被动 Needs Attention，每项必须带来源、原因和时间；不做通知实体、通知中心、系统推送或规则引擎，也不做任务截止或长期未更新提醒。它作为独立后续项目，重新定义触发者、阈值、持久化与关闭语义后才进入范围。以后可能探索的想法包括（均不是 V1 承诺）：
- 数据源不可用或采集失败。
- GitHub PR / Issue 有值得关注的变化。
- Agent 会话状态变化。
- 任务临近截止或长期未更新（规则待产品细化）。

提醒不代表自动执行操作。

## 6. 数据与隐私要求

- SQLite 为 V1 默认数据库，数据库文件位于应用数据目录。
- 本地项目源代码不复制到 DevDesk 数据库。
- Agent 采集为 V1 metadata-only：原始对话不复制、不上传；不生成摘要、不保存或展示正文与工具输出、不从内容推断标题。未来任何正文派生内容须另行隐私决策。
- GitHub Token 等凭据使用操作系统安全凭据存储，不明文写入 SQLite 或日志。
- 日志避免输出 Token、完整对话、敏感路径等不必要信息。
- 用户应能查看数据源状态、最后采集时间和错误原因。
- 数据库备份应考虑 SQLite WAL 状态，不能简单只复制主 DB 文件而忽略 WAL。
- V1 不做自动保留期清理，不提供 Project／Task／ActivityEvent 的物理删除或清空历史入口；归档、逻辑删除与未验证目标都保留数据，ActivityEvent 继续追加。未来若要保留期或彻底删除，须单独决策并明确 SQLite WAL、备份、同步记录与关联数据的处理；V1 的存储诊断只报告体积异常。

## 7. 非功能需求

- Windows 优先，安装后无需用户额外安装数据库服务。
- 应用启动时不因单一 Agent 数据源不可用而整体失败。
- 采集器相互隔离，单个来源解析失败不影响其他来源。
- 采集必须支持增量、幂等和失败重试。
- UI 应把来源健康状况、同步运行结果与覆盖范围、数据新鲜度分开表达；过期是叠加标志，不能让 `STALE` 冒充或覆盖 `AVAILABLE`。鲜度取 `UNVERIFIED`、`FRESH`、`STALE`，按距最近成功确认时间与来源声明 TTL 比较；成功未变化扫描重置计时，同步失败单独显示且不会立即把 TTL 内数据标为 STALE，部分同步按实际覆盖范围／对象判断。TTL 初始取内部声明值，不把建议轮询间隔直接当阈值或 SLA。
- V1 的刷新周期与 TTL 是按来源声明的内部固定默认值，Settings 不暴露可编辑项；用户可启用／停用 Source 与手动刷新。自动调度仍可运行；默认值已由 0034 以真实可重复测量校准，周期决定何时允许自动刷新，TTL 独立判定鲜度且不是 SLA。待未来有明确的高级配置规则后再开放编辑。
- 应用关闭期间错过的采集在下次启动后可补扫。
- 对外部数据源的读取应遵循最小权限原则。

## 8. 验收标准

### P0：工程可运行
- Windows 能启动、构建和打包。
- 首次启动自动创建 SQLite 数据库。
- 再次启动后数据仍然存在。
- Migration 可执行并记录版本。
- 单一数据源失败不会导致应用崩溃。

### P1：项目管理
- 能扫描用户指定目录。
- 能识别 Git 仓库和基本状态。
- 支持 Project、ProjectPath、ProjectRepo 的基本管理。
- 能合并、拆分 Project 并保留别名和历史归因；路径失联不自动归档或删除，用户可恢复归档。
- 首次登记 Git 仓库可在有限窗口回填有真实时间的提交，occurred_at 为 committer 时间而非 author 时间；回填显式标记，不伪装成实时发生。

### P2：Agent 采集
- 按 Codex → OpenCode → Claude Code → DSH 的顺序逐个验证并接入；每个 Provider 按实际版本探测，脱敏 fixture 与测试固定映射，不把当前内部 Schema 当永久契约。
- 已确认格式的 Agent 来源可独立检测和采集元数据；Provider 注册信息与 Source 运行状态不重复。
- 重复扫描不产生重复 Session。
- 不生成、保存或展示摘要、正文或工具输出，不从内容推断标题；瞬时解码仅限定位元数据且正文立即丢弃。
- AgentSession 只使用来源证据支持的 `ACTIVE`／`COMPLETED`／`FAILED`／`UNKNOWN`；完成可按证据恢复为 `ACTIVE`，缺失不被推断为完成或失败。
- DSH 仅对已验证的 0.3.0-rc.4 会话格式 v4 声明支持；其他版本不得声称已支持。

### P3：任务与 GitHub
- 个人任务可创建、编辑、逻辑删除／恢复和自由流转六种状态；DONE 的完成时间正确设置／清空；优先级为可空四级、`due_date` 为可空本机日历日期。
- Kanban 可正常展示。
- TaskLink 仅允许稳定目标 AgentSession／GitHubPullRequest／GitHubIssue，目标缺失时保留并显示不可用；不含 Branch 链接。
- GitHub 授权后，仅对用户明确选择的仓库同步 Repo／PR／Issue；不自动采集 Token 可见的全部仓库，Review 状态／请求与远端 Branch 快照不作为 V1 验收项。
- GitHub 授权走 `github.com` 单个账号的 GitHub App + device flow，仅只读最小权限；过期的 user token 可 refresh，撤销／失效有明确状态，凭据只在 OS 安全存储中。
- 远端数据不可用时保留最后一次成功同步的数据；同步失败显示在 Sync Result，只有超过 TTL 才判为 STALE，不立即标记过期。
- 部分分页失败时只刷新成功覆盖范围，未刷新范围保留旧确认时间并标明未覆盖。
- GitHub 通用 updated_at 不被当作事件发生时间；没有语义时间证据的轮询差异，occurred_at 保持未知。

### P4：活动与被动 Needs Attention
- 可聚合多来源事件形成时间线。
- 区分事件发生时间和采集时间。
- 首次导入不补造无证据的历史活动；Git 提交的有限 Historical Backfill 是已确认的回填情形，带正确 committer 时间与回填标记；其他来源只有自身提供语义明确的事件历史时才可同类回填，不能把快照一律补造为历史；未知发生时间不伪装成采集时间或确切发生时间。
- Task 变更与对应 `TASK_*` ActivityEvent 原子提交，不由扫描推导。
- 鲜度按来源声明 TTL 给出 UNVERIFIED／FRESH／STALE；同步失败单独显示，部分同步按实际覆盖判断。
- V1 不包含 Notifications 实体、通知中心、系统推送或规则引擎；Needs Attention 仅是被动查询展示。
- Needs Attention 只覆盖已启用 Source 的异常／部分同步／TTL 过期，以及超过本机 due_date 的未完成未取消 Task；每项可查看来源、原因和时间；停用 Source 不出现，不把被动 Dashboard 项等同于系统通知。
- V1 不自动清理历史，无物理删除／清空历史入口；存储诊断只报告体积异常。

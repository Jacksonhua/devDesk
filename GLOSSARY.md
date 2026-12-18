# DevDesk

DevDesk 是个人开发者使用的本地优先信息聚合、状态观察与任务管理工作台。本表只定义 DevDesk 领域内的术语，不记录实现方式。

## Language

### 工作组织

**Project**:
由用户拥有并确认的工作流容器，用于归组相关的本地工作副本、远程仓库、AgentSession、Task 和活动。
_Avoid_: Repository, repo, workspace, Clone（用来指代 Project）

**Project Alias**:
Project 合并后留下的非活动身份，指向用户选择保留的 Project，并保留被合并项目的历史归因。
_Avoid_: 重复 Project, 被删除的 Project

**Candidate Project**:
由自动发现提出、尚未得到用户确认的 Project 候选。它只是待确认的建议，不是已经成立的项目身份。
_Avoid_: 自动合并的 Project, duplicate Project

**ProjectPath**:
用户确认归属于某个 Project 的规范化本地工作副本根。Git 来源取工作树顶层，每个 linked worktree 各自是一条 ProjectPath；非 Git 来源取用户确认的项目根。
_Avoid_: 任意子目录, 原始路径字符串

**ProjectRepo**:
用户确认的 Project 与某个远程仓库之间的关联。它既不是远程仓库本身，也不是该仓库的同步快照。
_Avoid_: GitHubRepo, Git remote URL

**GitHubRepo**:
DevDesk 同步的 GitHub 仓库对象，以 GitHub 的外部 Repository ID 为稳定身份，不是 Project，也不是 ProjectRepo 关联。
_Avoid_: Project, ProjectRepo, 本地仓库

**Task**:
由用户在 DevDesk 中创建和管理的工作项，最多直接归属一个 Project（可为空）；跨项目引用通过 TaskLink 表达。Task 的完成与任何 AgentSession 或 GitHub PR 的状态相互独立。
_Avoid_: Issue, ticket, session

**Task Priority**:
Task 的可选重要程度，取值为 `LOW`、`MEDIUM`、`HIGH`、`URGENT`；未设置是空值，不是最低等级。
_Avoid_: 自定义优先级, severity

**Due Date**:
Task 可选的本机日历截止日期，不含具体时刻，也不按 UTC 瞬间解释。它是事件时间戳规则的明确例外。
_Avoid_: due_at, 截止时间戳, UTC 截止日

**TaskLink**:
Task 与身份稳定的已同步对象（AgentSession、GitHubPullRequest 或 GitHubIssue）之间的关联。链接跟随目标对象身份，目标不可用不自动等于链接消失。
_Avoid_: Branch link, 完成关系

### Agent 与活动

**AgentSession**:
DevDesk 从某个 Agent 来源观察到的一次会话，最多直接归属一个 Project（可为空），跨项目引用通过 TaskLink 表达；它是活动证据的单位，不是 Task，也不是一份原始对话。
_Avoid_: Conversation, task

**AgentProvider**:
Agent 工具的注册条目，只包含稳定的 provider key、显示名与 Adapter 映射，不拥有运行时的启用、健康或同步状态。这些状态由其关联的 Source 实例持有。
_Avoid_: Source, 运行中 Provider

**Agent Metadata**:
来源明确提供的非正文会话信息，例如标识、显式标题、工作目录、时间，以及能够可靠映射的状态。
_Avoid_: Conversation summary, transcript

**Raw Agent Conversation**:
AgentSession 中交换的消息正文、提示词、助手回复和工具输出。它不属于 Agent Metadata。
_Avoid_: Session, summary

**AgentSession Status**:
由来源证据支持的会话生命周期观察，标准取值为 `ACTIVE`、`COMPLETED`、`FAILED` 或 `UNKNOWN`。完成不是终态，来源之后可靠证明同一会话恢复活动时可以回到 `ACTIVE`；`UNKNOWN` 不表示失败。
_Avoid_: Task 状态, Task 成败

**ActivityEvent**:
DevDesk 能归因到某个来源、有证据支持的已发生事项或变化，可以选择关联到一个 Project。首次观察到某对象或检测到新快照本身不等于已经发生了一项活动。
_Avoid_: Log entry, notification

**Historical Backfill**:
首次接入一个自带真实历史记录的来源时，对其有界近期历史证据的导入。每条回填事件必须明确标记为历史、以来源语义时间作为发生时间，并以导入时间作为采集时间。
_Avoid_: 实时活动, 刚刚发生

**Occurred time** (`occurred_at`):
来源证据证明某项 ActivityEvent 实际发生的时间。没有证据时必须保持未知，不能用采集时间替代。
_Avoid_: Collected time, updated time

**Collected time** (`collected_at`):
DevDesk 观察到一项记录或最近一次成功确认该记录的时间。即使记录内容没有变化，成功确认也可以推进这个时间。
_Avoid_: Occurred time, changed time

### 真实性与新鲜度

**Source Health**:
一个 Source 在可访问性、权限和受支持程度方面被观察到的状态，取值为 `AVAILABLE`、`UNAVAILABLE`、`PERMISSION_DENIED`、`UNSUPPORTED`、`ERROR` 或 `UNKNOWN`。用户启用或停用是独立配置，不是健康取值；健康与数据新鲜度也相互独立。
_Avoid_: Freshness

**Source**:
一个独立采集与调度身份的运行时实例，例如 Project Scanner、Git、某个 Agent Provider 或 GitHub。它拥有启用配置、Source Health、Sync Result、同步历史与 Data Freshness。
_Avoid_: AgentProvider, 静态 Provider 注册条目

**Sync Result**:
一次同步运行的结果，包括其覆盖范围是完整还是部分。它既不是数据新鲜度，也不是来源健康状况。
_Avoid_: Source Health, Data Freshness

**Data Freshness**:
已保存的数据按照该来源明确声明的鲜度策略，被成功确认的程度，取值为 `UNVERIFIED`、`FRESH` 或 `STALE`。它叠加在数据之上，不是来源健康状况的一个取值。
_Avoid_: Availability, status（单独用来表示新鲜度）

### 访问边界与注意力

**Semantic read-only**:
DevDesk 可以检查外部系统，但不得改变用户可观察的外部状态；不改变源码、暂存内容、引用、远端或外部记录的受控工具缓存不属于外部写入。
_Avoid_: 字节级零写入, 只读文件系统

**Needs Attention**:
Dashboard 上一个被动的、可解释的事项，说明某个可能需要用户处理的情况，并总是指出来源、原因和时间。V1 只包含两类：已启用 Source 的健康／同步／鲜度异常，以及超过本机截止日期的未完成且未取消 Task；它不是通知，也不会自动执行动作。
_Avoid_: Notification, alert

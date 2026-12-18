# DevDesk UI / UX 规范

**版本：** 1.0-draft  
**平台：** Windows 优先桌面应用

## 1. 设计目标

视觉方向：**效率工具的清晰 + 社交产品的温度。**

界面需要让用户快速理解项目状态和待关注事项，避免过度装饰、信息堆叠和无意义的数据可视化。

## 2. 信息架构

主导航建议：
1. Overview / Dashboard
2. Projects
3. Agents
4. Tasks
5. GitHub
6. Activity
7. Settings

可将 Diagnostics 放在 Settings 下，或作为数据源状态入口。

## 3. 页面职责

### Dashboard
个人开发工作总览：
- Today：今天的任务和活动。
- Recent Projects：最近活跃项目。
- Agent Activity：最近会话及状态。
- Needs Attention：被动的、可解释的待关注事项，每项显示来源、原因和时间；V1 只显示已启用 Source 的权限拒绝／不支持／错误／不可用、同步部分完成或 TTL 过期，以及超过本机 `due_date` 的未完成、未取消、未删除 Task；停用 Source 不出现。不是系统通知或自动动作。
- GitHub Inbox：待处理 PR / Issue 摘要。

信息优先级：需要关注 > 最近变化 > 个人任务 > 汇总指标。

### Projects
项目列表和详情。详情建议包含 Overview、Agents、Tasks、Git、Activity。
显示本地路径、关联仓库、当前分支、工作区状态、最近活动和采集状态。
Project 是用户确认的工作流容器。用户可在 DevDesk 内确认候选、重命名、合并、拆分、归档项目并修正路径／仓库关联；这些是内部元数据编辑。相同 remote 只显示合并建议，界面不得静默合并或把 Project 称为 Repository／Clone。
合并前让用户选择保留的 Project，并说明被合并者将成为归档别名、哪些当前关联会转入、历史归因仍会保留；拆分只移动用户明确勾选的路径／仓库或条目。Project 的归档状态与路径“可访问／暂不可访问”分开显示：路径失联不自动归档或删除，用户归档可恢复。不同 linked worktree 作为不同 ProjectPath 展示，monorepo 子目录不新增 ProjectPath。

### Agents
按 Provider 分组展示 Session。显示标题、项目、时间、状态、最后活动时间和数据来源。
只展示来源明确提供的元数据、显式标题和来源引用；不展示 AI 生成的会话摘要、消息正文或工具输出，不从内容推测标题或状态。状态不确定时显示“未知”，并用颜色或文案明确区分成功／失败不可判断。来源暂时不可达时保留上次可靠观察状态并单独标记“不可达／数据未确认”，不要把旧数据标成最新，也不要把已确认的状态改写成未知。DSH 在数据契约验证前显示“待验证／不支持”，不能显示为可用。
状态只使用证据支持的 `ACTIVE`、`COMPLETED`、`FAILED`、`UNKNOWN`；`FAILED` 仅在来源明确表达失败时显示，`UNKNOWN` 不等于失败。`COMPLETED` 不是终态，来源之后可靠证明恢复运行时界面应允许回到 `ACTIVE`。不得用“很久没更新”或“文件不见了”暗示完成或失败。

### Tasks
支持列表和 Kanban。状态：
BACKLOG → TODO → IN_PROGRESS → REVIEW → DONE，另有 CANCELLED。
任务卡片显示标题、优先级、项目、截止日期等必要信息。避免卡片塞入过多 Agent/GitHub 元数据。
箭头只表达建议流转顺序，不是严格状态机，普通 Task 可移动到任意状态；DONE 显示完成时间，离开 DONE 清除，CANCELLED 不算完成。删除为可恢复的逻辑删除：默认看板、计数和 Needs Attention 隐藏，恢复后保留原 TaskLink 与历史。TaskLink 只提供稳定目标（AgentSession／GitHub PR／GitHub Issue），不提供 Branch 链接；跨 Project 时显示目标所属 Project，目标不可用时链接保留并标记。
Task 优先级可空，只提供 `LOW`、`MEDIUM`、`HIGH`、`URGENT`，默认显示“未设置”，排序为 URGENT > HIGH > MEDIUM > LOW > 未设置，不支持自定义等级。截止日期只提供本机日历日期选择器，可选且无具体时刻、不做时区换算、不做截止时间提醒；不要把它显示或保存成 UTC 瞬间。

### GitHub
只聚合用户明确选择的仓库的 Repo、PR、Issue，突出状态变化和同步异常。Review 状态／请求和远端 Branch 快照不在 V1 验收范围；分支状态只来自本地 Git。外部页面可通过链接打开，但 V1 不在 DevDesk 内执行写操作。
GitHub PR／Issue 的通用 `updated_at` 不显示为发生时间；只有与事件严格对应的语义时间（如 `created_at`、`merged_at`）才能作为 `occurred_at`。仅由轮询快照推断的变化如无对应事件时间，明确标注为“检测到”。

### Activity
按 Today / Yesterday / This Week / Custom Range 浏览。每条记录应能识别来源、项目、发生时间和采集时间（必要时在详情中展示）。
已由证据确认发生时间的事件按 `occurred_at` 分桶；发生时间未知的观察变化必须标明是 `collected_at` 的“检测到”时间，不能放入“已确认发生于今天”的叙述，也不能把采集时间显示为发生时间。首次导入的旧对象只作为基线，不生成“刚刚发生”的卡片。
首次登记 Git 仓库时，有限最近窗口内的提交可带明确 Historical Backfill 标记导入：按 commit 的 committer 时间归入对应历史日期，采集时间显示为首次导入时间，不能标成“刚刚发生”；author 时间不当作发生时间。其他来源没有明确事件历史时不得照此补造。
Task 操作事件与 Task 写入一起成功或失败，不出现单边更新；合并 Project 后通过别名仍能在保留项目下看到历史，原归因不伪造。

### Settings / Diagnostics
配置扫描目录、各 Source 启用状态、GitHub 授权；提供手动刷新，展示来源检测、最后同步、错误和数据库健康。刷新周期与鲜度 TTL 是内部固定默认值，V1 不显示可编辑的频率／TTL 设置。
V1 不展示通知偏好、通知中心或系统通知开关；只有 Dashboard 的被动 Needs Attention。DSH 仅显示为候选且待验证。每个独立采集身份各有一个 Source 条目；有 Provider 的 Source 与 AgentProvider 注册映射不重复显示第二套启用／健康开关。来源健康、同步结果与覆盖范围、数据新鲜度分别展示。
GitHub 连接只支持 `github.com` 单个账号；device flow 显示一次性配对码与授权状态，只把 App 安装到用户明确选择的仓库，支持刷新与撤销，不显示手填 PAT 或宽泛 scope 的默认入口。
存储诊断只报告 SQLite／WAL／备份体积或异常；V1 不提供自动清理、物理删除或清空历史入口。

## 4. 视觉规范

- 保持清晰的信息层级和稳定的间距系统。
- 以中性色为主，颜色只表达明确状态。
- 状态颜色必须配合文字，不只依赖颜色。
- 卡片和表格应服务于信息比较，不为装饰而增加容器。
- 避免过度使用渐变、阴影和高饱和色。
- 视觉风格兼顾效率工具的秩序感和适度温度。
- 图标使用一致的 Lucide 风格。
- Windows 桌面窗口应支持合理缩放和窄窗口布局。

## 5. 通用状态设计

每个数据模块至少覆盖以下可组合的表现；“过期”是叠加在已有数据上的标记，不是与“来源可用”互斥的枚举值：
- Loading：正在加载。
- Empty：尚无数据，并说明如何添加来源或触发扫描。
- Error：加载失败，说明可执行的恢复动作。
- Offline / Unavailable：来源暂不可用。
- Stale（`STALE`）：距最近成功确认已超过来源声明 TTL，展示上次成功数据并叠加过期标记；来源仍可同时显示为可用。
- Unverified（`UNVERIFIED`）：尚无成功确认或尚无按策略确认的数据；与“本次同步只有部分范围刷新”的 Coverage Incomplete 分开表达，并明确标出未覆盖范围。
- Unsupported：来源存在但版本或格式不支持。
- Permission Denied：权限不足。

Source Health 只显示 `AVAILABLE`、`UNAVAILABLE`、`PERMISSION_DENIED`、`UNSUPPORTED`、`ERROR`、`UNKNOWN`；未安装／暂不可达是 `UNAVAILABLE` 并附原因。用户已停用是独立配置标记，可叠加在任意最后已知健康上，不是健康枚举；`DETECTED` 只是检测中的瞬时反馈。限流或请求失败只显示在 Sync Result，不自动把健康改为不可用。

不得把“没有采集到”直接展示成“没有发生”。

## 6. 数据新鲜度

重要外部数据应显示：
- 最后成功同步时间。
- 当前来源状态。
- 本次同步是否完整、覆盖了哪些范围，以及是否有未完成同步或错误。
- 数据鲜度为 `UNVERIFIED`／`FRESH`／`STALE`：以最近成功确认时间与来源声明 TTL 比较；成功未变化的扫描重置计时，同步失败单独显示且不立即把 TTL 内数据标为过期，部分同步按覆盖范围／对象分别判断。
- TTL 是来源声明的内部固定策略值；轮询建议间隔不是阈值或 SLA，Settings 不提供编辑项。
- 手动刷新入口（如适用）。

## 7. 交互约束

- 外部系统数据按语义只读；工具自身的受控缓存副作用不得改变用户可观察的外部状态。
- 用户可以从 DevDesk 打开对应的本地目录、终端或外部网页，但必须明确这是跳转，不是 DevDesk 代为修改。
- Task 的创建、编辑、状态流转属于 DevDesk 内部操作。
- 归档 Project、移除路径／仓库关联、逻辑删除 Task、撤销授权等高影响操作需要明确确认或可撤销入口；V1 不提供 Project 硬删除或清空历史。
- 不把 Agent Session 完成自动映射成 Task 完成。

## 8. 可访问性与易用性

- 键盘可操作主要导航和任务看板。
- 交互控件有明确焦点状态。
- 文本和状态对比度足够。
- 空状态给出下一步操作。
- 时间展示使用本地时区，数据存储使用 UTC。

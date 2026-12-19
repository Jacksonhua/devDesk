# DevDesk MVP 开发计划

**版本：** 1.4-draft  
**开发策略：** 纵向切片交付、每片可验证、控制首版范围

阶段目标仍是本文件的权威说明；可直接领取的任务、验收条件和阻塞关系见 [本地工单索引](../../issues/README.md)。

## 1. 开发原则

- 先跑通首个可用纵向切片，再逐个扩展数据源；Overview／Activity 从首个切片起就消费真实数据，不再作为最后才出现的模块。
- 每个切片都应有可运行、可验证的交付物，并接入同一个桌面壳与用户流程。
- 先实现一个数据源的完整链路，再抽象共性，不提前过度设计。
- 外部数据源按语义只读；不改变用户可观察的外部状态，工具自身的受控缓存副作用单列并采用最小副作用读取方式（ADR-0010）。
- SQLite 是 V1 唯一数据库。
- Agent 采集严格 metadata-only；不生成摘要，不保存或展示对话正文、工具输出，不从内容推断标题（ADR-0011）。
- DSH 在版本与只读数据契约验证前只保留候选 Adapter 插槽，不进入 V1 验收，不作为阻塞性开发目标。
- 来源健康、同步结果、数据新鲜度分别表达；Activity 只写证据能证明的发生或变化（ADR-0008、ADR-0009）。
- 每个独立采集身份只有一个 Source 实例持有启用配置、健康、同步历史与鲜度；AgentProvider 注册表不重复保存运行状态。Collector／Connector 只检测、获取、标准化并返回，Application Service／同步协调器负责验证、持久化及批次原子提交（ADR-0019）。
- Notifications 完全不在 V1 范围；V1 只做被动 Needs Attention。

## 2. Phase 0：工程初始化与基础设施

### 工作项
- 初始化 Tauri 2 + React + TypeScript 工程。
- 建立基础页面布局和导航。
- 应用导航壳与共用 UI 基座（0037）：用 Awesome Design MD `linear.app` 的 tokens 和控件建立主导航／路由、真实未接入状态及共用 Loading／Empty／Error 状态。
- 配置 Tailwind CSS、shadcn/ui 和图标。
- 建立 Rust 模块结构。
- 引入 SQLx + SQLite。
- 配置连接池、Migration、外键和 WAL。
- 使用 Tauri 应用数据目录定位数据库。
- 建立日志、错误处理和基础诊断；日志不得包含凭据、对话正文或工具输出。
- 建立 Windows 开发、构建和打包流程。
- 建立文档索引、术语表和决策记录。

### 验收
- Windows 能启动和构建。
- 首次启动自动创建数据库。
- Migration 执行成功。
- 重启后数据仍然存在。
- 数据库路径不硬编码。
- 日志不泄露敏感凭据或 Agent 正文。

## 3. Phase 1：首个可用纵向切片

**主题：** 用户确认的 Project／Path／Repo、本地 Git 只读、手动 Task 与 Kanban、基于真实数据的基础 Overview／Activity、被动 Needs Attention。

### 工作项
- 0003 以 Phase 0 的 0037 UI 基座为前置，在同一个导航壳内扩展项目页面。
- Project／ProjectPath／ProjectRepo 基础模型与用户确认、合并、拆分、修正关联所需的最小内部编辑能力；合并保留归档别名与历史归因，拆分只移动明确选择项。
- 指定目录扫描，只产生 Candidate Project；相同 remote 仅给合并建议，不静默合并。
- ProjectPath 取规范化工作副本根：Git 工作树顶层，每个 linked worktree 独立，非 Git 取确认根；同一 Project 内不重复，同一目录可由用户显式加入多个 Project。路径可访问性观察独立于用户归档意图。
- 只读读取当前分支、工作区状态、Remote 和最近提交；采用最小副作用读取方式。
- Task CRUD、固定六状态但可自由流转、可空优先级 `LOW`／`MEDIUM`／`HIGH`／`URGENT`、可空本机日历 `due_date`（无时刻／无时区换算）、单一 Project 关联与 Kanban；DONE 的 `completed_at` 设置／清空，逻辑删除和恢复。
- Task Service 写入与对应 `TASK_*` ActivityEvent 在同一数据库事务原子提交。
- ActivityEvent 证据模型：发生时间与确认时间分离；首次发现建立基线，不补造历史活动；未知发生时间不填充。
- 首次登记 Git 仓库时在有限窗口内回填历史提交为 Historical Backfill：`occurred_at` 取 committer 时间、`collected_at` 取导入时间，窗口／条数有界，显式标记历史。
- 基础 Overview／Activity 页面，只消费真实 Project／Git／Task 数据。
- Dashboard Needs Attention 只做被动、可解释的查询结果，规则仅限：已启用 Source 的权限拒绝／不支持／错误／不可用、同步部分完成或 TTL 过期；以及超过本机 `due_date` 的未删除、未完成、未取消 Task。每项带来源、原因、时间；停用 Source 不出现。
- 来源健康、同步结果与数据鲜度从开始就分开记录；Source Health 取 AVAILABLE／UNAVAILABLE／PERMISSION_DENIED／UNSUPPORTED／ERROR／UNKNOWN，启用／停用独立；鲜度取 `UNVERIFIED`／`FRESH`／`STALE`，按来源声明 TTL 判定，TTL 初始值在实现前以刷新周期与测试校准。
- V1 刷新周期／TTL 使用内部固定默认值，不提供可编辑设置；只提供启用／停用与手动刷新。

### 验收
- 能扫描多个本地项目，候选默认不因 remote 相同被自动合并；用户可确认或修正关联。
- 一个 Project 可记录多条本地路径和多个远程仓库关联；同一 Repo 可合法属于多个 Project。
- 合并、拆分不删除 Task、Session 或历史，旧 Project 身份可解析到保留者；路径失联只标不可访问，不归档或删除 Project。
- 能显示 Git 基础状态，且不改变源码、暂存、引用、分支或远端等用户可观察状态。
- Task 看板可创建、编辑、流转，六状态可自由移动且 DONE 完成时间正确维护；逻辑删除后默认视图隐藏并可恢复，链接和历史保留。
- 优先级只允许空值或 LOW／MEDIUM／HIGH／URGENT 且排序正确；`due_date` 是可空本机日历日期，不按 UTC 瞬间显示。
- Task 写入和对应内部 ActivityEvent 原子提交，不出现单边更新。
- 首次导入不把旧数据伪装成实时活动；成功但未变化的扫描不生成活动；未知发生时间显示为检测到而非发生。
- Git 首次登记的有界历史回填按 committer 时间进入对应历史日期并带历史标记，不显示为刚刚发生。
- Overview／Activity 在没有 Agent 与 GitHub 时也能给出真实、可用的首个闭环。
- Needs Attention 不依赖系统通知或持久化规则引擎。
- Needs Attention 仅输出约定的两类事项，停用 Source 不出现，不做 AI 推断、PR 评分、积压预测、临近截止或任意逾期通知。
- 扫描失败不丢失已有项目数据。

## 4. Phase 2：Agent 元数据纵向切片

### 工作项
- Agent Adapter Core、唯一 Source 实例的启用配置／健康／同步状态；AgentProvider 注册表只保留稳定 key、显示名和 Adapter 映射。
- 按 **Codex → OpenCode → Claude Code** 顺序逐个验证实际版本、数据位置、格式与只读读取方式；一次只把一个已验证来源接到现有 Project／Activity／Overview 链路，当前观测的内部 Schema 不作永久契约。
- AgentSession 持久化、去重和增量更新。
- 会话与 ProjectPath 关联：精确或唯一祖先命中才自动关联，多个 Project／仅共享仓库推断只给建议，无法匹配时保持未关联。
- 按已验证样本建立 `ACTIVE`／`COMPLETED`／`FAILED`／`UNKNOWN` 映射；COMPLETED 非终态，证据支持的恢复可回到 ACTIVE。
- Agents 页面与来源诊断；会话状态与新鲜度叠加分开表达。
- 将已确认的脱敏 fixture 与解析测试纳入版本管理。
- DSH 仅保留候选 Adapter 插槽与“待验证／不支持”表达，数据契约未验证前不开发承诺性采集。

### 验收
- 每个已实现 Adapter 独立检测、解析和失败，重复扫描不产生重复会话。
- 不生成、保存或展示摘要、消息正文、工具输出，不从首条提示或最后回复推断标题。
- 为定位元数据而必须瞬时解码包含正文的记录时，正文立即丢弃，不进入日志、数据库或 UI。
- 未变化扫描只推进最后确认信息，不产生内容更新或活动。
- 状态未知、来源不可达与数据过期分别表达；来源不可达不覆盖上次可靠状态。
- Provider 状态只能映射为来源证据支持的 ACTIVE／COMPLETED／FAILED／UNKNOWN；不从静默、时间或文件消失推断；状态转换只在有证据时生成事件。
- 首个验证的是 Codex；Provider 启用／停用不是 Source Health 值，检测中不固化为 DETECTED；未安装或不可达为 UNAVAILABLE + 原因，限流／请求失败仅改变 Sync Result，健康检查确认不可访问才改变 Source Health。
- DSH 未验证时清晰显示为待验证／不支持，不计入 V1 验收；不能以演示数据勾成可用。

## 5. Phase 3：GitHub 只读纵向切片

### 工作项
- 授权仅支持 `github.com` 单个已连接账号：GitHub App + device flow，只安装到用户明确选择的仓库并申请最小只读权限；使用短时会过期的 user access token 与 refresh token，令牌只存 OS 安全凭据库。
- 用户明确选择要同步的仓库；不自动采集 Token 可见的全部仓库。
- 仅同步所选仓库的 Repo、PR、Issue；Review 状态／请求和远端 Branch 快照不进入 V1。
- 只使用与事件严格对应的语义时间作为 occurred_at；通用 updated_at 不作为事件时间，无对应事件时间的轮询差异保持 occurred_at 未知。
- 以 GitHub 外部 Repository ID 统一仓库身份；SSH／HTTPS 等 URL 规范化只提候选，改名或转移沿同一 ID 更新且不生成重复关联。
- 分页、增量、ETag、限流、部分失败与覆盖范围记录。
- GitHub 页面接入现有 Project、Activity 与 Overview。
- 为部分分页失败、限流、授权失效与重复同步建立测试。

### 验收
- 只同步用户明确选择的仓库；授权可撤销，清除本地凭据。
- GitHub App 仅安装到所选仓库、权限只读；过期 user token 可 refresh，不以 OAuth App 宽泛 `repo` scope 或手填 PAT 为默认路径。
- V1 仅承诺所选仓库的 Repo、PR、Issue；不实现 Review 状态／请求或远端 Branch 快照，不宣称支持。
- 同步数据有最后成功确认时间，来源健康、运行结果与覆盖范围、鲜度分开显示。
- 部分分页失败时，只刷新成功覆盖范围；未覆盖范围保留旧确认时间并标明未刷新。
- 限流或失败不覆盖上次成功数据；历史导入不伪造实时活动；仓库改名／转移后不生成重复 GitHubRepo 或 ProjectRepo 关联。
- 不包含 GitHub 写操作或 mutation 入口。

## 6. Phase 4：V1 加固与未决能力的独立评审

### 工作项
- 跨来源诊断、备份与 WAL 恢复、Migration 升级验证、采集器故障隔离与性能测试。
- 存储诊断只报告 SQLite／WAL／备份体积或异常；V1 不做自动保留期清理，不提供 Project／Task／ActivityEvent 物理删除或清空历史入口。
- 对跨来源时间线排序、重复事件、未知发生时间与部分覆盖的界面进行一致性检查。
- 按已确认范围实施 TaskLink：只链接内部对象身份稳定的 AgentSession／GitHubPullRequest／GitHubIssue，不含 Branch；允许跨 Project，目标不可用时保留链接并标不可用。历史数据在 V1 不做自动清理或物理清除；未来保留策略另行决策。
- Notifications 完全移出当前 V1：不实现通知实体、通知中心、系统推送或规则引擎；未来作为独立项目重新决策触发者、阈值、持久化与关闭语义。
- Review／远端 Branch 若未来重新纳入，必须单独做范围、实体、存储与验收决策；不属于 V1。
- DSH 只有通过真实格式、版本范围和只读采集验证后才可提升为受支持来源；不属于当前 V1 验收前提。

### 验收
- 前三个 Phase 的跨来源能力在同一桌面应用中可运行；关键升级与故障路径有测试。
- 未决能力没有以占位 UI、虚假数据或隐式默认值混入 V1。

## 7. 建议开发顺序

1. Phase 0 先固化工程和数据库基础。
2. Phase 1 打通 Project／Git／Task／Overview／Activity 的首个可用闭环。
3. Phase 2 每次只接一个已验证 Agent 来源，复用已有 Activity／Overview，不另起一套展示。
4. Phase 3 再接所选 GitHub 仓库的 Repo／PR／Issue，复用已有状态与时间线模型。
5. Phase 4 加固已交付链路；不为填满路线图而提前实现未决能力。

## 8. 跨阶段质量门槛

- 单元测试覆盖核心解析、去重、状态映射与证据／时间语义。
- 数据库 Migration 有升级测试。
- Collector 有故障隔离测试。
- 外部数据源只使用脱敏 fixture，不含真实凭据、个人隐私或完整敏感对话。
- UI 覆盖 Empty／Loading／Error／Stale／Unverified 与部分覆盖；状态可以组合而不是互相覆盖。
- 每个外部集成用测试或检查证明遵循语义只读边界及已知副作用。
- 所有外部集成遵循只读边界；Agent 测试证明不采集或泄露正文、摘要与工具输出。
- 每阶段更新 DEVELOPMENT_PLAN；涉及已确认边界时引用或新增 ADR。

## 9. V1 完成定义

V1 至少达到：
- Windows 桌面应用稳定运行。
- 本地项目关联、Project 编排与 Git 状态可查看；Project 身份以用户确认为准。
- 至少 Codex 经真实版本与脱敏 fixture 验证并可只读采集 metadata-only 会话信息；OpenCode、Claude Code 按顺序推进，DSH 不属于默认验收前提。
- AgentSession 状态仅使用证据支持的 ACTIVE／COMPLETED／FAILED／UNKNOWN，Provider 映射有脱敏 fixture 与测试。
- 个人任务看板可用，是唯一由用户管理的工作项；优先级四级可空，due_date 为本机日历日期。
- Task 六状态可自由流转、逻辑删除可恢复且与对应内部 ActivityEvent 原子提交；TaskLink 仅使用稳定目标，目标缺失保留并标不可用。
- 用户明确选择的 GitHub 仓库的 Repo／PR／Issue 可只读同步；GitHub App + device flow 单 github.com 账号、最小只读权限、过期令牌可刷新且只入 OS 凭据库；Review 与远端 Branch 不在 V1 范围。
- 多来源 Activity Timeline 与 Overview 可用，且不伪造发生时间或历史活动。
- Git 首次登记可有限回填 commit 历史：committer 时间为 occurred_at、导入时间为 collected_at、显式历史标记；GitHub updated_at 不被当作事件时间。
- 来源健康、同步结果与覆盖范围、数据新鲜度可分别诊断；鲜度按 TTL 得出 UNVERIFIED／FRESH／STALE，部分失败不会伪装成全部刷新成功，失败也不立即篡改 TTL 内鲜度。
- Needs Attention 可解释；Notifications／通知中心／规则引擎完全不属于 V1，不以占位实现或文档承诺出现。
- Needs Attention 只含已启用 Source 异常／部分同步／TTL 过期和超过本机 due_date 的未完成未取消 Task；无 AI 推断、PR 评分或临近截止提醒。
- V1 无自动历史清理或物理清除入口；刷新周期／TTL 为内部固定默认值，无 Settings 编辑项。

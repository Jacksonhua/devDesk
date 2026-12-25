# DevDesk 系统架构设计

**版本：** 1.0-draft  
**架构风格：** Local-first Desktop Application / Modular Monolith

## 1. 架构目标

- 以本地桌面应用为核心，不依赖常驻云服务。
- 外部系统采用只读 Collector / Connector。
- 统一内部数据模型，屏蔽不同来源的数据差异。
- 采集、业务查询、任务管理和 UI 分层。
- V1 控制复杂度，避免过度抽象和多数据库适配。

## 2. 技术栈

| 层 | 技术建议 |
|---|---|
| Desktop Runtime | Tauri 2 |
| Frontend | React + TypeScript |
| UI | Tailwind CSS + shadcn/ui + Lucide |
| Backend | Rust |
| Database | SQLite |
| Database Access | SQLx |
| Migration | SQLx Migrate |
| Git | Git CLI |
| GitHub | GitHub REST API，必要时 GraphQL |
| Credentials | 操作系统安全凭据存储 |
| Logging | Rust tracing / 结构化日志 |

具体依赖版本在 Phase 0 锁定并记录，不在本文中虚构版本号。

## 3. 总体分层

1. Presentation：React 页面、组件、状态管理。
2. Application：用例服务、查询聚合、任务管理、提醒。
3. Collection：项目扫描、Agent Adapter、Git Collector、GitHub Connector。
4. Domain：Project、AgentSession、Task、ActivityEvent 等领域模型。
5. Infrastructure：SQLite、文件系统、Git CLI、HTTP、凭据存储、日志和调度。

### 3.1 数据流

外部来源 → Collector / Connector（检测、只读获取、标准化并返回）→ Application Service／同步协调器（验证、幂等持久化、记录 SyncRecord／覆盖／游标）→ Application Query / Aggregation → Tauri IPC / Event → React UI。

用户维护的 Task 走 Application Service → Repository → SQLite，不应伪装成外部采集事件。Task Service 的当前状态写入与对应内部 `TASK_*` ActivityEvent 在同一数据库事务原子提交，不由定时扫描推导。

## 4. 模块边界

### 4.1 Project Service
负责项目、路径、远程仓库关联和项目查询。Project 是 DevDesk 内部概念，不等同于 GitHub Repository。ProjectPath 是规范化的工作副本根（Git 工作树顶层、每个 linked worktree 独立、非 Git 根由用户确认），匹配按实际文件系统身份归一；同一 Project 内不重复登记，同一目录可由用户显式加入多个 Project。项目合并、拆分为非破坏性重分组：合并保留别名与历史归因，拆分只移动明确选择项；用户归档意图与路径可访问性观察分开，失联路径不自动归档或删除。本地 remote URL、ProjectRepo 用户确认关联与 GitHubRepo 同步对象的身份分别建模，URL 只用于候选匹配。

### 4.2 Agent Service
负责 Provider 注册、Adapter 生命周期、Session 查询和项目关联。AgentProvider 只保存稳定 key、显示名与 Adapter 映射，不重复保存 enabled／健康；每个 Agent 来源的配置、Source Health、Sync Result 与鲜度由唯一 Source 实例持有。Agent Adapter 只读访问来源数据，V1 只采集来源明确提供的元数据、显式标题和来源引用；不生成摘要，不保存或展示正文、工具输出，不从内容推断标题。首个用真实版本与脱敏 fixture 验证的 Provider 为 Codex，其次 OpenCode，再次 Claude Code；当前观测的内部 Schema 不是永久契约。DSH 只保留候选插槽，数据契约验证前不进入 V1 验收。

AgentSession 的标准状态仅为来源证据支持的 `ACTIVE`、`COMPLETED`、`FAILED`、`UNKNOWN`，其中 FAILED 必须由来源明确表达，UNKNOWN 不是失败，COMPLETED 非终态；Provider 映射由其脱敏样本和测试固定。每个 AgentSession 最多直接归属一个 Project（可为空），跨项目引用走 TaskLink。工作目录精确命中或唯一归属于已确认 ProjectPath 时可自动关联，多个候选或仅靠共同 Git 仓库推断时只给建议，由用户选一个或不关联。

### 4.3 Git Service
通过 Git CLI 读取仓库状态、分支、提交和 Remote。不得执行写入型 Git 命令；优先使用不会刷新可选索引写入的读取方式，任何工具自身缓存副作用都不得改变源码、暂存、引用、分支或远端等用户可观察状态。分支／工作区变化的候选证据仅为同一 ProjectPath 的相邻完整成功快照之间的归一净差异；不读取 reflog、文件 mtime 或 ref 历史来填充发生时间，见 ADR-0022。

### 4.4 GitHub Service
负责授权、只读 API 查询、分页、增量同步和限流处理。V1 仅支持 `github.com` 的单个已连接账号，使用 GitHub App + device flow；App 只安装到用户明确选择的仓库并申请最小只读权限。使用短时 user access token 与 refresh token，Token 只进入操作系统安全凭据库，不进入普通数据库、配置或日志；不以 OAuth App 宽泛 `repo` scope 或手填 PAT 作为默认路径（ADR-0018）。V1 只同步所选仓库的 Repo／PR／Issue；Review 状态／请求与远端 Branch 快照不进入 V1 验收，分支状态来自本地 Git。GitHubRepo 以 GitHub 外部 Repository ID 为稳定身份；SSH／HTTPS 等 URL 规范化只提出候选，仓库改名或转移更新原身份，不生成新对象或关联。

### 4.5 Task Service
负责 DevDesk 自己的任务 CRUD、状态流转和看板查询。Task 是唯一由用户管理的工作项；Project 等内部编排元数据的用户编辑不构成外部写入。这是 V1 唯一主要的用户主动业务管理模块。Task 固定六种状态但可自由流转，DONE 维护 `completed_at`、离开 DONE 清空，CANCELLED 不写完成时间；删除为可恢复的逻辑删除，默认看板、计数与 Needs Attention 隐藏它，TaskLink 与 Activity 保留并随 Task 隐藏。Task 最多直接归属一个 Project；优先级为可空 `LOW`／`MEDIUM`／`HIGH`／`URGENT`，`due_date` 为可选本机日历日期而非 UTC 时间戳（ADR-0020）。Task Service 必须把 Task 写入和对应 `TASK_*` ActivityEvent 原子提交。

### 4.6 Activity Service
负责统一事件写入、查询、排序、时间范围聚合和摘要数据准备。不要把 Activity Event 当成所有实体的替代品。ActivityEvent 只记录来源证据能够证明的发生或变化；首次发现只建立实体快照，不生成历史活动。实际发生时间未知时保持未知，不得用 `collected_at` 填充 `occurred_at`；时间范围聚合与界面必须区分“发生”和“检测到”。
Task 内部事件由 Task Service 产生并在同一数据库事务提交，不由扫描反推；其 `occurred_at` 是 DevDesk 当时直接确认的用户操作时间，`collected_at` 记录 DevDesk 接收／确认时间。Project 合并后历史 ActivityEvent 保留原归因，通过别名从保留者访问。TaskLink V1 只指向身份稳定的 AgentSession／GitHubPullRequest／GitHubIssue 内部对象，不含 Branch；目标不可用时关联保留并标为不可用。
Git 首次登记可在有限最近窗口内回填历史提交为明确标记的 Historical Backfill：`occurred_at` 取 committer 时间，`collected_at` 取导入时间，窗口与条数有界（ADR-0021）。GitHub 等来源只使用与事件严格对应的语义时间（如 `created_at`、`merged_at`）；通用 `updated_at` 不是事件时间，仅由轮询快照推断且无对应事件时间的差异保持发生时间未知。

Git／Activity 协调器将 ProjectPath 的当前检出归一为命名分支名或 `detached`，将工作区归一为 `CLEAN`／`CHANGES`／`CONFLICTED`。仅与紧邻的完整成功观察比较：命名分支互切或分支 ↔ 分离 HEAD 产生 `GIT_CHECKOUT_CHANGED`；工作区粗类别转换产生 `GIT_WORKTREE_CHANGED`。同分支 OID 变化、分离 HEAD 间 OID 变化、工作区计数／staged 分布变化不产生这些事件；不生产 `GIT_BRANCH_CREATED`／`GIT_BRANCH_UPDATED`。两类事件 `occurred_at` 与 `time_source` 为空，`collected_at` 是确认新状态的时间，`is_backfilled=0`，仅按“检测到”展示。首次观察只建立基线；路径不可用、失败、权限／支持不足、不完整、Source 停用后重启或其他观察链中断都使该 ProjectPath 的基线失效，恢复后的首次完整成功观察只重建基线，不跨缺口推断。检测基线／单调转换序号需持久化；事件与新基线／序号及既有同步批次原子提交，去重以“这一次确认的净转换”为实例而非永久状态对，失败回滚且重试不重复（ADR-0022）。这不是新的 Source、调度器、通知或写 Git 功能。

### 4.7 Notifications（不属于 V1）
V1 不实现 Notification Service、通知实体、通知中心、系统推送或规则引擎。Dashboard 只提供被动的 Needs Attention 查询，每项必须带来源、原因和时间。通知作为独立后续项目，重新定义触发者、阈值、持久化与关闭语义后才进入范围。

## 5. 存储架构

### 5.1 V1 数据库决策

- SQLite 是 V1 唯一实际支持的数据库。
- 使用 SQLx 访问，Repository 隔离业务逻辑。
- MySQL / PostgreSQL 仅作为未来扩展方向，不在 V1 实现适配器。
- 不提供数据库切换 UI。
- 不要求用户安装或启动 MySQL / PostgreSQL。

### 5.2 文件位置

使用 Tauri 应用数据目录 API `app.path().app_data_dir()` 获取路径，再追加 `data/devdesk.db`。
Windows 上当前实际解析为 `%APPDATA%/com.devdesk.desktop/data/devdesk.db`；不要硬编码这个绝对位置。

建议同级目录：
- `logs/`
- `cache/`
- `backups/`
- `config/`

不要硬编码绝对路径。卸载、升级和用户数据清理策略需要明确区分。

### 5.3 SQLite 配置建议

- `foreign_keys = ON`
- `journal_mode = WAL`
- 合理设置 `busy_timeout`
- `synchronous = NORMAL` 可作为默认性能/持久性折中，需在发布前验证
- 使用连接池，但控制写事务并发和持续时间
- 备份使用 SQLite Online Backup API 或等价的一致性机制并考虑 WAL。0032 采用 `VACUUM INTO` 创建自包含事务快照；完整写入、`integrity_check` 与 Migration 历史校验通过前不发布为可恢复备份；恢复先校验暂存副本、关闭当前池、停用旧 WAL/SHM、重新初始化并在失败时还原旧文件。仅本地操作，不自动上传或清理旧备份，详见 [数据库备份、校验与恢复](../../docs/design/database-backup-restore-0032.md)。

## 6. Repository 与 Storage 抽象

业务 Service 依赖 Repository trait，不依赖 SQLx 具体查询实现。

V1 只提供 SQLite 实现。抽象应围绕真实业务查询设计，避免为了“支持所有数据库”制造过度通用的接口。

建议接口按聚合根或业务模块划分：
- ProjectRepository
- AgentSessionRepository
- TaskRepository
- GitHubRepository
- ActivityRepository
- SourceRepository
- SyncRecordRepository

Repository 负责持久化和查询，不承担跨模块业务编排。事务边界由 Application Service 或由其负责的同步协调器拥有：Collector 只返回标准化结果，不自行写库；每个明确批次的快照变更、ActivityEvent、覆盖信息与游标通过同一 Unit of Work 原子提交，失败批次回滚且游标不前进，成功批次才计入覆盖范围（ADR-0019）。

## 7. Collector 与调度

- 每个数据源独立运行、独立报告状态。
- 每个独立采集身份（Project Scanner、Git、每个 Agent Provider、GitHub）各有一个唯一 Source 实例，由其持有启用配置、Source Health、Sync Result、同步历史与鲜度。Collector／Connector 仅负责检测、只读获取、标准化并返回结果，不负责持久化，不依赖 UI。
- 支持启动扫描、定时增量扫描和手动刷新。
- 采集过程有超时、取消、错误分类和重试策略。
- 失败不删除最后一次成功数据。
- 应用关闭期间不要求后台服务持续运行；下次启动根据游标补扫。
- 前端通过 Tauri Events 接收采集进度和结果变化。
- V1 刷新周期与 TTL 是按来源声明的内部固定默认值，Settings 不暴露可编辑项；提供启用／停用和手动刷新。0034 已按可重复测量把最终值写入每个 Source 的 `refresh_interval_ms`／`refresh_ttl_ms`；后台自动刷新按各 Source 的周期判断到期，TTL 只独立判定鲜度，不是周期换算或 SLA。2026-12-25 的 0068 起，**页面进入**触发的自动刷新另用 15 分钟复用窗口（当前所有 scope 均不足 15 分钟成功确认且最近同步成功时跳过获取；失败／部分完成、缺失确认或到达 15 分钟仍刷新），不改变周期、TTL 或后台定时／窗口可见性刷新。实测与最终值见 [性能、资源与 TTL／周期校准（0034）](../../docs/design/performance-ttl-calibration-0034.md)；窗口规则见 [页面进入 15 分钟复用窗口（0068）](../../docs/design/page-entry-refresh-reuse-0068.md)。

### 7.1 状态与鲜度

- Git 分支／工作区观察链中断后，该 ProjectPath 的可比较基线失效；恢复后的首次完整成功观察只重建基线，不把恢复本身或跨缺口的差异计为活动（ADR-0022）。
- **Source Health** 只取 `AVAILABLE`、`UNAVAILABLE`、`PERMISSION_DENIED`、`UNSUPPORTED`、`ERROR`、`UNKNOWN`。启用／停用是独立配置叠加层，不是健康值；`DETECTED` 只是瞬时检测结果，未安装或暂不可达为 `UNAVAILABLE` 并附原因。限流或请求失败属于 Sync Result，只有健康检查也确认不可访问时才改变 Source Health。
- **Sync Result** 描述单次运行成功、部分完成或失败及其覆盖范围。
- **Data Freshness** 取 `UNVERIFIED`、`FRESH`、`STALE`，按“当前时间－最近成功确认时间”与来源声明的 TTL 比较；`STALE` 只是叠加标志，不能替代 `AVAILABLE`。
- 成功的未变化扫描推进最后确认时间与覆盖信息，不更改内容变化时间，不产生 ActivityEvent。
- 同步失败单独属于 Sync Result，不会立刻把 TTL 内的数据改为 STALE，到期后才由时间与 TTL 判定。部分分页失败时，只把实际刷新成功的范围或对象标记为新确认；其余保留旧确认信息并标明未覆盖并按自身确认时间判断鲜度。TTL 取 0034 校准后的内部声明值；建议轮询间隔既不是 SLA，也不直接充当 TTL。

## 8. 安全与隐私

- GitHub 凭据保存在 OS Credential Store。
- GitHub V1 使用 GitHub App + device flow、最小只读权限和会过期的 user access token + refresh token；不把 Token 放在配置文件、数据库或日志，也不以 OAuth App 宽泛 `repo` scope 或手填 PAT 为默认路径（ADR-0018）。
- V1 不保存或展示 Agent 对话正文、工具输出或生成摘要，不从内容推断标题；为定位元数据而必须瞬时解码包含正文的记录时，正文立即丢弃，不得进入日志、数据库或 UI。
- 只访问用户授权目录和明确支持的数据源。
- 本地路径和 Agent 元数据属于敏感信息，日志按最小必要原则记录；原始对话正文与工具输出不得进入日志、数据库或 UI。
- 对外部数据内容视为不可信输入，解析时做长度和格式校验。
- 外部只读是语义边界：不得改变用户可观察的外部状态；工具自身不改变该状态的缓存刷新可以发生，但必须说明并优先选择无副作用读取方式（ADR-0010）。
- V1 不做自动保留期清理，不提供 Project／Task／ActivityEvent 物理删除或清空历史入口；存储诊断只报告体积异常。未来保留期或彻底删除须另行决策并覆盖 SQLite WAL、备份、同步记录与关联数据。

## 9. 目录结构建议

```text
devdesk/
├── AGENTS.md
├── docs/
├── apps/
│   └── desktop/
│       ├── src/
│       │   ├── app/
│       │   ├── components/
│       │   ├── layouts/
│       │   ├── pages/
│       │   ├── hooks/
│       │   ├── services/
│       │   ├── stores/
│       │   └── types/
│       └── src-tauri/
│           ├── src/
│           │   ├── commands/
│           │   ├── application/
│           │   ├── domain/
│           │   ├── repositories/
│           │   ├── database/
│           │   ├── collectors/
│           │   ├── adapters/
│           │   ├── scheduler/
│           │   ├── security/
│           │   └── main.rs
│           └── migrations/
└── package.json
```

## 10. 架构约束

- V1 采用模块化单体，不拆微服务。
- 不引入 DevDesk 云端后端。
- 不实现外部工具控制能力。
- Collector 只读外部来源。
- Collector 的时间线与状态遵守 ADR-0008、ADR-0009；Agent 采集遵守 metadata-only ADR-0011；Project 的身份与编辑边界遵守 ADR-0012。
- Project 合并／路径与可用性遵守 ADR-0013、ADR-0014；远程身份关系遵守 ADR-0015；Session 状态遵守 ADR-0016；Task 生命周期与原子事件遵守 ADR-0017。
- GitHub 授权遵守 ADR-0018；运行状态归属与 Collector／同步协调器事务边界遵守 ADR-0019；Task 截止日期遵守 ADR-0020。
- Git 历史回填遵守 ADR-0021；其他来源不得无证据照搬。
- Git 分支／工作区活动遵守 ADR-0022：只来自相邻完整观察的净差异，仅 `GIT_CHECKOUT_CHANGED` 与 `GIT_WORKTREE_CHANGED`，发生时间未知、无历史回填、缺口后重建基线。
- Notifications 不属于 V1；不得以占位服务、通知表或系统推送暗示已支持。
- Task 的写入仅作用于 DevDesk 自己的数据库。
- 不因未来数据库扩展而提前实现多数据库。
- 新增 Agent 来源通过 Adapter 扩展，不在 UI 中写 Provider 特判逻辑。

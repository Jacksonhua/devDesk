# DevDesk 内部文档中心

> 面向 GitHub 访客的产品介绍见 [根 README](../README.md)。
>
> 这里保留 V1 基线、实现记录、设计迭代和开发流程，属于内部资料，部分内容可能滞后于最新实现；实时任务进度以 [issues/README.md](../issues/README.md) 和 main 看板为准。

- **产品名称：** DevDesk
- **产品定位：** Local-first 的个人开发者信息聚合、工作状态观察与任务管理工作台。
- **文档版本：** 1.4-draft
- **整理日期：** 2026-12-18

## 1. 文档导航

| 文档 | 说明 |
|---|---|
| [PRD.md](../DevDesk_Documentation/product/PRD.md) | 产品定位、用户场景、功能范围、行为边界和验收标准 |
| [ARCHITECTURE.md](../DevDesk_Documentation/architecture/ARCHITECTURE.md) | 技术架构、模块边界、数据流和运行机制 |
| [DATA_MODEL.md](../DevDesk_Documentation/architecture/DATA_MODEL.md) | 核心实体、字段约定、关系和数据生命周期 |
| [COLLECTOR_SPEC.md](../DevDesk_Documentation/architecture/COLLECTOR_SPEC.md) | 统一采集器规范、调度、增量、幂等和故障处理 |
| [AGENT_ADAPTER.md](../DevDesk_Documentation/architecture/AGENT_ADAPTER.md) | Codex、Claude Code、OpenCode、DSH 适配规范 |
| [GITHUB_INTEGRATION.md](../DevDesk_Documentation/architecture/GITHUB_INTEGRATION.md) | GitHub 授权、只读同步、限流和同步策略 |
| [docs/integrations/github-app-readonly-0023.md](integrations/github-app-readonly-0023.md) | 0023 GitHub App 非秘密前置配置、最小只读权限依据与撤销／重新授权记录 |
| [UI_UX_SPEC.md](../DevDesk_Documentation/design/UI_UX_SPEC.md) | 页面结构、交互原则、状态展示和视觉方向 |
| [DEVELOPMENT_PLAN.md](../DevDesk_Documentation/development/DEVELOPMENT_PLAN.md) | MVP 阶段、工作项和验收标准 |
| [issues/README.md](../issues/README.md) | 本地工单索引：5 个里程碑、37 个任务（原 V1 35 项＋看板工作流 0036＋ UI 基座 0037）、类型与阻塞关系 |
| [AGENTS.md](../AGENTS.md) | AI Coding 工具的项目级执行约束 |
| [DESIGN.md](../DESIGN.md) | UI 风格路由：Awesome Design MD 的 `linear.app` 与项目约束 |
| [docs/workflows/task-board.md](workflows/task-board.md) | 本地 HTML 看板、工单状态与 Git worktree 开发流程 |
| [docs/workflows/parallel-tasks-and-subagents.md](workflows/parallel-tasks-and-subagents.md) | 并行任务、migration 版本、子 agent 时间盒/恢复与测试预算的事故复盘和防再发清单（含 0016 硬停点、受影响旧测试预检与 bindgen 缓存事件记录） |
| [apps/desktop/README.md](../apps/desktop/README.md) | 桌面应用：依赖、开发／测试／安装包构建、脱敏诊断日志、启动失败恢复、本地数据库与数据保留 |
| [docs/design/ui-foundation.md](design/ui-foundation.md) | 0037 应用导航壳、共享布局、设计 tokens、UI 控件与状态规范 |
| [docs/design/overview-0012.md](design/overview-0012.md) | 0012 Overview 真实数据 Dashboard：最近项目排序、今日 Task 与状态分布、Activity 摘要、诚实来源状态与刷新／错误语义 |
| [docs/design/overview-v2-0039.md](design/overview-v2-0039.md) | 0039 Overview V2：项目优先的紧凑工作台、Recent Work 日期分组、今日未完成 Task 与底部数据源状态 |
| [docs/design/overview-graphite-ledger-0041.md](design/overview-graphite-ledger-0041.md) | 0041 Graphite Ledger Design System 与 Overview 视觉重构：tokens、展示组件、宽松布局、真实窗口验证 |
| [docs/design/daylight-paper-0042.md](design/daylight-paper-0042.md) | 0042 Daylight Paper 浅色主题：暖色 Token、全局主题切换与持久化、对比度及真实运行验证 |
| [docs/design/activity-graphite-ledger-0052.md](design/activity-graphite-ledger-0052.md) | 0052 Activity 时间线与只读详情抽屉：日期分组、展示层搜索/类型/项目筛选、图标语义和真实运行验证 |
| [docs/design/tasks-medium-six-column-0054.md](design/tasks-medium-six-column-0054.md) | 0054 Tasks 中屏六列自适应看板：1200–1899px 等宽弹性列、列头/卡片紧凑处理、全屏与窄屏回归与真实窗口验证 |
| [docs/design/projects-folder-picker-0038.md](design/projects-folder-picker-0038.md) | 0038 Projects 原生目录选择器、最小 dialog 权限与扫描表单对齐 |
| [docs/design/sources-0011.md](design/sources-0011.md) | 0011 Source 健康、同步结果、覆盖、鲜度与内部 TTL 实现说明 |
| [docs/design/database-backup-restore-0032.md](design/database-backup-restore-0032.md) | 0032 WAL 安全的本地数据库备份、校验、受保护恢复与 Settings 入口 |
| [docs/design/performance-ttl-calibration-0034.md](design/performance-ttl-calibration-0034.md) | 0034 性能、资源与逐来源内部刷新周期／TTL 校准：可重复合成负载、实测、失败边界与最终默认值 |
| [docs/design/github-device-flow-0024.md](design/github-device-flow-0024.md) | 0024 GitHub App device flow、OS 凭据库、刷新／清除与错误映射 |
| [docs/design/github-sync-repository-selection-0025.md](design/github-sync-repository-selection-0025.md) | 0025 显式 GitHub 同步仓库范围、只读安装目录与软移除／重选 |
| [docs/design/github-repo-sync-0026.md](design/github-repo-sync-0026.md) | 0026 GitHubRepo 基础快照、稳定外部 ID、ETag／覆盖、原子批次与 GitHub 页面 |
| [docs/design/github-repo-matching-0027.md](design/github-repo-matching-0027.md) | 0027 ProjectRepo ↔ GitHubRepo 候选匹配、显式确认／改配／解除与稳定外部 ID 关联 |
| [docs/design/github-pull-request-sync-0028.md](design/github-pull-request-sync-0028.md) | 0028 GitHubPullRequest 只读分页同步、分页 ETag／覆盖、复合身份与 PR 列表／详情 |
| [docs/design/github-issue-sync-0029.md](design/github-issue-sync-0029.md) | 0029 GitHubIssue 只读分页同步、PR 过滤、复合身份、部分覆盖与 Issue 列表／详情 |
| [docs/design/github-semantic-activity-0030.md](design/github-semantic-activity-0030.md) | 0030 GitHub PR／Issue 语义时间活动：基线、事件推导、仅检测到与原子提交 |
| [docs/design/project-merge-split-0014.md](design/project-merge-split-0014.md) | 0014 Project 非破坏性合并／拆分、归档别名、关联去重与历史归因保留 |
| [docs/design/git-change-evidence-policy-0015.md](design/git-change-evidence-policy-0015.md) | 0015 Git 分支／工作区变化的产品证据决定：事件范围、时间未知、粗类别与缺口／去重规则 |
| [docs/design/git-change-activity-0016.md](design/git-change-activity-0016.md) | 0016 Git 当前检出／粗粒度工作区变化接入 Activity：持久基线、失效钩子、转换序号去重、原子批次与仅检测到展示 |
| [docs/design/needs-attention-0013.md](design/needs-attention-0013.md) | 0013 Needs Attention 两类确定规则、本地日期逾期、Source 异常／部分同步／STALE 与通用接入点 |
| [adr/ADR.md](../DevDesk_Documentation/adr/ADR.md) | 重要架构决策记录索引；各编号文件为正文 |
| [GLOSSARY.md](../GLOSSARY.md) | 已确认的 DevDesk 领域术语；只定义概念，不记录实现 |
| [DevDesk_Documentation/ai/README.md](../DevDesk_Documentation/ai/README.md) | AI V2 设计基线索引：已确认的产品边界、技术设计、后续路线与 ADR（不是 V1 已实现功能） |
| [DevDesk_Documentation/ai/V2_PRODUCT.md](../DevDesk_Documentation/ai/V2_PRODUCT.md) | V2 产品边界：模型通道、有据可查的 AI 工作台、最小项目记忆与验收 |
| [DevDesk_Documentation/ai/V2_ARCHITECTURE.md](../DevDesk_Documentation/ai/V2_ARCHITECTURE.md) | V2 实现约束：Adapter、数据模型、只读工具、证据、作业、记忆与安全 |
| [DevDesk_Documentation/ai/ROADMAP.md](../DevDesk_Documentation/ai/ROADMAP.md) | AI 后续路线（不属 V2）：知识索引与 Reader、Diff／PR Review、自动化 |
| [docs/ai-v2/tickets/README.md](ai-v2/tickets/README.md) | V2 规划工单草案：4 个里程碑、17 张产品工单和 1 张看板前置；尚未进入 V1 看板 |

## 1.1 桌面应用：构建、安装与诊断（0002）

前置：Windows 10/11 + WebView2 Runtime（Windows 11 通常自带）、Rust stable MSVC + Visual Studio Build Tools（C++）、Node.js 24+ 与 pnpm。首次构建前在仓库根目录安装前端依赖：

```powershell
pnpm --dir apps/desktop install --frozen-lockfile
```

在仓库根目录运行：

| 命令 | 作用 |
|---|---|
| `pnpm desktop:dev` | Vite 开发服务 + Tauri 桌面窗口 |
| `pnpm desktop:test` | Vitest 前端测试 + 全部 Cargo 单元／集成测试 |
| `pnpm desktop:build` | **正常构建**：TypeScript 检查 + Vite 生产构建 + Cargo release + Windows NSIS 安装包 |
| `pnpm desktop:build:exe` | 只构建原始可执行文件（不生成安装包） |
| `pnpm desktop:verify:bundle` | 校验安装器配置与产物（MZ 头、大小、版本、产物新于源码、SHA-256） |
| `pnpm test` | 看板测试 + 桌面测试 |

- **安装包路径**：`apps/desktop/src-tauri/target/release/bundle/nsis/DevDesk_0.1.0_x64-setup.exe`（若设置 `CARGO_TARGET_DIR`，位于该目录的 `release/bundle/nsis/`）。`bundle.targets` 固定为 `nsis`，`installMode` 为 `currentUser`，默认安装到 `%LOCALAPPDATA%\DevDesk`，不需要管理员权限。安装器未签名，SmartScreen 可能提示未知发布者；用 `pnpm desktop:verify:bundle` 输出的 SHA-256 核对产物。
- **安装／启动**：运行安装器按向导安装（静默安装加 `/S` 并等待结束）；从开始菜单 **DevDesk** 或 `%LOCALAPPDATA%\DevDesk\DevDesk.exe` 启动。默认进入 Settings，应显示 `READY` 与真实数据库路径；写入持久化探针，完全退出后重开仍在。
- **数据位置**：`%APPDATA%\com.devdesk.desktop\data\devdesk.db`（`-wal` / `-shm` 同目录）。安装／升级／卸载不改变此路径，也不写工作目录。日志在 `%LOCALAPPDATA%\com.devdesk.desktop\logs\devdesk.log`。
- **升级／重装／卸载**：同版本重装与普通升级覆盖程序文件并保留用户数据；`allowDowngrades=false` 拒绝旧版覆盖新版。Tauri 2 NSIS 卸载器移除程序与快捷方式；卸载确认页有一个**默认未勾选**的“删除应用程序数据”复选框（静默卸载对应显式 `/DELETEAPPDATA` 参数），**不要勾选／不要传该参数**。默认卸载／重装流程不删除用户数据目录；不实现自动保留期或物理清除。
- **备份与恢复（0032）**：Settings 提供手工备份、完整性校验与需确认的恢复。备份通过 SQLite 一致性快照包含主库与 WAL 中已提交内容，完整写入并校验通过后才显示可恢复；恢复先校验副本、关闭当前连接并停用旧 WAL/SHM，失败还原原库。备份只在本机，不上传，也不自动删除旧备份。实现与边界见 [database-backup-restore-0032.md](design/database-backup-restore-0032.md)。
- **脱敏诊断**：本地 JSON Lines 日志在数据库启动之前初始化，数据库／Migration 失败时仍写入；凭据类字段、Agent 对话／工具输出／转录字段被阻断，路径替换为 `<APP_DATA>` / `<APP_LOG>` / `<redacted-path>`。规则与测试见 [apps/desktop/README.md](../apps/desktop/README.md)。
- **启动失败**：数据库打开或 Migration 失败时显示恢复界面（恢复建议、可复制的脱敏诊断、`重试初始化`），不渲染应用壳或 READY；Rust 侧是真实失败状态，不会伪造数据库句柄。
- **边界**：本切片不引入自动更新、云服务、分析或遥测；没有 GitHub／Agent 数据采集，也不修改外部只读边界。

## 2. 当前已确定的产品决策

1. 产品优先面向 Windows 桌面环境。
2. 使用 Tauri 2 + React + TypeScript。
3. V1 使用 SQLite，MySQL / PostgreSQL 仅预留扩展，不实现多数据库切换。
4. 产品采用 Local-first hybrid：本地数据优先，GitHub 等远程数据按需同步。
5. 产品核心是信息收集、状态观察、聚合展示和提醒，不控制外部开发工具。
6. 对外部系统采用**语义只读**：不得改变用户可观察的源码、暂存、引用、远端、GitHub 或 Agent 状态；工具自身不改变这些语义的缓存刷新不算外部写入（[ADR-0010](../DevDesk_Documentation/adr/0010-semantic-read-only.md)）。
7. Task 是唯一由用户管理的工作项；Project、ProjectPath、ProjectRepo 的确认、合并、拆分等属于 DevDesk 内部元数据，可以由用户编辑。
8. Project 是用户拥有的工作流容器，不是路径、Clone 或远程仓库；自动发现只提出候选，相同 remote 只能建议合并，不能静默合并（[ADR-0012](../DevDesk_Documentation/adr/0012-project-as-user-curated-workstream.md)）。
9. 首批候选 Agent 来源为 Codex、Claude Code、OpenCode、DSH。DSH 在本会话语境中指 DeepSeek Harness，但其版本和只读数据契约仍待验证；验证前不进入 V1 验收，也不得宣称已支持。
10. V1 的 Agent 采集严格限于来源明确提供的元数据、显式标题和来源引用；不生成摘要，不保存或展示对话正文、工具输出，不从内容推断标题（[ADR-0011](../DevDesk_Documentation/adr/0011-metadata-only-agent-collection.md)）。
11. Source Health、Sync Result 和 Data Freshness 是相互独立的三个维度；`STALE` 是数据鲜度叠加标志，不是来源健康状态的替代值（[ADR-0009](../DevDesk_Documentation/adr/0009-separate-health-sync-freshness.md)）。
12. ActivityEvent 只记录来源证据能够证明的发生或变化；首次发现不是活动，实际发生时间未知时保持未知，不用 `collected_at` 冒充 `occurred_at`（[ADR-0008](../DevDesk_Documentation/adr/0008-evidence-backed-activity.md)）。
13. 第一个可用纵向切片交付 Project／Path／Repo、用户确认与关联、本地 Git 只读、手动 Task 和基于真实数据的基础 Overview／Activity；之后再逐个接 Agent 与 GitHub。
14. GitHub V1 只同步用户明确选择的仓库的 Repo／PR／Issue；不自动拉取 Token 可见的全部仓库，Review 状态／请求和远端 Branch 快照不列入 V1 验收，V1 的分支状态仅来自本地 Git。
15. V1 只提供 Dashboard 上的被动 Needs Attention（必须带来源、原因和时间）；Notifications 完全移出当前 V1 范围，详见第 33 项。
16. Project 合并、拆分是非破坏性重分组：合并保留别名与历史归因，拆分只移动明确选择的关联／条目，不删除 Task、Session 或历史（[ADR-0013](../DevDesk_Documentation/adr/0013-non-destructive-project-merge.md)）。
17. ProjectPath 是规范化的工作副本根（Git 取工作树顶层，每个 linked worktree 独立，非 Git 取用户确认的根）；同一 Project 不重复登记，一个目录可显式加入多个 Project；Session 工作目录只有精确或唯一祖先生效时才自动关联（[ADR-0014](../DevDesk_Documentation/adr/0014-canonical-project-paths-and-availability.md)）。
18. Project 的 ACTIVE／ARCHIVED 是用户意图，路径可访问性是独立观察状态；失联路径不自动归档或删除，移除关联不删历史，V1 不做 Project 级联硬删除或物理清除。
19. Git remote URL 是观察证据，ProjectRepo 是用户确认的项目—远程仓库关联，GitHubRepo 是以 GitHub 外部 Repository ID 为稳定身份的同步对象；URL 只提候选，改名／转移沿同一 ID；非 GitHub remote 在 V1 不做远程同步（[ADR-0015](../DevDesk_Documentation/adr/0015-observed-remote-association-and-github-identity.md)）。
20. AgentSession 只标准化证据支持的 `ACTIVE`／`COMPLETED`／`FAILED`／`UNKNOWN`；FAILED 必须来源明确，UNKNOWN 不是失败，COMPLETED 非终态；状态映射须有各 Provider 的脱敏样本与测试（[ADR-0016](../DevDesk_Documentation/adr/0016-evidence-based-session-status.md)）。
21. Task 固定六种状态但可任意流转；DONE 写 `completed_at`，离开 DONE 清空，CANCELLED 不写完成时间；Task 删除为可恢复的逻辑删除，看板与计数隐藏，链接和历史保留（[ADR-0017](../DevDesk_Documentation/adr/0017-task-lifecycle-and-atomic-activity.md)）。
22. Task 状态表是事实源；Task Service 的写入与对应 `TASK_*` ActivityEvent 在同一数据库事务原子提交，不由扫描推导；内部操作的发生时间由 DevDesk 确认。
23. V1 TaskLink 只链接 AgentSession、GitHubPullRequest、GitHubIssue（内部对象身份），不含 Branch；允许跨 Project 并显示目标 Project；目标不可用时链接保留并标为不可用。
24. 数据鲜度取 `UNVERIFIED`／`FRESH`／`STALE`：按距最近一次成功确认的时间与来源声明 TTL 比较；未变化成功扫描会重置计时，同步失败单独显示于 Sync Result，不立即把 TTL 内数据标为 STALE，部分同步按实际覆盖分别判断。
25. Agent 验证顺序为 Codex 第一、OpenCode 第二、Claude Code 第三；每个版本都以真实脱敏 fixture 验证，不把当前内部 Schema 当永久契约，三者均 metadata-only。
26. GitHub V1 仅支持 `github.com` 的单个已连接账号，使用 GitHub App + device flow，仅安装到用户明确选择的仓库并申请最小只读权限；采用会过期的 user access token + refresh token，令牌只入操作系统凭据库；不以 OAuth App 宽泛 `repo` scope 或手填 PAT 为默认路径（[ADR-0018](../DevDesk_Documentation/adr/0018-github-app-device-authorization.md)）。
27. Task 与 AgentSession 最多直接归属一个 Project（可为空）；跨项目关系用 TaskLink。ProjectPath 仍可显式属于多个 Project，但命中多个 Project 的 Session 由用户选一个或不关联。
28. 每个独立采集身份（Project Scanner、Git、每个 Agent Provider、GitHub）各有一个唯一 Source 实例拥有启用配置、健康、同步结果、同步历史与鲜度；AgentProvider 只保留稳定 key、显示名和 Adapter 映射，不重复保存 enabled／健康（[ADR-0019](../DevDesk_Documentation/adr/0019-source-instance-and-sync-ownership.md)）。
29. Collector／Connector 只检测、只读获取、标准化并返回；Application Service／同步协调器验证并持久化快照与事件、记录 SyncRecord／覆盖范围／游标。明确批次原子提交，失败回滚且游标不前进，成功批次才计入覆盖范围。
30. Source Health 只取 `AVAILABLE`／`UNAVAILABLE`／`PERMISSION_DENIED`／`UNSUPPORTED`／`ERROR`／`UNKNOWN`；启用／停用是独立配置叠加层，`DETECTED` 只是瞬时检测结果，未安装或不可达为 `UNAVAILABLE` 并附原因；限流或请求失败归 Sync Result，只有健康检查确认来源不可访问才改变 Source Health。
31. Task 优先级为可空 `LOW`／`MEDIUM`／`HIGH`／`URGENT`，默认未设置；排序与权重为 URGENT > HIGH > MEDIUM > LOW > 未设置，V1 不支持自定义优先级。
32. Task 截止日期为可空 `due_date` 本机日历日期，不是 UTC 瞬间；无截止时间型提醒，无时区转换；事件／创建／确认时间仍为 UTC Unix 毫秒（[ADR-0020](../DevDesk_Documentation/adr/0020-task-due-date-is-calendar-date.md)）。
33. Notifications 完全移出当前 V1 范围：V1 只交付被动 Needs Attention，不做通知实体、通知中心、系统推送或规则引擎；通知作为独立后续项目重新定义触发者、阈值、持久化与关闭语义后才进入范围。
34. 首次登记 Git 仓库时，在有限最近窗口内把本地提交作为明确标记的 Historical Backfill 导入；`occurred_at` 取 committer 时间而非 author 时间，`collected_at` 取导入时间，窗口与条数有界，不把旧提交记成刚刚发生（[ADR-0021](../DevDesk_Documentation/adr/0021-git-history-backfill-uses-committer-time.md)）。
35. GitHub 只使用与事件严格对应的语义时间（如 `created_at`、`merged_at`）作为 `occurred_at`；通用 `updated_at` 不是事件时间。仅由轮询快照推断、没有对应事件时间的变化，其 `occurred_at` 保持未知并以检测时间展示。
36. V1 不做自动保留期清理，不提供 Project／Task／ActivityEvent 的物理删除或清空历史入口；归档、逻辑删除、未验证目标均保留数据，ActivityEvent 追加。未来保留期或彻底删除须另行决策并覆盖 WAL、备份、同步记录与关联数据；存储诊断只报告体积异常。
37. V1 只提供 Source 启用／停用和手动刷新；刷新周期与鲜度 TTL 使用按来源声明、经 0034 真实测量校准的内部固定默认值，Settings 不暴露可编辑的频率／TTL。周期控制自动刷新到期，TTL 独立判定鲜度；待未来有明确的高级配置规则后再开放编辑。
38. V1 Needs Attention 只包含两类确定规则：①已启用 Source 的权限拒绝／不支持／错误／不可用、同步部分完成或数据超过 TTL；②未逻辑删除且非 DONE／CANCELLED 的 Task 已超过本机 `due_date`。每项显示来源、原因、时间；停用 Source 不出现；不做 AI 推断、PR 评分、积压预测、临近截止提醒或任意逾期通知。

39. Git 分支／工作区活动只来自同一 ProjectPath 相邻完整成功观察的净差异：V1 仅 `GIT_CHECKOUT_CHANGED`（命名分支互切或分支↔分离 HEAD）与 `GIT_WORKTREE_CHANGED`（`CLEAN`／`CHANGES`／`CONFLICTED` 粗类别转换）；`occurred_at` 未知，只显示检测时间，不生产 `GIT_BRANCH_CREATED`／`GIT_BRANCH_UPDATED`、不做历史回填；首次只建基线，观察链中断后恢复只重建基线；事件与基线／转换序号原子提交（[ADR-0022](../DevDesk_Documentation/adr/0022-git-change-events-from-observed-net-differences.md)）。

## 3. 文档维护规则

- PRD 记录“做什么、为什么做、不能做什么”。
- ARCHITECTURE 记录“系统如何组织和运行”。
- DATA_MODEL 记录“数据如何定义和关联”。
- 专项 Spec 记录各模块可执行的技术约定。
- DEVELOPMENT_PLAN 记录开发顺序和验收条件。
- ADR 记录重要决策的背景、选择和后果。
- 不要在多个文档维护互相冲突的完整定义；其他文档引用权威文档。
- 需求或架构发生变化时，先更新对应权威文档，再更新受影响的专项文档。
- 未确认事项必须标记为“待确认”，不得由 AI Coding 工具自行猜测后固化。

## 4. 文档状态

本套文档是根据截至 2026-12-18 的产品沟通整理的 **V1 基线草案**，并已记录首轮 grill 确认的根决策。它可以作为工程初始化和 Phase 0 开发输入；未确认的模型细节仍须继续澄清，不得当作最终裁决。

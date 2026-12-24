# AGENTS.md — DevDesk AI Coding 项目约束

本文件是 Codex、Claude Code、Cursor 等 AI Coding 工具在本仓库工作的共同约束。

## 0. 任务工作流与独立 worktree

适用于所有实现会话；与下文产品边界中的“不执行写入型 Git 操作”相比，本节关于开发任务的 Git 操作属于实现工作流，而产品边界约束的是 DevDesk 产品面对用户外部系统时的行为。

1. 开始前确认当前目录是 main 协调工作树还是任务 worktree：比较 `git rev-parse --git-dir` 与 `git rev-parse --git-common-dir`，运行 `git branch --show-current`。
2. **实现工作不得从 main 开始。** main 只用于整合、看板和 tracker 提交。若当前是 main 且用户要开始任务，让用户运行 `pnpm board`，在看板点击“开始任务”，然后以页面给出路径的新 worktree 目录打开新 DSH 会话。本仓库不自动启动会话，也不改全局 DSH 配置。
3. 每个新实现会话位于自己的任务 worktree，分支形式为 `feature/<里程碑>/<四位编号>-<slug>`，例如 `feature/M1/0003-confirm-local-git-project`。不在对应 worktree 就不提交实现代码；一个 worktree 不切换去实现别的任务。
4. 开始工作先读 [工作流](docs/workflows/task-board.md)、[并行任务与子 agent 协作约定](docs/workflows/parallel-tasks-and-subagents.md)、[界面规范](DESIGN.md) 和对应工单的验收条件。使用 Awesome Design MD 的 `linear.app` 风格作为所有 UI 的统一视觉依据。
5. **只由 main 的看板服务修改：** `issues/*.md`、`issues/README.md`、`board.html`。在任务 worktree 中不要编辑这些文件，也不要直接改 main 的进度。起始 worktree 里的工单副本只是快照，不代表实时进度。
6. 开始任务、勾选验收项、完成任务只通过 main 的本地看板（`pnpm board`）或 HTTP API；不要绕过禁用按钮、手工改 `status`、伪造 `completed_at` 或清空阻断原因。main 开始前保持干净，tracker 提交由服务自动产生。
7. 流程：看板开始 → 页面给出 worktree 路径 → 新会话在该路径开发、测试并提交实现 → 回到 main 用正常合并（如 `git merge --no-ff feature/M1/...`）合入 → 看板逐项按真实证据勾选验收 → 全部勾选、任务 worktree 干净且分支已合入后点“完成任务”。
8. 看板不自动合并、不删除分支或 worktree。完成后保留 worktree，避免另一个会话仍在用时被移除。远程 `origin` 为 `git@github.com:Jacksonhua/devDesk.git`；不 force push。
9. 运行 `pnpm test:board` 验证工作流工具。本阶段不实现 0001–0035 的产品功能；不提交真实凭据、个人会话正文或未脱敏日志。

并行实现与会话协作的强制约定（2026-12-19 事故复盘，细则与检查清单见 [并行任务与子 agent 协作](docs/workflows/parallel-tasks-and-subagents.md)）：

10. **migration version 是全局序列，不是工单号。** 创建或合并 migration 前检查 main 与所有活跃分支/worktree 的迁移文件名和版本；不要让不同分支占用同一 version。合入 main 后若编号冲突，较晚分支重编号为下一个未用版本，并在同一提交更新全部版本/表清单断言、测试和文档；最终必须跑全新数据库迁移测试。文件名不同不会让 Git 报冲突，不能只看 merge 成功。
11. **子 agent 必须限时、小步提交、可恢复。** prompt 要给时间盒（首个检查点 10–15 分钟，单个实现子任务建议 ≤ 25–30 分钟）、要求每完成一小片就只提交明确路径、阻塞立即报告；controller 到点检查 `git log`/`git status`/报告，不只等待。子 agent 因 `RATE_LIMIT`/`UNKNOWN`/超时失败后，controller 立即查看原 worktree 的未提交 WIP、残留进程与报告，在原 worktree 重启实现者或接管，不能把 WIP 留给用户等待；不另起 worktree 重做。
12. **测试预算：实现者只跑聚焦测试 + fmt/clippy/typecheck；controller 在合并最新 main 后的最终树只跑一次全量 Rust、一次前端 test 和一次 build。** 不重复全量、不追无关既有时序 flake（记录确切测试名，单独复跑或复跑其测试二进制；当前已知 `tests/projects.rs::detached_and_unborn_heads_are_reported_without_inventing_commits` 为并行负载偶发）。真实窗口抽查在冻结后按验收点做一次有代表性的检查，不每步打印 DOM/做大量 CDP 调用。
13. **不要多个 worktree 共用同一个可变 Cargo target 目录。** 每个并发实现使用独立的 `CARGO_TARGET_DIR`（按任务区分）；共享缓存只在确认无并发构建时复用。遇到生成文件/指纹缺失按缓存损坏处理并换 target，不清其他会话的缓存。测试中的 Git 非零退出（含 Windows `-1073741510`）一律按失败/部分处理，不推进游标、不吞错；记录确切命令与环境后复现。
14. **共享测试 mock 要收敛。** 新增 `DesktopApi` 方法时同步更新共享 factory（优先抽取一个共享 `makeApi`，避免每个测试文件各自复制）；合并 main 后必须跑 `pnpm --dir apps/desktop build`，不能只依赖 Git 文本合并没有冲突。大段 diff／日志写文件、只回报摘要；不要复制整个上一任务的几千行测试 harness，先复用/抽取共享 helper。
15. **时间盒是硬停点，不是提示词。** controller 从看板 `started_at` 记开始时间，并在每次检查/报告中写明已用分钟。首个检查点（10–15 分钟）必须已有已提交、可验证的首个小片；到点无 commit，立即要求实现者在 ≤2–3 分钟内提交可编译状态；仍不提交就由 controller 接管或终止该子 agent，不得继续等到 30 分钟。20 分钟核心尚未完成即缩范围，30 分钟冻结实现（只允许修失败测试/必要文档），45 分钟仍未通过最终自动门禁必须停手报告当前状态与阻塞；常规任务不得无汇报地拖到 60 分钟以上。Review 与一轮针对性修复合计 ≤15 分钟，再次不收敛由 controller 接管或缩范围，不开启第二轮开放式排查。
16. **提交前必须跑“直接受影响的旧测试”。** 除新测试外，实现者要运行所有直接受影响的旧测试文件／测试二进制（仍不是全量）。涉及 migration 时必须全局 grep 并更新所有硬编码 schema 表清单、migration 版本/数量断言，并运行这些 schema 测试；新增或修改事件生产者时必须 grep ActivityEvent 的数量/列表断言并运行受影响旧测试，禁止只测新文件或靠放宽断言通过。最终 `cargo fmt --all -- --check` 与 `cargo clippy --all-targets -- -D warnings` 必须包含测试 target；只跑 `--lib` 不算通过。
17. **最终门禁一次有效执行，先检查环境再启动。** 全量前端前先看 CPU／内存与高负载进程；全量 test 与 build 不并发运行。高负载时首次就直接用受控 `--maxWorkers=2 --testTimeout=20000` 并记录原因，不先默认跑失败两轮再换参数。环境超时可按失败名单定点复跑；只有真实断言失败或代码再次变更才重跑全量。日志写文件并只读失败名/计数，不打印整段 DOM 或全量测试输出。启动门禁前确认最新 main 已合入、工作树干净、受影响旧测试已过。
18. **构建缓存缺失要记录并先查后编，不能靠反复换目录兜底。** 每个任务/最终门禁使用独立 `CARGO_TARGET_DIR`；复用已有 target 前检查 `debug|release/build/libsqlite3-sys-*/out/bindgen.rs` 及生成文件是否存在，缺失就直接换新 target、不清共享目录，也不原目录反复重编。把 target 路径、profile、缺失文件、失败命令与时间戳写入任务报告及 [并行协作规范](docs/workflows/parallel-tasks-and-subagents.md) 的 0016 复盘。`libsqlite3-sys` bindgen 文件反复丢失的根因尚未闭环；下一个任务前必须先做最小复现/诊断，不得再把“换 target 全量重编”当成问题已解决。
19. **运行桌面应用默认用 `tauri dev`，不得为了看一眼页面反复 `tauri build`。** 开发、UI 迭代和真实窗口走查统一在任务 worktree 用可复用的后台 `pnpm --dir apps/desktop tauri dev` 实例（独立 `CARGO_TARGET_DIR`，同一时间只保留一个自己管理的实例）；纯前端改动由 Vite 热更新，只有 Rust 改动才需要它重新编译。`pnpm --dir apps/desktop build` 是 `tsc --noEmit && vite build` 的编译门禁，不等于启动应用。`tauri build --debug --no-bundle` 或 release/bundle 只在三种情况执行：验证合并后 main 的最终静态产物、必须检查前端已嵌入的独立 exe，或用户明确要求交付可执行文件；执行前要在报告里写明理由，同一最终树尽量只做一次。退出或不再需要时停止自己启动的 dev/build 进程，不留后台 Vite/Tauri 实例。不得以“方便截图/稳定”为默认理由反复构建。

## 1. 开始工作前

1. 阅读 [README.md](README.md)、[GLOSSARY.md](GLOSSARY.md)、[任务看板工作流](docs/workflows/task-board.md) 和 [DESIGN.md](DESIGN.md)。
2. 从 README 的文档导航按任务阅读 `DevDesk_Documentation/product/PRD.md`、`DevDesk_Documentation/architecture/ARCHITECTURE.md`、`DevDesk_Documentation/architecture/DATA_MODEL.md` 和相关专项 Spec。
3. 检查现有代码和测试，不假设仓库仍处于空项目状态。
4. 先说明理解、影响范围和实施计划；小型明确任务可直接执行。

## 2. 产品边界（最高优先级）

- DevDesk 是个人开发者信息聚合、状态观察和任务看板。
- 外部系统按语义只读。
- 外部只读按语义边界判断：不得改变用户可观察的源码、暂存、引用、远端、GitHub 或 Agent 状态；不改变这些语义的工具自身缓存刷新不算外部写入（ADR-0010）。
- 不启动或控制 Agent。
- 不修改用户项目源代码。
- 不执行写入型 Git 操作（commit、push、merge、rebase 等）。
- 不调用 GitHub mutation API。
- Task 是唯一由用户管理的工作项；Project、ProjectPath、ProjectRepo 的确认、合并、拆分等内部元数据允许用户编辑，它们不是外部写入。
- Project 是用户确认的工作流容器；自动发现只能提出 Candidate Project，不能因 remote URL 相同而静默合并（ADR-0012）。
- Project 合并、拆分按 ADR-0013 非破坏性执行：合并保留归档别名与原历史归因，拆分只移动明确选定项；Project 归档意图与路径可访问性观察分离，失联路径不自动归档或删除，移除关联不删 Session／Task／Activity，V1 不做 Project 级联硬删除或物理清除（ADR-0014）。
- ProjectPath 是规范化工作副本根：Git 取工作树顶层，每个 linked worktree 独立，非 Git 取确认根；同一 Project 不重复登记同一根路径，一个目录可由用户显式加入多个 Project；不能只做字符串比较，也不能因共享 Git 仓库自动合并项目（ADR-0014）。
- 本地 remote URL 是观察证据，ProjectRepo 是用户确认的项目—远程仓库关联，GitHubRepo 以 GitHub 外部 Repository ID 为稳定身份；URL 规范化只提候选，改名或转移不生成新对象；V1 不对非 GitHub remote 做远程同步（ADR-0015）。
- Task 与 AgentSession 各自最多直接归属一个 Project（可为空）；跨项目引用只能用 TaskLink，ProjectPath 仍可被多个 Project 显式共享。
- V1 对 Agent 严格 metadata-only：不生成摘要，不保存或展示对话正文、工具输出，不从内容推断标题；只保留来源明确提供的元数据、显式标题和来源引用（ADR-0011）。未来保存任何正文派生内容须另行做隐私决策。

## 3. 技术约束

- Windows 优先。
- Tauri 2 + React + TypeScript + Rust。
- V1 只使用 SQLite。
- SQLx 负责数据库访问和 Migration。
- MySQL / PostgreSQL 仅预留，不实现 V1 适配。
- 数据库路径必须从 Tauri 应用数据目录获取。
- 凭据使用操作系统安全凭据存储，不明文保存。
- 不因抽象而提前引入微服务或复杂插件框架。
- DSH 的具体版本与只读数据契约验证前，不进入 V1 验收，不得宣称已支持。
- Agent 验证顺序为 Codex → OpenCode → Claude Code；每 Provider 按实际版本探测，当前内部 Schema 不是永久契约。
- GitHub V1 仅支持 `github.com` 单个已连接账号，使用 GitHub App + device flow、仅安装到所选仓库、只读最小权限；采用过期 user access token + refresh token，令牌只入 OS 凭据存储，不以 OAuth App 宽泛 `repo` scope 或手填 PAT 为默认路径（ADR-0018）。

## 4. 架构约束

- UI 不直接访问数据库。
- Application Service 不直接依赖 UI 组件。
- 业务逻辑通过 Repository 访问持久化。
- Collector 负责外部数据读取、标准化和同步，不承担 UI 展示。
- Collector／Connector 只检测、只读获取、标准化并返回结果，不自行写库、不依赖 UI；Application Service／同步协调器统一验证、持久化和事务提交，每个明确批次的快照、ActivityEvent、覆盖信息与游标原子提交，失败回滚且游标不前进（ADR-0019）。
- 每个数据源独立失败、独立报告状态。
- 每个独立采集身份（Project Scanner、Git、每个 Agent Provider、GitHub）各有一个唯一 Source 实例持有启用配置、Source Health、Sync Result、同步历史与鲜度；AgentProvider 只保存稳定 key、显示名、Adapter 映射，不重复保存 enabled／健康。
- 新增 Agent 来源优先实现 Adapter，不在页面中堆 Provider 特判。
- ActivityEvent 只记录来源证据能证明的发生或变化；首次发现只建基线，不伪造历史事件；`occurred_at` 未知时保持未知，不能用 `collected_at` 代替（ADR-0008）。
- Git 首次登记可在有限窗口回填 commit 历史为显式 Historical Backfill：occurred_at 取 committer 时间而非 author 时间，collected_at 取导入时间，窗口／条数有界（ADR-0021）。GitHub 只取与事件严格对应的语义时间（created_at／merged_at 等）；updated_at 不是事件时间，无对应事件时间的轮询差异保持发生时间未知。
- Source Health、Sync Result、Data Freshness 分别建模；`STALE` 只是数据鲜度叠加标志，不能替代 `AVAILABLE`（ADR-0009）。Source Health 只取 AVAILABLE／UNAVAILABLE／PERMISSION_DENIED／UNSUPPORTED／ERROR／UNKNOWN；启用／停用是配置叠加层，不是健康值；DETECTED 只是瞬时检测结果，未安装／不可达为 UNAVAILABLE + 原因；限流或请求失败属于 Sync Result，只有健康检查确认不可访问才改变 Source Health。
- Data Freshness 仅取 `UNVERIFIED`／`FRESH`／`STALE`，按距最近成功确认的时间与来源声明 TTL 比较；未变化成功扫描重置计时；同步失败属于 Sync Result，不立即把 TTL 内数据改为 STALE；部分同步按实际覆盖分别判断（ADR-0009）。
- AgentSession 状态仅使用证据支持的 `ACTIVE`／`COMPLETED`／`FAILED`／`UNKNOWN`；FAILED 必须来源明确，UNKNOWN 不是失败，COMPLETED 非终态；每 Provider 映射须有脱敏样本与测试，不能从静默、时间或文件消失推断（ADR-0016）。
- Task 状态表是事实源；Task Service 的 Task 写入与对应内部 `TASK_*` ActivityEvent 必须在同一数据库事务原子提交，禁止靠扫描 Task 表反推（ADR-0017）。
- Task 固定 BACKLOG／TODO／IN_PROGRESS／REVIEW／DONE／CANCELLED 六状态但可自由流转；DONE 写 `completed_at`，离开 DONE 清空，CANCELLED 不写完成时间；删除为可恢复逻辑删除，默认看板／计数／Needs Attention 排除，TaskLink 与 Activity 保留并随 Task 隐藏（ADR-0017）。优先级可为空，只允许 LOW／MEDIUM／HIGH／URGENT，排序 URGENT > HIGH > MEDIUM > LOW > 未设置；due_date 可空，是本机日历日期，不含时刻、不做时区换算，是 UTC 时间戳规则的唯一例外（ADR-0020）。
- V1 TaskLink 仅允许稳定的内部对象身份 AgentSession／GitHubPullRequest／GitHubIssue，不允许 Branch；跨 Project 合法，目标不可用时链接保留并标不可用，不静默删除。
- V1 Needs Attention 仅包含：已启用 Source 的权限拒绝／不支持／错误／不可用、同步部分完成或 TTL 过期；以及未删除且非 DONE／CANCELLED 的 Task 超过本机 due_date。每项显示来源、原因、时间；停用 Source 不出现；不做 AI 推断、PR 优先级评分、积压预测、临近截止提醒或任意逾期通知。
- 事件／创建／确认时间统一 UTC Unix 毫秒；Task.due_date 是唯一例外，为本地日历日期 TEXT，不得用时间戳承载。
- 内部主键 UUID，外部 ID 独立保存。

## 5. 数据库规范

- 已发布 Migration 不得直接修改；新增 Migration 进行演进。
- SQLite 外键必须启用。
- 写事务保持短小。
- 所有外部采集写入必须幂等。
- 游标在数据持久化成功后推进。
- 不因单次采集缺失而删除已有历史数据。
- 成功的未变化扫描可以推进最后确认时间 `collected_at`，但不得产生内容变化或活动事件；`updated_at`／发生时间与确认时间分别记录。
- Task 逻辑删除用 `deleted_at`，所有默认查询一致过滤，恢复保留原 TaskLink 与历史；ActivityEvent 记录 Task 操作或由其原子事务写入。
- ProjectPath 唯一性是 `(project_id, canonical_path_hash)` 而非全局路径唯一；路径可访问性状态不能写入用户归档意图。
- V1 不做自动保留期清理，不提供 Project／Task／ActivityEvent 物理删除或清空历史入口；归档、逻辑删除和未验证目标都保留数据。存储诊断仅报告体积异常；未来保留期／彻底删除须另行决策并覆盖 WAL、备份、同步记录与关联数据。
- V1 刷新周期与 TTL 为按来源声明的内部固定默认值，Settings 不暴露可编辑项；提供启用／停用与手动刷新，默认值以真实测量校准。
- 备份必须考虑 WAL。
- V1 不实现 Notifications／通知实体／通知中心／规则引擎；Needs Attention 是被动查询，不得添加通知占位表。

## 6. 代码质量

- 优先清晰、可测试、可维护的实现。
- 避免不必要的泛型、抽象层和依赖。
- 错误应带有上下文，但不得包含 Token 或敏感内容。
- 为解析器、状态映射、去重逻辑编写测试。
- 不要为了通过测试而删除有意义的断言。
- 修改完成后运行相关测试、格式化和构建检查。

## 7. 变更流程

涉及产品范围、模块边界、数据库模型或安全边界的变更：
1. 先指出冲突或影响。
2. 更新对应文档。
3. 必要时新增 ADR。
4. 再实施代码修改。
5. 汇报改动、测试结果、已知限制和后续事项。

## 8. 禁止事项

- 不自行猜测 DSH 的版本、数据格式或读取路径；身份为 DeepSeek Harness 不等于数据契约已确认。
- 不编造 Agent 会话状态或采集结果。
- 不把“未发现”直接解释为“已删除”。
- 不把 Agent Session 完成自动视为 Task 完成。
- 不把 PR 合并自动视为 Task 完成。
- 不提交真实凭据、个人会话数据或未脱敏日志。

## 9. UI 与共享应用壳

- 所有 DevDesk UI 统一以 Awesome Design MD 的 `linear.app` 风格为视觉依据；使用 [DESIGN.md](DESIGN.md) 里的本地约束和允许的固定色值。
- 产品页面放在 `apps/desktop/src/pages/`，渲染在唯一的 `AppShell`／`HashRouter` 中；新增导航入口修改 `apps/desktop/src/navigation.ts`，不在页面内再建第二套导航。
- 产品 UI 复用 `apps/desktop/src/ui.tsx` 与 `apps/desktop/src/styles.css` 的 tokens；不复制或另创一套设计变量。工作流看板 `tools/task-board/render.mjs` 是独立本地工具，但使用同一 `linear.app` 色值。
- 产品组件、路由与扩展示例见 [docs/design/ui-foundation.md](docs/design/ui-foundation.md)；状态不只靠颜色、键盘焦点可见、主要交互目标可操作，不加载远程字体／脚本／CDN。
- 尚未接入的导航页必须显示诚实的 unavailable 状态，不调用假 API、不显示假指标。

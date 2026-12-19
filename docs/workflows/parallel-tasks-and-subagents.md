# 并行任务、迁移与子 agent 协作：复盘与防再发清单

- 日期：2026-12-19（Asia/Shanghai）
- 适用范围：所有在 DevDesk 使用并行 worktree、多个 DSH 会话或子 agent 的实现会话。
- 来源：M3 的 0028／0029／0030 会话与并行 0010 会话的实际故障与耗时复盘。本文是操作约定，不改变产品边界。

## 1. 事故与措施

### 1.1 子 agent 中断后没有立即恢复，WIP 长时间留在 worktree

**事实：** 0030 后端子 agent 于 21:17 因平台 `RATE_LIMIT / HTTP 429` 失败，留下 14 个未提交路径（约 +1,305/−49，新增 `github_activity.rs` 与迁移文件），没有提交也没有报告。随后 21:17–22:10 没有恢复动作，任务停在半成品。另一个并行会话的子 agent 在约 44 分钟后得到平台的 `UNKNOWN` 错误并留下测试进程；根因平台未给出。

**根因/我的问题：** 未给子 agent 设时间盒、阶段检查点和“先小步提交”的要求；失败后控制器没有立即接管 worktree、确认 WIP 状态并重启/接续；只是按固定周期 `wait_agent`。

**防再发：**

- 派工 prompt 必须写明：**时间预算、首个检查点、增量提交要求、禁止无限排查、阻塞时怎么报告**。
- 首个进度检查点 ≤ 10–15 分钟；单个实现子任务建议 ≤ 25–30 分钟（不含 controller 的全量回归）。到点查看 `git log`、`git status`、报告文件与测试日志，而不是只等待。
- 要求子 agent 每完成一个可独立验证的小片（实现 + 聚焦测试通过）就 `git add <明确路径> && git commit`；失败前也先把可保留实现提交，或至少写状态报告（改了什么、哪些测试过、还缺什么、WIP 位置）。
- **失败即恢复（controller 责任）：** 收到 `RATE_LIMIT`／`UNKNOWN`／超时后先检查：`git status --short`、最近的提交、`.sdd/reports`、是否有残留 `cargo/rustc/node` 进程；确认 WIP 可编译后，用原 worktree 重新派一个**新**实现者或自己接管，任务不能停在“等用户问”。平台错误要单独记录为平台问题，不混进产品失败。
- 子 agent 失败后不要在另一 worktree 重做同一任务；先接管现有 WIP，避免丢改动和重复劳动。
- 结束报告不超过约 20 行：状态、commit、聚焦测试数量、阻塞、报告路径；详细内容写报告文件，不刷长消息。

### 1.2 migration 版本碰撞（任务号 ≠ migration 号）

**事实：** migration 版本是全局递增的 SQLx 序列，和工单号无关。2026-12-19 两个并行分支从相同 main 各自取下一个版本：

- 0010 分支与 0029 分支都曾占用 version 11（`0011_git_commit_history.sql` vs `0011_github_issues.sql`；在合入 0029 后 0010 的迁移最终改为 `0012_git_commit_history.sql`）。
- 0030 未提交 WIP 从 0029 完成点（当时 main 最高是 `0011_github_issues.sql`）取了 version 12 `0012_github_activity_baselines.sql`；随后 main 合入 0010，新增 `0012_git_commit_history.sql`。**两个不同文件名的迁移现在占用同一个 version 12。**

文件名不同，Git 文本合并不会报冲突；但 SQLx 运行时 `_sqlx_migrations.version` 唯一约束/迁移校验会失败，测试也会在全新数据库迁移时失败。只靠“Git merge 成功”发现不了。

**防再发：**

- 写任何 migration 前，先看 **main 和所有活跃分支/worktree** 的迁移文件名与版本（不仅看当前分支的 `migrations/`）：

  ```powershell
  git for-each-ref --format='%(refname:short)' refs/heads/main refs/heads/feature |
    ForEach-Object { $b = $_; git ls-tree --name-only $b 'apps/desktop/src-tauri/migrations/' |
      ForEach-Object { '{0}  {1}' -f (Split-Path $_ -Leaf), $b } } | Sort-Object
  ```

  同时查看 `git worktree list`；也留意其他进行中任务可能尚未提交的 migration 文件。
- 涉及 schema / migration 的任务尽量串行；无法串行时，明确记录“占用 version N”，或至少等并行分支合入 main 后再取版本。**不要用任务号推断 migration 号。**
- 合入 main 后、提交最终实现前，若发现版本重复：较晚的分支把自己的迁移**重编号为下一个未用版本**（本次 0030 应改为 `0013_…`），并同步改所有版本断言、表清单、文档引用；全新数据库迁移测试必须重跑通过。不要保留两个同版本文件。
- `database.rs` 的逐条迁移断言、各测试里的 `migration_version` / `migrations.len()` / 版本列表断言、schema 表清单断言是迁移变更的一部分，必须和 migration 同一次提交；它们能抓住一部分版本错误，但**合并后跑从零迁移的测试**才能抓重复版本。
- 可选改进：后续可给看板/合并前检查加一个“同一 version 只允许一个 migration 文件”的自动检查；当前先执行上面的手工检查。

**关联问题：共享测试 fixture 漂移。** 各测试文件各自复制了完整的 `DesktopApi` `makeApi()` 对象；main 新增 API 方法后，旧分支合并 main 只产生文本合并，`tsc` 才报某几个 fixture 缺少新方法（0028 合并 0009 后 `Activity.test.tsx` 缺 3 个方法；0029 合并 0008 时 `Activity.test.tsx` 也需补齐）。防再发：优先把测试 API mock 抽成**一个共享工厂**，新增 `DesktopApi` 方法只改这一个地方；至少每次合并 main 后立刻 `pnpm --dir apps/desktop build` 与 frontend test，不把“Git 无冲突”当通过；旧测试 fixture 只做机械补齐，不弱化断言。

### 1.3 反复跑全量测试、构建和走查，把时间放大

**事实：** 0029 后端实现者跑了两遍全量 Rust（第二遍撞到无关的 `tests/projects.rs::detached_and_unborn_heads_are_reported_without_inventing_commits` 时序 flake，又单独复跑该测试/测试二进制），controller 在最终树又跑了一遍。0028／0030 分支开工后 main 继续推进（0009／0010），合并后又要改样式/测试 fixture 并重跑。另一个会话为了真实窗口走查做了很多细碎 CDP 调用。

**防再发：**

- **实现子 agent 只跑聚焦测试**（本任务测试文件/模块 + 必要时一个受影响的测试二进制）＋ `cargo fmt`／`clippy` 或前端构建；**不要跑全量 Rust 套件**。
- controller 在合并最新 main、代码冻结后的最终树**只跑一次**全量 Rust `cargo test -j 4`、一次前端 test 和一次 build。不要实现者跑两遍、controller 再跑一遍。
- 全量中若出现明显与本次改动无关的既有时序 flake：记录确切测试名、退出码、单独复跑它（或它所属的测试二进制）确认，不要重写无关断言/反复全量。当前已知 flake：`tests/projects.rs::detached_and_unborn_heads_are_reported_without_inventing_commits`（并行负载下偶发；2026-12-19 单独复跑通过）。若同一测试持续失败，按真实缺陷处理。
- 真实窗口抽查放在功能/样式冻结后按验收条件做一次有代表性的检查；避免每改一行 UI 就开一串 CDP 调用、打印整段 DOM。优先用组件测试覆盖交互与可访问性，窗口走查只补关键视觉/集成证据。
- 频繁 `git merge main` 也是成本：合并前先确认 main 状态，合并后一次性解决冲突、补 fixture、跑一次必要的验证。

### 1.4 共享可变构建目录与 Windows Git 退出码

**事实/风险：** 多个 worktree 曾共用同一 `CARGO_TARGET_DIR`（如 `C:/Users/asd11/AppData/Local/Temp/devdesk-0024-target`）。另一个会话报告过旧 release target 在并发使用后被破坏（`libsqlite3-sys` 生成文件/指纹缺失，只能换新 target 重编）；根因未最终确定。另在其测试环境中 Git 子进程偶发返回 `-1073741510`（Windows Ctrl-C 退出码），Source 正确记录了 `PARTIAL` 且不推进游标，重试后成功；根因也尚未定位。

**防再发：**

- **每个并发实现使用独立的 `CARGO_TARGET_DIR`**（建议路径按任务编号区分，如 `C:/Users/asd11/AppData/Local/Temp/devdesk-targets/<task>`），用完可保留各自缓存，不要多个 worktree 同时写同一个可变 target。设置/切换前确认没有另一个会话正在使用该目录。
- 共享 target 只在确认无并发构建时复用；出现生成文件/指纹缺失，把它当缓存损坏处理（停掉使用它的进程、换新 target 重编），不要在同一目录上反复 `cargo clean` 赌修复。不要为了清缓存删除其他会话的 target。
- Git 子进程／采集测试在隔离的数据目录和控制台环境运行，尤其不要在共享验收环境并发运行多个 Git 测试。遇到非零退出（包括看起来像 Ctrl-C 的 `-1073741510`）一律按真实失败处理：保留旧快照/不推进游标，记录确切的子命令、参数、stderr、时间与并发进程，再重试；不要静默吞错，也不要假定是“偶发”就忽略。若重复出现，应在独立控制台、隔离数据环境复现并定位子进程管理/控制台干扰。

### 1.5 进度汇报与 token 消耗

**事实：** 长报告中重复贴大段 diff、整段测试输出、整页 DOM、多次状态播报，以及高频验证，增加了上下文与 token，也拖慢迭代。0029 后端单任务生成/复制了近 4,000 行集成测试与 5,400+ 行 diff，模型输出与读入本身也是墙钟时间。

**防再发：**

- 子 agent 只在**里程碑或阻塞**时汇报；原始测试日志写 C: 临时文件，只回传摘要（最后 20–40 行＋退出码＋通过/失败数）；不要回传整段 DOM 或全文 diff。报告文件可以详细，但最终消息 ≤ 20 行。
- controller 读 diff/报告一次，按需定点查行；状态检查输出保持精简，不重复打印长列表。
- 不要复制整个上一任务的几千行测试 harness：先抽取共享测试 helper（Rust 的临时数据库/连接/假 API fixture、前端 `makeApi` 工厂）再新增场景。既省时间也减少漂移。
- 给每个子任务设时间/工具调用预算；到预算先回报可交付状态与阻塞，禁止无界排查。大任务拆成 2–3 个可独立提交的纵向小片，比一次派一个 45 分钟的大包更可控。

## 2. 操作清单

### 开始任务前（controller）

- [ ] `git status -sb` / `git log` 确认 main 干净、阻塞任务完成、无 `in_progress` 冲突。
- [ ] `git worktree list` + 迁移列表检查；如本任务需要新 migration，确认版本未被其他活跃分支占用。
- [ ] 评估是否与并行任务共享 schema/API 契约/测试 fixture；能串行则串行，不能则先约定版本与合并顺序。
- [ ] 选定独立 `CARGO_TARGET_DIR`；Node 依赖按 worktree 安装。

### 派子 agent 时（prompt 必须包含）

- [ ] 只允许改的目录/文件（防同文件并发写）；提交前只 `git add <明确路径>`，绝不 `git add -A`，不 push/merge main、不改 tracker/.sdd。
- [ ] 先读 plan 与 `AGENTS.md`、对应工单验收；实现顺序与接口契约。
- [ ] 时间盒：“先尽快实现一小片并提交；XX 分钟内给我一次状态；到点未完成则停止扩 scope、提交可保留部分并报告”；阻塞立即报告。
- [ ] 验证命令仅聚焦测试 + fmt/clippy/typecheck；**明确不要跑全量 Rust 套件**（由 controller 跑）。
- [ ] 增量提交与报告要求（≤20 行最终回复：状态/commit/测试计数/阻塞/报告路径）。
- [ ] 不得复制庞大 harness；复用/抽取共享 helper。

### 进行中（controller）

- [ ] 10–15 分钟检查一次 `git log`、`git status`、报告/日志；发现长时间无新 commit 或日志停滞要介入（缩小范围/要求提交 WIP/换人）。
- [ ] 子 agent 失败：立刻查 WIP 与残留进程 → 在**原 worktree** 恢复或换实现者；平台错误如实记录；不要空等用户来问。
- [ ] main 前进时：合并前先看 main 变化；合并后检查 migration version 唯一、补共享 fixture/冲突，保留双方行为。
- [ ] 不在多个 worktree 同时使用同一个可变 Cargo target。

### 合并前最终闸门（controller）

- [ ] 先 `git merge main`（若 main 前进），解决冲突；确认没有两个同版本 migration；根据需要重编号并更新所有断言/文档。
- [ ] 分支 worktree 干净（实现/测试/文档全部已提交；`.sdd`/临时日志在 worktree 外或已清理、不提交）。
- [ ] 最终树上跑**一次**全量 Rust、一次前端 test、一次 build、fmt check；如遇已知无关 flake，记录并隔离重跑，不修改无关测试。
- [ ] `git merge --no-ff feature/...` 合入 main；通过看板 API 按真实证据逐项验收并完成；**不 push main**。
- [ ] 完成后汇报：实现摘要、测试数量、分支/merge commit、未 push、已知限制、下一步可做任务。

## 3. 这次事故的一句话总结

**耗时不是平台卡死，而是流程把风险放大了：大任务给了单个子 agent、没设时间盒与检查点、没要求小步提交；失败后没有立即从 WIP 恢复；并行分支各自取 migration 版本、共享可变构建目录和复制测试 fixture 又制造了额外合并/验证成本。** 以后按上面的清单执行：小步、限时、聚焦测试、合并前查 migration 号、失败即恢复、最终树只回归一次。

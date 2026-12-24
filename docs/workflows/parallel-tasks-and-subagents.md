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
- [ ] 时间盒：“先尽快实现一小片并提交；XX 分钟内给我一次状态并写明已用分钟；到点未完成则停止扩 scope、提交可保留部分并报告”；阻塞立即报告。到首个检查点没有 commit 时，按 §4.2 立即止损，不继续等。
- [ ] 验证命令仅聚焦测试 + fmt/clippy/typecheck；**明确不要跑全量 Rust 套件**（由 controller 跑），但必须包含“直接受影响的旧测试”，并按 §4.3 做 migration／事件生产者的断言影响面预检；最终必须跑 `cargo clippy --all-targets -- -D warnings`，只跑 `--lib` 不算。
- [ ] 增量提交与报告要求（≤20 行最终回复：状态/commit/测试计数/阻塞/报告路径）。
- [ ] 不得复制庞大 harness；复用/抽取共享 helper。

### 进行中（controller）

- [ ] 从看板 `started_at` 记开始时间，10–15 分钟检查一次 `git log`、`git status`、报告/日志并要求报告写明已用分钟；检查点无 commit 就按 §4.2 要求 ≤2–3 分钟提交，仍不提交则立即终止子 agent／接管原 WIP，不能只再等一轮。20／30／45 分钟硬停点见 §4.2。
- [ ] 子 agent 失败：立刻查 WIP 与残留进程 → 在**原 worktree** 恢复或换实现者；平台错误如实记录；不要空等用户来问。
- [ ] main 前进时：合并前先看 main 变化；合并后检查 migration version 唯一、补共享 fixture/冲突，保留双方行为。
- [ ] 不在多个 worktree 同时使用同一个可变 Cargo target。

### 合并前最终闸门（controller）

- [ ] 先 `git merge main`（若 main 前进），解决冲突；确认没有两个同版本 migration；根据需要重编号并更新所有断言/文档。
- [ ] 分支 worktree 干净（实现/测试/文档全部已提交；`.sdd`/临时日志在 worktree 外或已清理、不提交）。
- [ ] 最终树上跑**一次**全量 Rust、一次前端 test、一次 build、fmt check；开跑前按 §4.4 先看环境／target 生成文件并顺序执行，不把 test 与 build 并发。高负载时从第一次就受控并行与超时；环境超时只隔离复跑失败名单，保留日志，不打印整段 DOM。如遇真实断言失败，修复后按预算重跑。
- [ ] `git merge --no-ff feature/...` 合入 main；通过看板 API 按真实证据逐项验收并完成；**不 push main**。
- [ ] 完成后汇报：实现摘要、测试数量、分支/merge commit、未 push、已知限制、下一步可做任务。

## 3. 这次事故的一句话总结

**耗时不是平台卡死，而是流程把风险放大了：大任务给了单个子 agent、没设时间盒与检查点、没要求小步提交；失败后没有立即从 WIP 恢复；并行分支各自取 migration 版本、共享可变构建目录和复制测试 fixture 又制造了额外合并/验证成本。** 以后按上面的清单执行：小步、限时、聚焦测试、合并前查 migration 号、失败即恢复、最终树只回归一次。

## 4. 0016 复盘（2026-12-20）：硬停点、受影响测试预检与构建缓存

### 4.1 实测时间线（Asia/Shanghai）

0016 从 `12:08:36` 开始到 `13:22:17` 关闭，共 **73 分 41 秒**。虽然已有 §1 的“时间盒、小步提交”规则，仍然发生了与 0010 同类的超时；这次不再把它归为平台或偶发。

| 时间 | 事实 | 判断 |
|---|---|---|
| 12:08:36 | 任务开始 | 没有把开始时间当作强制计时起点。 |
| 12:13 检查点 | `git log` 仍无实现 commit，只有未提交 WIP | 没有立即止损；催了一次后仍继续等待。 |
| 12:33:41 | 第一笔实现提交 `32166c8` | 距开始 **25 分 05 秒**，首个提交过晚，验证了“到点必须提交 WIP”没有执行。 |
| 12:33–12:51 | Review → Important 修复 `12d5017`（12:49:46）→ 复审通过 | 质量循环本身有效；但旧 schema 断言漏更新是提交前就该发现的。 |
| 12:52–13:15 | 最终门禁、旧 0010 测试断言修复 `e3095ba`、Clippy 测试 target 修复、合并 `3bc2739` | 前端全量跑了 3 次；Rust 全量跑了 2 次；Clippy 从 `--lib` 才发现测试 target 的 lint。 |
| 12:58–13:09 | 全新 debug target 编译并运行，撞上 0010 旧断言失败 | 约 11 分钟；受旧测试未预检和缓存重编双重影响。 |
| 13:15–13:19:54 | 旧 release target 缺 `bindgen.rs`，换全新 target 重编并打包 | 约 5 分钟全量重编，是反复出现的构建缓存问题，不是产品代码故障。 |
| 13:19–13:22 | 安装、真实窗口验收、恢复数据、关闭工单 | 约 2 分钟，不是主要成本。 |

**直接根因：**

1. 时间盒只写在 prompt 里，controller 到点没有硬止损；首个检查点无 commit 后还允许继续 20 分钟。
2. 实现者只测新文件，没有跑所有直接受影响的旧测试；migration 新表与新增事件类型分别造成旧 schema 列表和 0010 分支切换测试失败。Reviewer 只读源码没有运行这些测试，不能替代提交前预检。
3. `libsqlite3-sys` 的 `bindgen.rs` 在工作 target 中再次缺失，换新 target 导致 debug 约 11 分钟、release 约 5 分钟的完整重编；具体丢失原因尚未查明，不能用“缓存损坏”一句话当作已解决。
4. 前端首跑没有先看外部重载进程（当时另一个桌面进程长期占约 90% CPU）并与 build 并发，默认 5 秒超时造成多次失败；应先受控并行／超时，并保留 JSON 日志。
5. Clippy 只在实现阶段跑了 `--lib`，只到最终门禁 `--all-targets` 才发现新集成测试中的 lint；最终绿树又被机械修正一次，必须重跑受影响测试。

### 4.2 硬停点（controller 执行，不是建议）

开始从看板的 `started_at` 记录到任务报告；每次状态检查与向用户汇报都写明“已用 X 分钟”。`wait_agent` 返回不等于阶段达标，必须看 clock、`git log`、`git status` 与可验证测试结果。

| 已用时间 | 必须发生的动作 |
|---|---|
| 0 分钟 | 记录开始时间、前缀预算、专用 `CARGO_TARGET_DIR` 与当前 CPU／高负载进程。 |
| 10–15 分钟 | **首个已提交、可独立验证的小片必须存在**。若没有 commit：立即向实现者发“停止扩展，≤2–3 分钟内提交可编译状态并报已用分钟”；若仍不提交，controller 终止该子 agent／接管原 worktree WIP（不新开 worktree 重做）。 |
| 20 分钟 | 核心纵向路径仍未完成 → 缩小范围；不要新增可选测试、架构抽象或文档润色。 |
| 25–30 分钟 | **硬冻结实现**；只允许修失败测试、必要文档与验证。不得开始新特性或宽泛重构。 |
| 45 分钟 | 仍未通过最终自动门禁 → 停手并向用户报告当前绿／红状态、已用分钟、测试日志和具体阻塞；不得静默继续长排查。若此时正在等待已经启动且预计 ≤10 分钟结束的验证，可继续收尾，但必须带预计结束时间汇报。 |
| 60 分钟 | 常规工单的绝对截止：不得仍然“正在做”。没有交付就报告未完成／阻塞与可恢复的 WIP，不把超时藏在“快好了”里。 |

Review 预算：reviewer 结论 ≤10 分钟；一轮针对性修复 ≤10 分钟；delta 复审 ≤5 分钟。第二次复审仍不收敛就由 controller 接管或缩范围，不开启开放式调查轮次。

### 4.3 受影响旧测试预检（实现者完成，controller 抽查）

“聚焦测试”不是“只跑刚写的新测试”。先列出本任务改变了哪些共享契约，再运行所有可能被该变化影响的旧测试文件／测试二进制；仍不跑无关全量。

- **新增／修改 migration：** 在 `apps/desktop/src-tauri/tests` 全局搜索 `sqlite_master`、`sqlite_sequence`、`migration_version`、`migrations.len()`、`vec![1, 2,`、`table_count`、新表名相邻的 schema 列表；更新所有精确表清单、迁移版本／成功标记断言，并直接运行每个受影响测试（或对应测试二进制）。不能只依赖新 schema 测试。
- **新增／修改 Activity 事件生产者：** 搜索 `list_visible_activity_events`、`activity_count`、`events.len()`、`activity_events` 的旧精确计数／完全相等断言；0016 的 checkout 事件会让旧的“只比 commit”断言多一条，必须把 commit 与 change 事件分开断言、保留原“不重不漏”证明，而不是删除精确断言或直接过滤掉所有东西。运行受影响的旧 producer 测试文件。
- **测试文件也是最终 lint 对象：** 完成最后一次测试改动后运行 `cargo fmt --all -- --check` 与 `cargo clippy --all-targets -- -D warnings`。实现报告必须写实际跑的完整命令；只写 `cargo clippy --lib`／`cargo check --lib` 不代表通过。
- Reviewer 的只读审阅也要扫上述硬编码契约的爆炸半径；发现可疑旧断言，应要求/触发受影响测试，而不是等到 controller 全量才发现。

### 4.4 最终门禁一次有效执行（先环境，后命令）

1. 确认最新 main 已合入，worktree 干净，实现者已完成 §4.3 的受影响测试预检与 `--all-targets` Clippy。
2. 开跑前看负载：`Get-Process | Sort-Object CPU -Descending | Select-Object -First 10 Id,ProcessName,CPU`，并结合近期 CPU 采样；不要结束用户进程。全量 test 与 build **顺序执行**，不要并发抢 CPU。
3. 高负载时首次就直接用受控前端命令（不改测试源码阈值）：

   ```powershell
   pnpm --dir apps/desktop exec vitest run --maxWorkers=2 --testTimeout=20000
   ```

   记录触发原因（外部进程名／CPU／默认超时失败的测试名），不要先用默认参数跑两轮再换。把输出写日志，用 JSON 报告只提取通过/失败数、失败文件与首个错误摘要。
4. 判定失败类型：外部负载导致的 `TestTimeoutError` 可以只对失败名单定点复跑；真实 `AssertionError`／编译或 lint 错误必须修代码或测试，再重跑受影响范围。只有代码／测试再次变化或原因不明会改变结论时才重跑全量；最后报告要给出最终“全量通过”的那一次命令与总数。禁止重跑全量来掩盖真实失败。
5. Rust 全量前先按 §4.5 检查 target 完整性；跑失败就保存完整日志，只回传失败测试名与关键断言，不贴整段 Activity/ DOM。
6. 最后再跑 build（`pnpm --dir apps/desktop build`）、安装包与按验收点的一次代表性真实窗口检查。最后的小机械修正（如 Clippy-only 的测试表达式改动）也要重跑直接受影响测试并报告，不能只靠“语义等价”口头判断。

### 4.5 构建缓存：`bindgen.rs` 丢失是未闭环问题，不是正常步骤

**已观察到的事实（0016）：**

- 实现者 target `C:\Users\asd11\AppData\Local\Temp\devdesk-targets\0016` 的 `debug/build/libsqlite3-sys/.../out/bindgen.rs` 在最终全量时缺失；编译报 `couldn't find file ...\out/bindgen.rs`。
- 复用的旧 release target `C:\Users\asd11\AppData\Local\Temp\devdesk-0010-release-target` 在 release 构建时也缺失同类 `out/bindgen.rs`。
- 新建 `...\devdesk-targets\0016-final-fresh`（debug）和 `...\devdesk-targets\0016-release-fresh`（release）可以正常从零编译。这只能证明换 target 可绕过，**没有解释文件为什么消失**。

**复现／处置规则：**

- 每个实现者、controller 全量、release 构建各自使用独立 `CARGO_TARGET_DIR`；不得同时有两个 cargo 进程写同一目录。
- 复用 target 前查看其 `debug\build\libsqlite3-sys-*\out\` 与 `release\build\libsqlite3-sys-*\out\`：如果已有该包构建目录／fingerprint 但关键生成文件（至少 `bindgen.rs`）缺失，按损坏处理，直接换新目录；不要在原目录 `cargo clean` 赌修复，也不要删别人的 target。
- 记录事件：target 路径、profile、缺失文件完整路径、失败命令与耗时、是否并行跑过 cargo、运行哪个 cargo 子命令（test/check/clippy/build）、时间戳。保留坏 target 供诊断，直到查明原因才清理。
- 缺失文件后**不要连续换目录重试两次以上**；若连续出现，停止任务并在报告中列为阻塞，不要让每个任务靠 5–11 分钟全新重编来“顺利交付”。
- **下一个任务开始前必须做最小复现／诊断**（谁删了／没生成 `bindgen.rs`；检查 build-script 输出、fingerprint、是否曾并行 cargo、外部清理／杀软是否介入）。未查清前，这是一个 open 构建可靠性问题，不是可以继续忽略的惯例。相关诊断结论继续补充到本节。

### 4.6 超时后的反馈

- 一旦任一硬停点被突破，马上在任务报告按 §4.1 格式记下实际时间线、已用分钟与最少一个具体纠正动作；不要等用户问“怎么又超时”。
- 汇报只写里程碑、阻塞、已用分钟与结果；不重复贴整段 DOM、全量 diff 或每次小检查。把日志留档，结果引用计数和失败名即可。
- 规则只有在下一次任务中按 §4.2 硬停点执行、§4.3 预检、§4.4 一次门禁和 §4.5 缓存诊断都做出来才算生效；写进文档本身不减少一分钟。

### 4.7 0017 前的 `bindgen.rs` 最小诊断（2026-12-23）

**结论（证据支持的部分）：不是没生成，而是成功编译后被删除。**

- `libsqlite3-sys 0.30.1` 的 bundled build script 在 `build.rs` 中无条件把
  `bindgen_bundled_version.rs` 复制成 `$OUT_DIR/bindgen.rs`；0016 target 的
  `libsqlite3_sys-*.d` 仍引用该缺失路径，`liblibsqlite3_sys-*.rlib` 也已生成。
  所以不是 build script 未生成或 feature 未启用。
- `...\devdesk-targets\0016\debug\build\libsqlite3-sys\5252a6e4c01dcc69\out`
  的 `sqlite3.o`、`libsqlite3.a`、`sqlite3.lib` mtime 都是 12:16，`out` 目录
  mtime 却是 12:58:01；rlib 在 12:16:16 已生成。即先成功复制并编译，随后
  `bindgen.rs` 才从目录里消失。
- 多个旧 target 的缺失时间成串：旧 0010 release 12:57:46，0012 12:57:57，
  0014 12:57:59，0016 12:58:01；0016-final-fresh 12-20 20:17:07；
  0016-release-fresh 12-21 20:09:59；0040 12-21 20:10:01。这些时间与
  `out` 目录 mtime 一致，且相邻目标只间隔数秒，像一次跨 target 的扫描，而不是
  各自构建的编译失败。
- 现在仍健康的 `bindgen.rs`（0047-test、preview-0045-open、0053-qa-debug、
  open-fresh 等）**mtime 全是 `2006-07-24 09:21:28`**，`CreationTime` 才是
  实际构建时间。原因是 `std::fs::copy` 复制了 crate 源文件的时间戳。这使它们
  成为“按文件年龄清理”工具的特殊目标；这是目前最强的线索，但**还不是已锁定
  的根因**。

**已排除或未发现证据的方向：**

- 检查 DSH 会话工具日志的 `12:57:30–12:58:10`、`20:16:50–20:17:20`、
  `20:09:40–20:10:10` 三个窗口：没有 `bindgen.rs` 删除命令；全量工具调用中也
  没有 `Remove-Item`/`robocopy` 清理这些 target 的记录。触发时点的命令分别是
  前端测试、Chrome 概念图和稍后启动的 Cargo；均未操作 target。
- 没有 `.cargo/config.toml`，`RUSTC_WRAPPER` 为空；没有 cargo/rustc 常驻进程。
  12:56:10 的进程快照只见 node（当时的 Cargo 全量尚未在 12:58:03 启动），未见
  并发 Cargo 改写该 target。不能把并发 Cargo 当作已证实原因。
- Windows Defender 的检测历史没有 `bindgen.rs`/`devdesk-targets`，受控文件夹
  访问未启用；没有匹配的计划任务；任务计划程序 Operational 日志未启用，无法
  查看历史任务触发器。Storage Sense/磁盘清理在对应时刻的 System/Application
  日志中也无可归因记录。
- **本次没有在受控条件下再次复现删除**；以上是事后取证，不能由此确定具体清理
  程序。保留所有旧 target，不能删除现场。

**对 0017 的临时措施：**

- 不要把 `%TEMP%\devdesk-targets` 下的旧 target 当作干净缓存复用；首次建立
  0017 target 时先用 **不在 `%TEMP%` 下的独立目录**（F: 有余量），并记录
  构建前后的 `ls`/mtime；不要为验证而清空共享目录。
- 若复用缓存，构建前检查 `out/bindgen.rs`，构建后和最终门禁前再核对一次。
  若再次丢失，保留现场并尽快用文件系统监视/句柄工具抓取删除者——根因仍未闭环，
  不能把“换 target”写成已解决。

**2026-12-24 `start-dev.cmd` 再次复现与处理：**

- 用户在 23:15 左右双击 `start-dev.cmd` 启动失败：`%TEMP%\devdesk-targets\open-fresh\release\build\libsqlite3-sys\<hash>\out` 下有 `sqlite3.lib`/`sqlite3.o` 和 `run/`，但两个正在编译的 hash 目录都缺 `bindgen.rs`，Cargo 没有重跑 build script，报 `couldn't find file ...\out\bindgen.rs`。
- 该 target 在 `%TEMP%` 下，且 `bindgen.rs` 由 `std::fs::copy` 生成时继承源文件的 2006 年 mtime；这与 §4.7 的“临时文件清理”线索吻合，但仍没有抓到具体清理程序，根因仍记为未闭环。坏的 `open-fresh` target 保留未清理。
- `start-dev.cmd` 现在通过 `tools/start-dev-target.ps1` 选择 `%LOCALAPPDATA%\DevDesk\cargo-target` 下的持久 release target（默认 `dev-release`，状态写入 `active-target.txt`）；复用前逐个检查有 `run/` 或编译产物的 `release\build\libsqlite3-sys\<hash>\out`，只要有一处缺 `bindgen.rs` 就保留旧目录，并把本次启动切到新的 `dev-release-<timestamp>`；没有构建目录或 bindgen 正常时继续复用。首次/轮换后的启动会全量重编，属于缓存失效后的恢复成本，不再需要手动删 target 或反复重跑。`tools/start-dev-cleanup.ps1` 的默认 target 也改为读取该指针。

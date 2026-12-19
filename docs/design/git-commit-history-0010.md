# Git 提交历史回填与新提交 Activity（0010）

0010 把本地 Git 的只读 commit 历史接入现有 Git Source 刷新与 `/activity` 时间线：首次成功采集一个 Git ProjectPath 的提交历史时，仅导入有界的最近 committer 时间窗口，并明确标记为 Historical Backfill；后续扫描用持久化的每 ProjectPath 观测游标和 Git 可达性识别新提交，不重复、不伪造活动。依据：[ADR-0021](../../DevDesk_Documentation/adr/0021-git-history-backfill-uses-committer-time.md)、[ADR-0008](../../DevDesk_Documentation/adr/0008-evidence-backed-activity.md)、[ADR-0019](../../DevDesk_Documentation/adr/0019-source-instance-and-sync-ownership.md)、[COLLECTOR_SPEC](../../DevDesk_Documentation/architecture/COLLECTOR_SPEC.md) 与 [DATA_MODEL §2.9](../../DevDesk_Documentation/architecture/DATA_MODEL.md)。

## 1. 范围与边界

交付：

- 只读本地 Git collector（`src-tauri/src/git_commit_history.rs`）：只读 `for-each-ref` 与 `log`，解析 `%H`、`%ct`、`%s`，标准化成最多 200 条的初始回填或增量新提交列表；不写数据库、不依赖 UI。
- 持久化 repository（`src-tauri/src/git_commit_repository.rs`）与应用编排（`sources::record_git_path_refresh`）：每个 ProjectPath 的游标、固定基线排除 tips、`GIT_COMMIT_CREATED` ActivityEvent、Source SyncRecord 与 coverage 在同一个短 `BEGIN IMMEDIATE` 事务提交或回滚。
- 新加法 migration `0012_git_commit_history.sql`（SQLx version 12），现有 migration 均未修改。合并期间并发完成的 0029 已占用 SQLx version 11（`0011_github_issues.sql`），因此 0010 的迁移在集成时从 0011 顺延为 0012，GitHub Issue 迁移与表保持不变。
- 现有 Git Source 手动手动刷新（`refresh_source("git")`）、Project 手动刷新（`refresh_project`）与扫描中已验证的 Git ProjectPath（`scan_directory`）都经由同一个 `record_git_path_refresh` 界面进入提交历史采集；没有新增 Tauri command、`DesktopApi` 方法、后台调度器或网络调用。
- Activity UI 的聚焦映射：`GIT` + `GIT_COMMIT_CREATED` 显示已存储的提交主题与校验后完整 OID 的前 8 位；沿用现有 `is_backfilled`“历史回填”徽标、说明、独立的 committer 发生时间与确认时间、本地日期桶与只读页面。

明确不做：分支／工作区变化事件（0015／0016）、GitHub 事件回填、TaskLink、通知、AI 摘要／评分、修改 Task 生产者、远程 fetch、自动调度、Settings 新配置或远端同步。`git log` 只读取 committer 时间、主题与完整 OID；不读取／保存 commit body、author 身份或 author 邮箱。

## 2. 内部常量与首次回填边界

常量位于 `git_commit_history.rs`，不在 Settings 暴露为可编辑配置：

| 常量 | 值 | 含义 |
|---|---:|---|
| `GIT_HISTORY_BACKFILL_WINDOW_DAYS` | `30` 天 | 初始回填的时间窗口 |
| `GIT_HISTORY_BACKFILL_WINDOW_MS` | `2_592_000_000` ms | `30 × 24 × 60 × 60 × 1000` |
| `GIT_HISTORY_BACKFILL_MAX_COMMITS` | `200` 条 | 初始回填最多导入的提交数 |
| `GIT_COMMIT_TITLE_MAX_CHARS` | `200` 个 Unicode scalar | 存储主题的安全上限（超长以 `…` 截断） |
| `GIT_HISTORY_MAX_BASELINE_ANCHORS` | `256` 个引用 tips | 防止基线排除参数无界增长的上限 |

首次成功采集的规则：

1. 可导入范围是**当前已验证 HEAD 可达的本地提交**，不含其他分支／tag／remote 的不可达提交（其他本地分支 tips 只作为排除基线，见下）。
2. 取 Git 默认 `git log`（新→旧）的前 200 条 HEAD 可达提交；再由应用过滤出 `committer_at >= cutoff` 的提交，其中 `cutoff = now.saturating_sub(30 天)` 为**闭区间下界**（等于 cutoff 的提交包含）。因此实际导入既不超过 200 条，也全部位于窗口下界之后。
3. 窗口**没有上界**：committer 时间戳在未来（时钟偏差）的提交仍以其原 committer 时间导入，不夹到 `now`；窗口只排除更老的历史。`collected_at` 始终是 DevDesk 首次导入该路径的 `now`，不参与过滤。
4. 被条数或窗口排除的旧提交不产生事件。`unreachable` 的旧分支／tag 历史也不在初始导入中。首次观察只回填这些真实提交，不为 Project 确认、扫描、无变化刷新或“首次导入”本身生成活动。
5. 初始回填的每条事件 `is_backfilled=1`、`time_source='git_committer'`；`occurred_at` 取 commit 的 committer 时间（`%ct` 的 UTC epoch 秒转为毫秒），绝不取 author 时间。author 时间更新／更旧、不同时区偏移与 committer 时间不同时，仍只用 committer epoch。
6. 初始为空（unborn HEAD，例如刚 `git init` 未提交）也是成功基线：写入 `last_observed_head_oid=NULL` 的游标、`backfill_completed_at=now`、无事件；之后第一次出现的 root commit 是基线之后观察到的新提交，`is_backfilled=0`，不会因时间偏早而丢失。
7. 初始基线同时固定保存当时所有本地分支 tips（`refs/heads` 的对象 OID）与当前 HEAD（若 detached HEAD 不在分支 tips 中）到 `project_path_git_commit_baseline_anchors`。它们只用于后续排除已存在历史，不会作为事件导入。基线最多保存 256 个 tips；超过时该路径提交采集失败并给出固定原因，不建立不完整基线。基线只读 `refs/heads`，不枚举 tag／remote refs。

## 3. 持久化模型：cursor、baseline anchors、事件去重

`0012_git_commit_history.sql` 只新增两张表，旧表与旧行不变：

```sql
project_path_git_commit_cursors (
    project_path_id TEXT PRIMARY KEY REFERENCES project_paths(id) ON DELETE RESTRICT,
    last_observed_head_oid TEXT,              -- NULL = 已成功观察到的 unborn HEAD
    backfill_completed_at INTEGER NOT NULL,   -- 第一次成功建立基线的 now
    last_success_at INTEGER NOT NULL,         -- 最近一次成功确认该路径历史的 now
    generation INTEGER NOT NULL DEFAULT 1 CHECK (generation >= 1),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    CHECK (OID NULL 或 40/64 位小写 hex),
    CHECK (时间戳 >= 0)
);

project_path_git_commit_baseline_anchors (
    project_path_id TEXT NOT NULL REFERENCES project_paths(id) ON DELETE RESTRICT,
    anchor_oid TEXT NOT NULL CHECK (OID 为 40/64 位小写 hex),
    PRIMARY KEY (project_path_id, anchor_oid)
);
```

- 游标是**每个 ProjectPath** 的状态，不是全局时间水位；主键和外键都指向 `project_paths.id`，并先用 `PRAGMA foreign_key_list`／删除拒绝测试确认 `ON DELETE RESTRICT`。ProjectPath 软移除、路径不可访问都不删除该行、anchors 或历史事件。
- `last_observed_head_oid` 是最近一次**已提交成功的扫描所见 HEAD**（来自同一轮 `observe_worktree` 的已验证快照）；`NULL` 明确表示观察到 unborn HEAD。`backfill_completed_at` 只有首次成功采集写入，之后不变；`last_success_at`、`updated_at` 与 `generation` 在每次成功路径采集后推进（即使没有新提交）；`generation` 用于乐观并发检查。
- `generation` 检查：读取游标并执行只读 Git 采集后，在 `BEGIN IMMEDIATE` 事务内重新比较期望 generation；若另一轮刷新先提交改变了它，本轮该路径不写事件／游标，coverage 标为未刷新并给出 `git-history-conflict`。失败回滚不消耗 generation。
- **dedupe key**：`git_commit:<project_id>:<commit_oid>`，使用现有 `idx_activity_events_dedupe_key` 唯一索引；写入用 `INSERT ... ON CONFLICT(dedupe_key) DO NOTHING`，已存在行（包括首次回填的 `occurred_at`、`collected_at`、`is_backfilled`）永不被改写。
- **归因**：`project_id` 是引发本次观察的 ProjectPath 所属 Project；一个 Project 的主 worktree 与 linked worktree 共享同一 `(project_id, oid)` 键，所以同一 Project 内只产生一条事件（即使两个 ProjectPath 都观察到同一提交）。明确共享同一根到两个 Project 时，两边各有独立 ProjectPath 游标，事件键包含 Project，故在两个 Project 下各产生一条归因事件；不因相同 OID／remote 自动合并 Project。ProjectPath 保留 `ON DELETE RESTRICT` 历史引用。

### 3.1 增量扫描与可达性策略

游标存在且有 `last_observed_head_oid` 时：

1. 当前验证 HEAD 与上次相同（或当前 unborn）→ 不执行会改变结果的扫描；仍成功推进 `last_success_at`／`generation`。
2. 否则只读 `git log -z --reverse --format=%H%x09%ct%x09%s <head> ^<last_observed_head_oid> ^<baseline_anchor>... --`。输出是当前 HEAD 可达、**但并不从上次 HEAD 或任何固定基线 tip 可达**的提交；没有 `--since` 时间过滤，所以新增提交即使 committer 时间很旧或未来也会被发现。`--reverse` 使该增量命令按旧→新输出；事件最终由 Activity 查询按 `occurred_at` 排序。
3. 每个候选生成本次的一批事件，`is_backfilled=0`、`occurred_at=该 commit committer 时间`、`collected_at=本轮 now`、`time_source='git_committer'`；整批与游标推进同事务提交，并受 dedupe 唯一索引保底。
4. 成功后 `last_observed_head_oid=当前 HEAD`，`last_success_at=now`、`updated_at=now`、`generation+1`；基线 anchors 从不追加／改写。

策略含义与边界：

- **追加提交**：上次 HEAD 之后的每个实际提交（直到受输出大小／超时上限限制）各产生一条非回填事件；没有提交时无事件。
- **分支切换**：切换到先前已存在分支时，该分支在基线时已可达的历史由 baseline anchor 排除，不把旧历史批量导入；从基线后新建的提交会被发现。全新分支指向从未在任何已观察 tip 中出现过的旧 orphan 提交时，它会作为基线后新观察到的真实提交产生非回填事件（不声称它刚创建；发生时间仍为 committer 时间）。
- **merge**：merge commit 与其带入 HEAD 的新侧支提交被逐条发现；已在同一 Project 通过其他路径记录的 OID 由 dedupe 跳过，merge 自身只记录一次。
- **rewrite / reset / rebase**：新的 commit OID 只产生一次非回填事件；旧 OID 与旧事件保留。回到先前观察过的 OID 时 dedupe 跳过；向前回到旧分支时已记录 OID 不重复。
- **unborn → root**：空基线后第一次提交没有 baseline anchor 排除它，作为非回填事件导入。
- **路径不可用／软移除**：验证失败或 ProjectPath 不再处于活跃集合时，不运行历史采集、不推进该路径游标／generation、不删除旧事件或 anchors。错误只作为该路径 coverage 的未刷新原因，不伪装成功。

## 4. 事件字段

每条 `GIT_COMMIT_CREATED` 行：

| 字段 | 值 |
|---|---|
| `id` | 新 UUID v4 |
| `project_id` | 当前引发采集的 Project UUID（永不为空） |
| `source_type` | `'GIT'` |
| `source_id` | 完整小写提交 OID：SHA-1 40 位 hex 或 SHA-256 64 位 hex；采集参数与 DB CHECK 双重校验，缩写／非 hex 拒绝 |
| `event_type` | `'GIT_COMMIT_CREATED'` |
| `title` | 仅由 `%s`（commit subject）规范化的单行安全文本；见下 |
| `description` | `NULL`（不保存 body／author 信息，不编造摘要） |
| `payload_json` | `NULL`（不重复 OID，不存原始输出） |
| `occurred_at` | committer 时间 `%ct` 的 UTC Unix 毫秒；不是 author 时间，不夹到 `collected_at` |
| `collected_at` | 该事件首次导入／首次观察时的注入 `now`；无变化扫描不更新既有事件 |
| `time_source` | `'git_committer'` |
| `is_backfilled` | 初始有界回填为 `1`；基线后新增为 `0` |
| `dedupe_key` | `git_commit:<project_id>:<oid>`，非空唯一 |

主题规范化（`sanitize_commit_title`）：把 Unicode 空白、C0/C1 控制字符、零宽／双向格式控制字符折叠为单个 ASCII 空格并 trim；保留普通文本（含中文与 HTML 字符，React 按文本转义）；最长 200 个 Unicode scalar，超出保留前 199 个并追加 `…`。空或全控制字符主题存储为非空占位 `（无提交主题）`，因此满足 `activity_events.title CHECK length(trim(title)) > 0` 且不崩溃、不泄露 body。`%s` 原始字节允许包含 tab、换行与控制字符；只有 NUL 是记录分隔符。

## 5. 解析器与只读 Git

### 5.1 解析器

新增读取仍通过 `git.rs` 的同一安全命令构造器：参数数组（无 shell）、`--no-optional-locks --no-pager`、禁用 fsmonitor／untracked cache／auto-gc／maintenance、`GIT_OPTIONAL_LOCKS=0`、`GIT_TERMINAL_PROMPT=0`、`GIT_PAGER=cat`、`LC_ALL=C`、stdin null、15 秒总超时。**输出上限是真正的流式上限（0010 评审整改 I-1）：** `run_git_bytes_with_limit` 同时读取 stdout/stderr，每个管道用固定 8 KiB chunk 增量读取、各自最多保留 `MAX_GIT_OUTPUT_BYTES = 16 MiB`；某个 reader 看到下一 chunk 会使该流超过 16 MiB 时**不复制该 chunk**，立即关闭 reader、kill 子进程并 `wait` 回收后返回既有结构化 `TooLarge`（`git-output-too-large`）；15 秒超时也同样 kill 并回收子进程后返回既有 `git-timeout`。读取不是 `Command::output()` 的全量缓冲后再检查，因此不会先把任意大的输出读入内存。实际峰值保留量最多是两个流各自 16 MiB（合计约 32 MiB）加上两个固定 8 KiB 临时 chunk 与少量 Vec／管道开销；持续输出超过上限时会在读取约 16 MiB+一个 chunk 后终止。新增 `run_git_safe` 只是保留原始 stdout 字节给 NUL 解析器；既有 observer 也走同一流式 runner，并仍使用原来的 lossy UTF-8 包装，行为不变。

新增命令只有只读 Git：

```text
git ... for-each-ref --format=%(objectname) refs/heads
git ... log -z --no-show-signature --no-color --format=%H%x09%ct%x09%s -n 200 <validated-head> --
git ... log -z --no-show-signature --no-color --format=%H%x09%ct%x09%s --reverse <validated-head> ^<previous-observed-head> ^<baseline-anchor>... --
```

不调用 fetch／pull／ls-remote／remote HTTP；不执行任何写入 ref、index、worktree、objects 或配置的 Git 命令。解析使用 `-z` 的 NUL 记录分隔，每条记录只按前两个 TAB 分字段，**主题是最后一个字段的剩余全部字节**，可含 TAB、换行、`\x07` 等控制字节；缺字段、非 40/64 位 hex OID、非法／溢出 committer 秒数、缺少末尾 NUL 或出现内部空记录时会整批失败（`git-history-unreadable`），不把部分输出当成功。非 UTF-8 主题由 `from_utf8_lossy` 安全替换后规范化；提交 OID 与时间严格 ASCII 解析。SHA-1 与 SHA-256 仓库均被集成测试真实构造验证。

`git_commit_history.rs` 单元测试覆盖：NUL 多条记录、tab／换行／控制字节与空主题、SHA-1/SHA-256、负 epoch、缺字段／截断／非 hex／溢出整批拒绝、主题规范化与长文本截断。集成测试另建真实 SHA-256 仓库和特殊提交消息。

### 5.2 只读证明

`tests/git_commit_history.rs::commit_history_refresh_leaves_worktree_index_refs_remotes_and_objects_byte_identical` 在带远程配置、已暂存文件、已修改跟踪文件与未跟踪文件的脏工作树上，于首次采集和后续无变化采集前后，对工作树＋完整 `.git` 每个普通文件做 SHA-256 指纹，并比较 `git show-ref`：字节完全一致、refs 完全一致、事件数不变。既有 0003–0005 的只读指纹测试仍保留。

## 6. Git Source 集成与批次原子性

调用链：`refresh_source("git")` / `refresh_project` / `scan_directory` → 既有 `validate_confirmed_path`（只读观察并各自持久化 snapshot／availability；`PathValidationOutcome` 把已验证快照的 HEAD OID 带入记录）→ 共享 `record_git_path_refresh(records, now)`。

`record_git_path_refresh` 的步骤：

1. 对每条验证成功的记录读取其 cursor/anchors（不在事务内做 Git I/O），调用只读 collector 读取初始或增量候选。
2. 开始一个短 `BEGIN IMMEDIATE` 事务；按原顺序处理每条路径：先比较 generation；成功则参数化插入该批所有事件（dedupe no-op 保留旧行），首次建立基线时插入锚点，再插入或更新 cursor（`last_observed_head_oid`、`last_success_at`、`generation`）。
3. 同一事务用 `SourceRepository::insert_sync_in` 写 Git Source 的 SyncRecord 及全部 coverage；全部路径成功 → `SUCCEEDED`，全部未刷新 → `FAILED`，混合 → `PARTIAL`；成功路径 coverage `refreshed=1, confirmed_at=now`，失败路径 `refreshed=0, confirmed_at=NULL` 并带固定 reason（验证问题、collector 失败或冲突）。事务提交后调用者再读取 SourceView。
4. 任何 SQL 错误（含活动事件、cursor、anchors、SyncRecord 或 coverage 插入失败）使事务整体回滚并返回 `ProjectError`（`database-error`），不写成功 SyncRecord／coverage，游标不前进。
5. 只读 Git 采集在某路径失败（例如验证后仓库变成不可读、输出格式错误、基线引用过多）不会静默记为成功：该路径 coverage 未刷新并带原因，其余路径可以成功（`PARTIAL`／`FAILED`），该路径无事件、无游标推进。验证失败同样不采集。

**原子性边界（诚实声明）**：既有 `validate_confirmed_path` 在进入上述事务前就已分别提交 ProjectPath 可用性与 Git snapshot；本切片不把 snapshot／availability 与提交事件／cursor 宣称为一个事务。提交事件批次、该批 cursor／anchors、Source SyncRecord 与覆盖确认在同一事务中原子提交或回滚；回滚不会撤销之前已经完成的只读 snapshot 更新。Source health 仍由刷新开始时的健康检查按原 0011 语义更新（成功健康检查可先于批次失败）；失败批次不会产生新的成功确认时间，鲜度保持原有确认。

并发：`BEGIN IMMEDIATE` 与 cursor 的 `generation` 乐观检查避免两个并发刷新在旧读上重复提交或倒退游标；冲突路径按未刷新报告，重试可成功。

## 7. Activity UI

- `/activity` 仍通过现有 `list_activity_events` + `list_projects` 只读读取，无新 IPC、无写按钮、无 SQLite 直访。
- `activityFormat.ts::describeActivityEvent` 只对 `sourceType === 'GIT' && eventType === 'GIT_COMMIT_CREATED'` 做聚焦映射：headline 为 `提交「<stored title>」`（空存储标题降级为 `提交「（无标题）」`），detail 为 `提交哈希 <short>`，其中 `<short>` 是 `sourceId` 仅当为合法 40／64 位 hex 时的**前 8 位小写**；不合法 `sourceId` 时 detail 为 `null`，不伪造短哈希。`payload_json` 与 `description` 可显示存储 description，但 payload 永不原样展示，也不从 payload 猜语义。
- 其它 `GIT` 事件类型与 `GITHUB`／`AGENT`／`SYSTEM`／未来来源仍沿用“只显示存储标题”的通用降级；Task 映射、畸形 payload、未知发生时间规则不变。
- 卡片复用现有 `StatusBadge`：`isBackfilled` 显示“历史回填”及说明“发生时间来自来源提供的历史记录，不代表 DevDesk 刚刚观察到它；DevDesk 确认时间见下方。”；真实新增提交不显示该徽标。`occurredAt` 与 `collectedAt` 始终分列显示，`occurredAt` 是 committer 时间，`collectedAt` 是导入／确认时间；时间来源 `git_committer` 原样显示；Project 名称来自真实 Project 列表（归档／缺失／null 语义不变）。日期分桶仍按 `occurredAt` 的本机日历日期，所以历史回填按历史日期落入对应范围，而不是“今天／刚刚”。
- 没有新增颜色／tokens／依赖／远程资源；不需要新的 CSS。真实 Tauri／WebView2 与 500px 窗口走查仍由控制器合并后执行。

## 8. 测试

### 8.1 新增与更新

- `apps/desktop/src-tauri/tests/git_commit_history.rs`（**18** 个集成测试，全部使用 `tempfile` 合成仓库与注入 `now`）：
  1. 首次刷新只导入窗口内 HEAD 可达提交；下界闭区间边界（恰为 cutoff 导入、早 1 秒排除）、author vs committer 时间、时区偏移、`occurred_at`/`collected_at`/`time_source`/`is_backfilled`/title/dedupe 等字段，确认本身不产生事件；
  2. 205 条快速导入的真实线性历史 + 旧 unreachable orphan 分支：只导入最新 200 条；最老 5 条虽在窗口也因条数排除；unreachable 不导入；基线 anchors 固定；
  3. 无新提交的重复刷新零新事件、既有行逐字段不变、只推进 coverage confirmation／`last_success_at`／generation；
  4. 基线后两个新提交的 committer 时间分别在原 30 天窗口之外（早于 cutoff、未来）、author 时间相反且带偏移：通过可达性识别、非回填、只出现一次；再刷新无重复；
  5. 初始 unborn：成功空基线与 cursor NULL，重刷确认；之后 root commit 是非回填且 committer 时间早也保留；
  6. 路径不可用（目录移走）与 soft remove：事件／cursor／anchors 原样保留，不推进；恢复后确认推进；移除后不再计入 Git scope 或创建新同步；
  7. 注入 `activity_events` INSERT 触发器在批次第二条失败：整批事件（含已插入第一条）、cursor、anchors、SyncRecord、coverage 全部为 0；移除触发器后重试得到完整回填；后续新增提交在事件插入处失败也回滚 cursor/事件/同步，再重试成功且精确一次；
  8. cursor 插入失败回滚事件／anchors／SyncRecord，再重试成功；
  9. SyncRecord 插入失败回滚事件／cursor／anchors／coverage，再重试成功；
  10. 两路径一优一坏（验证曾成功后仓库在采集前变不可读）：坏路径 coverage 未刷新带原因，好路径已提交事件与 cursor，批次 `PARTIAL`；
  11. 脏工作树、index、refs、remote 配置与 objects 全文件指纹前后逐字节相同；
  12. 真实 SHA-256 仓库 + 空主题／含 tab／换行／控制字节／body 主题／260 字符长主题：全 64 位 OID、安全标题、不泄露 body、committer 时间正确；
  13. 共享根到两个 Projects 各自归因事件；同一 Project 的主 worktree + linked worktree 及合并后同 Project+OID 不重复；merge 带入的提交逐条记录；
  14. v10 旧库升级到最新 v12（依次应用 0029 的 v11 `0011_github_issues.sql` 与 0010 的 v12 `0012_git_commit_history.sql`）保留 probes、Project／Path／Snapshot、Source SyncRecord／Coverage、legacy ActivityEvent，当前版本 12／12 个成功 migration，重开后仍保留且 Git 历史新表为空；
  15. schema：完整表集合（仅新增两张表）、cursor／anchor 列、CHECK 拒绝非法 OID／generation／负时间、复合主键、RESTRICT FK 阻止删除路径；
  16. 分支切换到基线时已存在的 legacy 分支不导入其旧提交（anchor 排除），该分支上的新提交被发现为一次非回填事件；`reset --hard` 后重写的替代提交产生新事件一次、被替换提交事件保留，再切回 main／rewritten tip 不重复／不丢失。
  17. 基线 anchor 精确边界：256 个不同本地分支 tips 接受并产生 200 条有界回填／256 anchors；257 个 tips 的路径 fail-closed（`git-history-boundary-too-large`，无事件／无 cursor／无 anchors，coverage 未刷新且 reason 如实）；删掉一个分支回到 256 tips 后重试成功。
  18. 对 `source_sync_coverage` 的 INSERT 注入 ABORT 触发器：虽然 SyncRecord 已先插入，仍与事件／cursor／anchors／SyncRecord 全部回滚为 0，无成功确认；移除触发器后重试一次成功。
- 新增 `git_commit_history.rs` 的 3 个 parser／sanitizer 单元测试；评审整改新增 `git.rs` 的 2 个流式输出单元测试（小限制 bounded reader 只拉取一个固定 chunk 即拒绝、不消费整条流；真实 Git 大主题输出在小限制下被终止并返回 `TooLarge`）与 `git_commit_repository.rs` 的 1 个 stale-generation／重试单元测试（在 `BEGIN IMMEDIATE` 中用旧 `expected_generation=None` 计划复现冲突：不写事件／anchors／generation，重新读取 generation 后的计划成功应用一次）；lib 单元测试当前 **24** 个。
- `activityFormat.test.ts`：GIT commit 聚焦映射（SHA-1/SHA-256 短哈希、8 位）、非法 `sourceId` 不编造哈希、空标题降级、其他来源与其他 Git 事件类型仍为通用标题、payload 不参与 Git 语义。
- `Activity.test.tsx`：新增 Git commit 时间线用例：Today 仅显示新提交，切换到本周按 committer `occurredAt` 本地日期落 2026-12-16／15／14 三桶；历史回填新/旧标记、说明、发生与确认时间分列、`git_committer`、SHA-256 64 位 OID、缺失 Project 不隐藏、无写 API／无重复；并更新既有通用来源夹具对 GIT_COMMIT_CREATED 的新映射期望。
- 既有测试只做如实更新：所有当前 migration 版本／数量／版本列表断言 10→11；完整表集合加入两个新表；旧 `projects.rs`“观察／确认不产生 ActivityEvent”断言更新为“未确认扫描 0 事件；确认后的 Git Source 刷新只为两个真实提交各产生一条历史回填，无 Task／伪造确认事件”；`database.rs`/`diagnostics.rs` 的日志 context 版本与 JSON 契约 11。没有删除有意义的断言或放宽可见性／安全边界。

### 8.2 命令与结果（本 worktree，2026-12-19）

环境：`CARGO_TARGET_DIR=C:\Users\asd11\AppData\Local\Temp\devdesk-sdd-0002\cargo-target-0002`、`CARGO_PROFILE_DEV_DEBUG=0`；Node 24.17.0、pnpm 10.34.9。测试运行因共享 target 的被中断并发构建遗留损坏清理了 `libsqlite3-sys` 包缓存，之后使用保守并发。
 
| 命令 | 结果 |
|---|---|
| `pnpm --dir apps/desktop exec vitest run --maxWorkers=2` | **16 个文件、233 个测试通过**（含 `activityFormat` 11、`Activity` 15；早期无并发限制的全套件曾有两个无关页面用例在慢环境等待超时，串行重跑与随后有界并发全套件均通过） |
| `TZ=America/New_York pnpm --dir apps/desktop exec vitest run src/activityFormat.test.ts src/activityModel.test.ts src/Activity.test.tsx --maxWorkers=1` | **3 个文件、42 个测试通过**（另一个本地时区下日期分桶／标题不变） |
| `cargo test -j 2 --manifest-path apps/desktop/src-tauri/Cargo.toml -- --test-threads=2` | **226 个 Rust 测试通过**（lib 24 + 集成 202；其中 `git_commit_history` 18、`database` 6、`diagnostics` 6、`projects` 14、`sources` 10、`tasks` 39 等） |
| `pnpm --dir apps/desktop build` | 通过（`tsc --noEmit` + Vite；2273 modules，`index-C1WgcoLa.js` 436.92 kB / gzip 126.75 kB，`index-BLq12eBj.css` 66.32 kB / gzip 10.51 kB） |
| `cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml -- --check` | 通过 |
| `cargo clippy -j 2 --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings` | 通过 |

未启动真实 Tauri／WebView2（控制器约束；真实窗口与 500px 走查由控制器合并后执行）。未使用真实 AppData、网络或真实 Project。

评审整改（2026-12-19 晚）补记：I-1 改为真正的流式输出上限并加 bounded-reader／真实大输出早期终止测试；M-1 修正 README 计数；M-2 增加字面 dedupe key、256/257 anchor 边界、coverage 插入失败回滚、stale-generation＋重试覆盖；M-3 明确常规 GC/reflog 过期风险与 fail-closed 行为。新增测试与实现一并运行通过（结果见上表）。

### 8.3 TDD 红 → 绿

- 先写 `first_refresh_backfills_only_in_window_commits_with_committer_time_and_explicit_markers`（真实临时仓库 + 现有 `refresh_source` 公共路径），运行 `cargo test --test git_commit_history first_refresh... -- --exact`：编译成功，测试红灯 `assertion left: 0, right: 3`（尚无 producer；确认不产生事件，现有刷新只写 Source 记录）。随后实现 migration、collector、repository、source 事务编排后同一测试转绿。其余集成测试在实现后逐项扩展并全部通过（见 §8.2）。
- Rust parser／sanitizer 与 UI 新测试是在对应实现同批写入的，**未单独观察到它们的红灯**；明确观察到的新行为红→绿是上面的真实仓库首次回填集成测试。前端 `activityFormat.test.ts` 与 `Activity.test.tsx` 在映射实现后首次聚焦运行共 26 个测试通过；后续整套件验证未出现新增断言失败。
- 评审整改新增的 bounded-reader／真实 Git 大输出提前终止、256 anchor 边界、coverage 触发器回滚及 stale-generation 单元测试均在同批修复和测试后直接运行通过，未单独制造并记录红灯。

## 9. 文件变更

新增：

- `apps/desktop/src-tauri/migrations/0012_git_commit_history.sql`
- `apps/desktop/src-tauri/src/git_commit_history.rs`
- `apps/desktop/src-tauri/src/git_commit_repository.rs`
- `apps/desktop/src-tauri/tests/git_commit_history.rs`
- `docs/design/git-commit-history-0010.md`

修改（实现）：

- `apps/desktop/src-tauri/src/lib.rs`：注册两个新模块（无新 IPC command）。
- `apps/desktop/src-tauri/src/git.rs`：抽出同一安全命令构造器，增加保留原始字节的 `run_git_safe` / `RawGitOutput`；既有 observer 改用 lossy 包装保持原行为。
- `apps/desktop/src-tauri/src/projects.rs`：`PathValidationOutcome`／`GitPathRefreshRecord` 带入已验证快照 HEAD；三处既有调用传 `observed_head_oid`。
- `apps/desktop/src-tauri/src/sources.rs`：`record_git_path_refresh` 读取 cursor、调用 collector、在单事务中持久化事件／游标／anchors／SyncRecord＋coverage；保留所有既有来源健康、TTL 与错误结构。
- `apps/desktop/src/pages/activityFormat.ts`：GIT_COMMIT_CREATED 聚焦映射与短哈希校验。
- `apps/desktop/src/activityFormat.test.ts`、`apps/desktop/src/Activity.test.tsx`：新增／更新 UI 测试。
- 既有 Rust 测试的迁移版本／表集合／日志 context／旧 Project 事件期望更新：`database.rs`、`diagnostics.rs`、`github_pull_requests.rs`、`github_repos.rs`、`projects.rs`、`project_path_lifecycle.rs`、`project_repo_associations.rs`、`tasks.rs`。
- 文档：`apps/desktop/README.md`、`docs/design/task-activity-timeline-0009.md`、`docs/design/sources-0011.md`、`docs/design/ui-foundation.md` 的 0010 后记／接口状态。

未修改：任何既有 migration、Task 服务／事件生产者、Activity 可见性查询、PRD／ADR、`issues/`、`issues/README.md`、`board.html`、任务状态；不推送、不合并、不启动真实应用或共享 AppData、不触碰真实 Project。

## 10. 自审与已知限制

- 回填有界：30 天闭下界 + 最多 200 条；实际导入集合先经 `%ct` 下界过滤，不含更老或初始不可达提交；空基线／unborn 也成功且不伪造事件。
- committer 时间始终由 `%ct`（UTC epoch）转换；author 时间、作者邮箱、body 从未读取或存储；未来／过去异常 committer 时间分别由初始窗口测试与增量可达性测试验证。
- 回填、新增、无变化重刷、不可用／soft-remove、共享根、linked worktree、分支切换／merge／rewrite 均有对应代码路径与真实临时仓库覆盖；异常写入用触发器注入验证整批原子回滚与重试精确性。并发代际冲突分支有实现与固定 coverage 原因，但未单独构造并发测试（见已知限制）。
- 只读由统一 safe Git builder、原始 reader、全文件指纹测试证明；没有新增网络调用或外部写入。
- 已知限制：
  - 没有自动调度器；只有现有手动 Git Source 刷新、Project 刷新或扫描确认路径会触发采集。一次增量扫描的提交数量没有独立条数上限；它有**真正的流式输出上限**：stdout/stderr 同时增量读取、每个管道最多保留 16 MiB，超出或 15 秒超时即终止并回收 Git 子进程，整批失败回滚且不推进游标（尚未实现分批续传）。
  - 基线 anchors 只保存首次观察时的本地分支 tips（最多 256）；不导入 tag／remote refs，也不保存全部 reflog 历史。tag／remote-only 的旧历史若后来被检出并进入 HEAD 可能被视为基线后新观察到。**常规 Git GC 风险（M-3）：** anchors 是固定 commit OID；若用户此后执行 reset／rebase／删除分支等 rewrite，使被 anchor 的旧 tip 不再被任何 ref 引用，经过常规 reflog 过期与 `git gc`（默认 loose object 过期策略或 `--prune=now`）这些旧 commit 对象可能被剪除。下一次历史采集仍会无条件把缺失 anchor 作为 `^<oid>` 传给 `git log`；Git 会拒绝 revision 解析，本次路径 fail-closed：coverage 未刷新并带固定 Git 错误原因，cursor／events／anchors 不推进也不静默删除或跳过 anchor。该路径之后会持续失败，**没有自动恢复／修复路径**；未来需要检测缺失 anchor 并在安全证明后重建或裁剪（例如用仍存在的锚点／重新基线化并保留历史），在此之前需要用户/外部干预恢复仓库对象或后续版本修复。
  - 以已验证快照 HEAD 采集；验证后用户在极短窗口内再次移动 HEAD 的提交会留到下一轮，不会丢失。HEAD 若在一次扫描中由另一路径先处理，项目级 dedupe 事件只记录一次，绝不重复。
  - 并发刷新以 `BEGIN IMMEDIATE` 与 cursor generation 乐观检查防止旧读覆盖；发生冲突的路径本轮标为未刷新（`git-history-conflict`）且无事件／cursor 写入，不自动重试。该分支无独立并发测试；串行幂等与失败重试已覆盖。
  - 快照／availability 写入在提交批次事务之前（沿用现有 0004 边界）；回滚不恢复旧 snapshot，但事件／cursor／SyncRecord／coverage 的批次原子性有触发器测试。
  - UI 只显示主题和前 8 位哈希；不提供 commit body、作者、分支图、详情页、筛选或搜索；Activity 仍一次读取全部可见事件，无分页。
  - 未修改 PRD／ADR（无冲突）；真实 Tauri/WebView2 窗口与 500px 布局走查属于控制器合并后验证。

# ADR-0022：Git 分支与工作区变化只从相邻完整观察的净差异进入 Activity

- **状态：** Accepted
- **日期：** 2026-12-20
- **来源：** [0015 — Git 分支与工作区变化证据规则](../../issues/0015-git-change-evidence-policy.md)；用户于 2026-12-20 确认三项产品取舍。

## 背景

[ADR-0008](0008-evidence-backed-activity.md) 要求 ActivityEvent 只记录来源证据能够证明的发生或变化，发生时间没有证据时保持未知。0010 已实现本地 Git 的提交历史回填与新提交记录，但当前快照里的分支名、HEAD OID、工作区计数只是观察状态，不是带语义时间的用户动作日志。

需要在实现 0016 之前明确：哪些分支／工作区差异可以成为事件、以什么为对象身份、能否给出 `occurred_at`、缺失观察后如何处理，以及哪些本地 Git 数据不足以作为证据。若由实现者自行把每次计数变化或 reflog 行都映射为活动，会产生噪声、重复或虚假的“刚刚切换／刚刚清理”叙述。

## 决策

0015 是产品决定，不是采集功能；本 ADR 不新增事件生产者、持久化表、IPC 或 UI。0016 按下表实现。

### 1. V1 事件类型与判定

只从**同一 Project 范围内同一 ProjectPath 的两次相邻、完整、成功的本地 Git 观察之间的净状态差异**产生以下两类事件：

| 事件类型 | 成立条件 | `source_id` 与归因 |
|---|---|---|
| `GIT_CHECKOUT_CHANGED`（新类型） | 当前检出身份发生下列变化：命名分支 A → 命名分支 B；命名分支 → 分离 HEAD；分离 HEAD → 命名分支。 | `source_type='GIT'`；`source_id=projectPathId`；`project_id` 为观察时的 Project 归因。 |
| `GIT_WORKTREE_CHANGED`（现有示例名） | 粗粒度工作区类别发生变化：`CLEAN` ↔ `CHANGES` ↔ `CONFLICTED`。 | 同上。 |

当前检出身份从已校验的 `GitSnapshot.head` 归一：

- `ObservedHead::Branch { name, .. }` → `{kind: branch, name}`。分支名是状态值，不是对象身份；`unborn` 与 OID 不参与身份比较。
- `ObservedHead::Detached { .. }` → `{kind: detached}`。分离 HEAD 的 OID 不参与身份比较。
- 因此，同一分支名内 OID 变化（commit／merge／reset 等）**不产生** checkout 事件；分离 HEAD 到另一个 OID **不产生** checkout 事件；未出生分支首次获得提交不产生 checkout 事件。历史上实际观察到的真实新 commit 仍按 0010 记录为 `GIT_COMMIT_CREATED`，不重复计为分支变化。

粗粒度工作区类别从已校验的 `GitSnapshot.working_tree` 归一：

1. `conflicted > 0` → `CONFLICTED`；
2. 否则 `clean == true` 且 staged／modified／untracked 计数为零 → `CLEAN`；
3. 否则 → `CHANGES`。

只有类别变化产生 `GIT_WORKTREE_CHANGED`。计数抖动、staged 与 unstaged 分布变化、同一类别内 modified 1→2 或 untracked 数量变化均不产生事件。字段自相矛盾或快照不完整时，不产生事件并按下节重建基线。不保存或展示文件名、文件内容、diff、行数、stash 或命令历史。

**V1 不生产** `GIT_BRANCH_CREATED`、`GIT_BRANCH_UPDATED`、分支删除／重命名、tag／remote／tracking 分支变化、分支 ref 更新事件，也不做 reflog 历史导入。DATA_MODEL 中这些名称曾作为示例，不是已承诺的 V1 生产者。

### 2. 时间语义与显示

两条新事件都只有快照差异证据，没有严格对应的发生时间：

- `occurred_at = NULL`
- `time_source = NULL`
- `collected_at = ` 第二次完整观察确认新状态的时间
- `is_backfilled = 0`

不得用 commit 的 committer 时间、reflog 时间、文件 mtime、目录时间或 `collected_at` 填充 `occurred_at`。Activity 只按既有 0009 规则把它们放在“发生时间未知 · 仅检测到”语义下，显示检测时间，不放入 Today／This Week 等已确认发生的分桶。Git 提交历史回填与 committer 时间的既有规则不因本决定改变。

标题／说明必须陈述观察到的粗状态转换，例如“当前检出：main → feature/x”“工作区：干净 → 有未提交变更”，不得推断用户执行了切换、保存、清理、stash、discard 或精确动作次数。`payload_json` 只保存有限的粗状态证据（事件种类、转换前后状态、如适用的分支名或 detached 标签），不保存绝对路径、文件清单、内容或原始命令输出。

### 3. 基线、缺失与恢复

- 首次完整观察只建立基线，不产生活动，也不产生历史回填。新确认 ProjectPath、移除后重新加入、归档或停用后首次恢复观察，同样只建立基线。
- 同一 Project 的不同 linked worktree 是独立 ProjectPath、各有独立基线。根路径被多个 Project 显式共享时，按各 Project 的观察范围分别归因；同一 Project 内不重复计数。
- 只比较相邻的完整成功观察。对某 ProjectPath，路径不可用／失联、权限不足、非 Git／不支持、读取失败、超时、输出被截断／不完整、Source 停用后重新启用、路径移除后恢复、Project 归档后恢复，或该轮未真正完成观察，均作废该路径的可比较基线。恢复后的第一次完整成功观察只建立新基线，不报告跨缺口的净差异，不补造中间过程。
- 其他路径的成功观察不受该路径失败影响。路径或分支名在之后不再出现，不能被解释为删除、清理或切换活动。成功的未变化观察只推进确认信息，不写事件、不改写旧事件。

### 4. 幂等、并发与原子性

- 每条事件表示“这个 ProjectPath 的一次已确认净转换”。去重不能永久绑定 `(from,to)` 状态对：同一观察反复刷新不再产生事件；A→B→A→B 经不同观察确认时，每一次 B 转换可以各产生一次新事件。
- 0016 需持久化每 ProjectPath 的可比较基线及单调转换序号／generation，并以该转换实例形成去重键；具体键格式由实现测试固定。重复观察与陈旧 generation 不得重复写。
- 事件、新基线、转换序号与对应的 Git 同步记录／覆盖信息必须原子提交；任一步失败全部回滚、基线不前进，重试恰好一次。成功的无变化观察可以在原子确认中更新 `last_success_at`／覆盖确认时间而不推进转换序号。
- 复用现有本地 Git Source 的成功只读观察入口与只读约束。不新增 Source、独立轮询、定时器、通知、网络请求或任何写 Git 的动作，不改变 Source Health／Sync Result／Coverage／Freshness 模型。

### 5. 不采用的候选证据

- **reflog**：可选、可过期、可被重建且依赖仓库配置；缺失不能证明未发生。它记录 ref 变化，不能直接证明用户观察到的当前检出类型或工作区净状态，消息也不是结构化语义时间。V1 不读取它做回填、事件来源或去重。
- **文件 mtime／目录时间**：不是 Git 语义时间，不能证明 checkout、暂存或工作区变化何时发生。
- **提交谱系／committer 时间**：可以证明 commit 历史及其提交时间（0010），不能证明 checkout 或工作区变化，不用于这两类事件的发生时间。
- **扫描缺失**：只表示未观察到，不能推导分支删除、工作区清理或任何活动。

## 后果

- 0015 只更新产品／架构／数据模型／采集规范与 ADR；0016 才新增检测实现、持久基线所需的追加 migration、查询展示与测试。
- V1 的分支／工作区活动有意保持低噪声、只表达净差异且发生时间未知；不会因正常编辑导致的计数变化刷屏，也不会声称跨多次观察的中间过程。
- 丢失观察恢复后的净差异可能不被报告；这是为避免虚假活动的有意取舍。如将来要用 reflog、文件系统事件或 ref 历史提供严格时间或更多事件类型，须另行证据评审与产品确认，不得作为本 ADR 的自动延伸。
- 不产生通知、提醒、AI 推断或自动动作；不改变 0010 提交历史与既有其他来源的 Activity 规则。

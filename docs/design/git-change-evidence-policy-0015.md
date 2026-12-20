# 0015 已确认产品决定：Git 分支与工作区变化如何成为 Activity 证据

- 状态：**已确认（2026-12-20）；权威决策见 [ADR-0022](../../DevDesk_Documentation/adr/0022-git-change-events-from-observed-net-differences.md)。**
- 任务：[0015 — Git 分支与工作区变化证据规则](../../issues/0015-git-change-evidence-policy.md)
- 日期：2026-12-20
- 适用版本：DevDesk V1；用户已确认下列三项取舍，结论已写入 PRD／架构／DATA_MODEL／COLLECTOR_SPEC，并形成 ADR-0022。本文件是供 0016 使用的已确认规则说明；0015 不新增实现。

## 1. 已确认结论

V1 **只从两次相邻、完整、成功的本地 Git 观察之间的净状态差异**产生两类新活动：

| 已确认事件类型 | 什么变化成立 | 事件主体 | 发生时间 | 去重语义 |
|---|---|---|---|---|
| `GIT_CHECKOUT_CHANGED`（新类型） | 同一 ProjectPath 的**当前检出身份类别**发生变化：命名分支 A → 命名分支 B、命名分支 → 分离 HEAD、分离 HEAD → 命名分支。分支名相同而 OID 改变不算；分离 HEAD → 另一个分离 HEAD 不算。 | ProjectPath（`source_id = projectPathId`），归因到观察时的 Project | `occurred_at = NULL`；`time_source = NULL`；`collected_at = 第二次完整观察确认新状态的时间`；`is_backfilled = 0` | 每一次确认的净转换只记一次。A→B→A→B 在不同观察间发生，是两个 B 转换，可各记一次。 |
| `GIT_WORKTREE_CHANGED`（复用现有示例名） | 同一 ProjectPath 的**粗粒度工作区状态类别**发生变化：`CLEAN` ↔ `CHANGES` ↔ `CONFLICTED`。只改计数（例如 modified 1→2、staged/modified 互换）不算。 | 同上 | 同上：未知发生时间，只按检测语义显示 | 每一次确认的净类别转换只记一次；同一状态重复观察不再记。 |

两种事件都只使用本地只读 Git 观察到的已存证状态，**不推断用户动作、原因、分支创建或删除**。事件名称和标题使用“当前检出变化”“工作区变化／检测到”的中性表述，不写“用户刚刚切换分支”“已清理工作区”等未被证明的断言。

## 2. 精确判定规则

### 2.1 当前检出身份

从已校验的 `GitSnapshot.head` 归一成以下身份：

1. `ObservedHead::Branch { name, .. }` → `{kind: "branch", name}`；`unborn` 与 OID 不参与身份比较。
2. `ObservedHead::Detached { .. }` → `{kind: "detached"}`；分离 HEAD 的具体 OID 不参与身份比较。

| 上一次完整观察 | 本次完整观察 | 结果 |
|---|---|---|
| `main` | `feature/x` | 一条 `GIT_CHECKOUT_CHANGED`，payload 记录 `main → feature/x` |
| `main`（指向 OID A） | `main`（指向 OID B，例如 commit／merge／reset／pull） | 不产生 checkout 事件；历史上观察到的真实新 commit 仍由 0010 `GIT_COMMIT_CREATED` 负责，不重复计为分支活动 |
| `main` | 分离 HEAD | 一条 `GIT_CHECKOUT_CHANGED`，`main → detached` |
| 分离 HEAD | `main` | 一条 `GIT_CHECKOUT_CHANGED`，`detached → main` |
| 分离 HEAD（OID A） | 分离 HEAD（OID B） | 不产生事件；仅快照差异无法区分 checkout、commit、reset 或其他 ref 更新 |
| 未出生分支 `new` | 未出生分支 `new` | 不产生事件 |
| 未出生分支 `new` | 首次有提交的 `new`（OID A） | 不产生 checkout 事件；新 commit 由 0010 处理 |
| 未出生分支 `new` | 另一个命名分支或分离 HEAD | 一条 `GIT_CHECKOUT_CHANGED`（身份类别确实变化） |

**不生产** `GIT_BRANCH_CREATED`、`GIT_BRANCH_UPDATED`、分支删除／重命名、tracking 分支、远端更新事件。现有 DATA_MODEL 中它们是示例类型，不是 V1 已承诺生产的事件。

### 2.2 粗粒度工作区状态

从已校验的 `GitSnapshot.working_tree` 归一：

1. `conflicted > 0` → `CONFLICTED`；
2. 否则 `clean == true`（且 staged/modified/untracked 均为 0）→ `CLEAN`；
3. 否则为 `CHANGES`。

只有归一类别变化才成立。字段自相矛盾（如 `clean=true` 但存在计数）视为这次工作区证据不完整，不产生事件并按第 3 节重建基线。

| 上一次类别 | 本次类别 | 结果 |
|---|---|---|
| `CLEAN` | `CHANGES`（无论 staged、modified、untracked 各多少） | 一条 `GIT_WORKTREE_CHANGED`，记录粗类别转换 |
| `CHANGES` | `CLEAN` | 一条 `GIT_WORKTREE_CHANGED` |
| `CHANGES` | `CHANGES`（仅计数／staged 与 unstaged 分布改变） | 无事件 |
| `CLEAN` | `CONFLICTED`，或 `CONFLICTED` → `CLEAN`／`CHANGES`，或 `CHANGES` → `CONFLICTED` | 一条 `GIT_WORKTREE_CHANGED`，记录进入／离开冲突类别 |
| `CLEAN` → `CHANGES` → `CLEAN` 全部发生在两次观察之间 | 只看到最终 `CLEAN`；无事件 |
| 任意 | 中间短暂状态未被任何成功观察看见 | 不记录、不猜测 |

不保存、不展示、不比较文件名；不生成 per-file 活动；不读取或保存文件内容；不把 worktree 状态变化说成保存、提交、discard 或 stash。

## 3. 基线、缺失观测与幂等

1. **首次基线不产生活动。** 新确认 ProjectPath、被显式移除后重新加入的 ProjectPath、归档／停用后首次恢复观察的 ProjectPath，首次完整观察只保存基线。没有“历史回填”分支／工作区事件，`is_backfilled` 永远为 0。
2. **只比较同一 Project 范围内同一 ProjectPath 的相邻完整成功观察。** 同一 Project 的 linked worktree 是独立 ProjectPath、各自独立基线。根路径被多个 Project 显式共享时按各 Project 的观察范围分别归因（与 0010 commit 归因一致：同一 Project 内不重复，跨 Project 各自一条）。
3. **观察链中断即重建基线。** 对某 ProjectPath，路径不可用／失联、权限不足、非 Git／不支持、读取失败、超时、输出不完整／被截断、Source 被停用后重新启用、路径被移除后恢复、Project 归档后恢复，或该轮没有真正完成对该 ProjectPath 的观察：该路径的可比较基线作废。恢复后的**第一次**完整成功观察只建立新基线，不报告跨缺口的前后差异。这不产生“分支被删除／工作区已清理／路径被删除”事件；也没有未证明的中间过程。其他路径的成功观察不受这条路径失败影响。
4. **没有变化只推进确认信息。** 成功的未变化观察只更新既有确认时间／游标健康等，不产生活动、不改写旧事件。
5. **事件＋新基线原子提交。** 检测到净转换后，新事件和该路径的新基线／单调转换序号必须与既有 Git 同步批次在同一事务或同等的原子批次中提交；任何一步失败都回滚，基线和事件不单独前进。重试用相同旧基线得到同一净转换，恰好一次。
6. **去重不能永久绑定状态对。** 每条事件的去重实例是“这个 ProjectPath 的这一次已确认净转换”，不是永久的 `(from,to)`。实现可以用持久化的单调转换序号／generation 组成键（具体键格式由 0016 在实现与测试中固定）；同一观察反复刷新不再 emit，先回到 A 再变成 B 则是一次新的转换，应再次出现。
7. 并发刷新沿用既有 generation／`BEGIN IMMEDIATE`／冲突让路规则：只有观察到旧基线的那个成功事务可以写入；陈旧计划不得重复写。失败方按未刷新覆盖报告，重试后不重复。

## 4. 时间、显示与数据形状（给 0016 的约束）

- `source_type = 'GIT'`；`source_id = project_path_id`；`project_id` = 当前 Project 归因；标题只陈述观察到的状态转换，不陈述用户意图或精确动作次数。
- 新事件 `occurred_at = NULL`、`time_source = NULL`、`collected_at = DevDesk 确认新状态的时间`、`is_backfilled = 0`。**不得**使用 commit 的 committer 时间、文件 mtime、reflog 时间或 `collected_at` 填充 `occurred_at`。Activity 只按既有 0009 规则把它们显示在“发生时间未知 · 仅检测到”区域，不放入 Today／日期桶。
- 显示至少可读出来源（Git）、Project、ProjectPath 对应的项目／工作区、转换前后状态、检测时间与“仅检测到”。现有 Activity 通用兜底必须保持可用；特定标题／说明属于 0016。
- `payload_json` 只放有限的粗状态证据（事件种类、from/to 的 `branch(name)`／`detached`／`CLEAN|CHANGES|CONFLICTED` 等）；不保存文件路径列表、文件内容、工作区差异、命令历史、stderr 或凭据。分支／检出名虽用于身份比较与显示，不是稳定对象身份；缺失该 ProjectPath 不被解释为分支被删除。
- 事件不改变 Git Source 健康／同步结果／覆盖／鲜度模型；它不是新 Source，不引入后台调度、通知、网络、Agent/GitHub 写入或自动动作。沿用现有成功只读观察入口，不额外轮询。

## 5. 为什么不采用 reflog／文件时间／ref 扫描做 V1 证据

- **reflog** 是可选、可过期、可被改写且取决于仓库配置的本地记录；缺失不能证明“没发生”。reflog 条目证明 ref 曾指向某值，不等于证明用户观察到的当前检出／工作区变化；其消息不是结构化语义时间来源。V1 不读取 reflog 做回填或去重，不据此产生 `GIT_BRANCH_CREATED`／`GIT_BRANCH_UPDATED`。
- **文件 mtime／目录时间** 不是 Git 语义时间，不能证明分支切换或工作区变化何时发生。
- **提交谱系／committer 时间** 能证明 commit 历史和其提交时间（0010 的有限回填），不能证明 checkout 或工作区变化；不用于本工单新增事件。
- **扫描缺失** 只说明未观察到，不说明对象被删除；本规则永不从缺失推导分支删除、工作区清理或活动。

因此这两个新类型没有可用的严格对应发生时间，统一保持未知并标注检测时间；这是有意的产品边界，不是实现遗漏。若将来要放宽 reflog 或 ref 事件，需另立证据评审，不通过实现者猜测扩展。

## 6. 明确不在 V1 范围

- 分支／tag／remote ref 的创建、更新、删除、重命名、tracking 变化；reflog 历史；远端 fetch／pull 检测；仓库内非当前检出分支变化。
- 文件级增删改、暂存／未暂存切换、untracked 清单、diff／行数、stash、discard、保存动作；所有编辑器抖动。
- 历史回填分支／工作区事件；Notifications／提醒规则／AI 推断／系统推送；自动 checkout、自动修复或任何写 Git 的动作。
- 0010 Git commit 回填与 `GIT_COMMIT_CREATED` 的既有规则、0015 之后 0016 的实现设计之外的其他 Activity 生产者。

## 7. 用户已确认的产品取舍

用户于 2026-12-20 确认以下三项：

1. **窄事件集**：V1 新增 `GIT_CHECKOUT_CHANGED`；工作区只记粗类别 `CLEAN / CHANGES / CONFLICTED` 的转换；不生产 `GIT_BRANCH_CREATED/UPDATED`。
2. **无严格发生时间**：两条新事件均 `occurred_at = NULL`，只显示检测时间；不做分支／工作区的历史回填，初始观察只建立基线。
3. **保守缺口规则**：任一次观察链中断后第一次恢复只重建基线，不跨缺口报告净差异；同分支 OID 变化和分离 HEAD 间的 OID 变化交给 commit／不产生事件，不冒充 checkout。

三项均已接受：最终结论已写入 PRD／架构／DATA_MODEL／COLLECTOR_SPEC，并由 ADR-0022 记录。0015 仅交付产品决策与文档，不编写事件采集实现；实现由 0016 承担。

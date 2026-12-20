# 0016 实现说明：Git 当前检出／工作区粗类别变化进入 Activity

- 任务：0016 — Git 分支与工作区变化接入 Activity
- 权威决策：[ADR-0022](../../DevDesk_Documentation/adr/0022-git-change-events-from-observed-net-differences.md)、[0015 证据规则](git-change-evidence-policy-0015.md)
- 范围：仅新增 `GIT_CHECKOUT_CHANGED` 与 `GIT_WORKTREE_CHANGED` 两个事件类型；不新增 Source、IPC、调度、通知、网络、AI 或任何 Git 写入。

## 1. 证据归一

`git_change` 只从**已校验的 `GitSnapshot`** 提取粗证据，不读 reflog、mtime、文件内容或新的 Git 命令：

- `CheckoutIdentity`：`ObservedHead::Branch { name }` → `branch(name)`；`ObservedHead::Detached` → `detached`。OID 与 `unborn` 不进入身份，因此同分支 OID 变化、unborn→born、分离 HEAD 的 OID 变化、未出生同分支都无事件。
- `WorktreeClass`：`conflicted > 0` → `CONFLICTED`；否则 `clean == true` 且 staged/modified/untracked 均为 0 → `CLEAN`；否则 `CHANGES`。若 `clean` 与计数互相矛盾（`clean=true` 却有计数，或 `clean=false` 但所有计数为 0），证据判为不完整：不产生事件、不按类别转换处理，并作为该路径观察链中断作废基线。
- 仅当旧基线**有效**且两次是同一 `(project_id, project_path_id)` 的相邻完整观察时才比较。一次观察最多两条事件，固定顺序：先 checkout，后 worktree。

## 2. 持久状态（migration 0014）

`0014_git_change_baselines.sql` 只新增 `project_path_git_change_baselines`：

| 列 | 语义 |
|---|---|
| `project_id`, `project_path_id` | 联合主键；归因随 Project 范围。ProjectPath 行可在 merge/split 时更换 Project，因此两列都在键内 |
| `baseline_valid` | `1` 才可比较；`0` 保留序号但禁止跨缺口比较 |
| `checkout_kind` / `checkout_name` | `BRANCH` + 分支名，或 `DETACHED` + NULL；无 OID、unborn、路径或文件信息 |
| `worktree_class` | `CLEAN` / `CHANGES` / `CONFLICTED` |
| `transition_sequence` | 每行单调递增的“已确认净转换实例”序号；仅在发出至少一条事件时 +1；失效与重建基线都不清零 |
| `generation` | 乐观并发单元；每次观察写入（建立／重建／未变化确认／转换）都 +1 |
| `last_success_at`, `created_at`, `updated_at` | 确认与记账时间（UTC Unix ms） |

无行或 `baseline_valid=0` 时，下一次完整成功观察只写基线／恢复 `baseline_valid=1`，保留原 `transition_sequence`，不产生活动。没有历史回填分支。

## 3. 去重键与事件

去重实例是“本次确认的净转换”，不是永久 `(from,to)`：

```
git_change:{project_id}:{project_path_id}:{transition_sequence}:{event_type}
```

同一观察中的 checkout 与 worktree 事件共享递增后的序号、类型不同，所以键不同；跨 Project／路径因前两段不同不会碰撞。A→B→A→B 在连续观察中每次确认都得到新序号与新键；A→B→A 若全部发生在两次观察之间，只看到 B→B，无事件。

字段：`source_type='GIT'`、`source_id=projectPathId`、真实 `project_id`、`occurred_at=NULL`、`time_source=NULL`、`collected_at=确认该新状态的第二次完整观察时间`、`is_backfilled=0`、`description=NULL`。

- checkout 标题 `当前检出变化`，`payload_json`：`{"kind":"checkout","from":{"kind":"branch","name":"main"},"to":{"kind":"detached"}}`（分支或 `detached`）。
- worktree 标题 `工作区变化`，`payload_json`：`{"kind":"worktree","from":"CLEAN","to":"CHANGES"}`。

不存绝对路径、文件名、文件内容、diff、计数、stderr、命令历史或凭据；不生产 `GIT_BRANCH_CREATED/UPDATED`、tag/remote/tracking 事件，不改 `GIT_COMMIT_CREATED` 语义。

## 4. UI 映射

`activityFormat.ts` 为两个新类型读取受控粗字段：

- `GIT_CHECKOUT_CHANGED` → 标题 + `main → feature/x`、`main → 分离 HEAD` 等；
- `GIT_WORKTREE_CHANGED` → 标题 + `干净 → 有未提交变更`、`有未提交变更 → 有冲突` 等；
- payload 缺失／格式不符时只显示标题并给出“未知（事件数据不完整）”，不猜状态、不显示原文。

`occurred_at` 为空，因此沿用既有 Activity 规则只出现在“发生时间未知 · 仅检测到”区段：卡片显示“发生时间未知 · 仅检测到”徽标、`发生时间未知`（无 `<time>`）、`检测到（DevDesk 确认时间）` 的 `collectedAt`，不会被放入 Today／日期桶。既有 TASK、GitHub、`GIT_COMMIT_CREATED` 映射与分桶逻辑未改。

## 5. 事务、并发与失败重试

`sources::record_git_path_refresh` 是 `refresh_source("git")`、`refresh_project`、`scan_directory` 的共同汇聚点：

1. **先持久化所有已知坏路径**：仅依据已校验的 records（`success=false` 或 `change_observation=None`），在任何可能失败的基线／cursor 规划读取之前，用一个独立短事务把它们的基线作废（`baseline_valid=0`，序号不变）并提交；该事务失败会直接返回错误，不会继续规划或比较。这样后续任一规划读取失败或主批次回滚都不会撤回这些失效。
2. 读阶段只对仍有效且证据完整的路径读取旧基线（记录 `generation`）与 0010 commit cursor，并规划事件；不写库。若任一规划读取失败，错误传播前先把本批所有 records 的基线作废（同样先提交独立失效事务），因此这次未完成的刷新不会被下一次观察跨缺口比较。commit 历史收集失败在规划循环中被记为坏路径，循环结束后、主事务前再次以同一独立事务持久化（已失效项幂等无操作）。
3. 主事务 `BEGIN IMMEDIATE`：对每条完整成功路径，先同时核对 0010 cursor 与 change baseline 的 `generation`；任一不匹配即报告未刷新冲突、该路径不写任何事件。随后依次应用 0010 commit 计划、插入（最多两条）新事件、更新基线／序号／generation；最后写 SyncRecord+coverage 并一次提交。任何一步错误都整体回滚——事件与基线不会单独前进；同一旧基线的重试得到同一净转换并恰好写入一次。`dedupe_key` 唯一索引与基线 generation 双重防止重复。
4. 事件插入不使用 `ON CONFLICT DO NOTHING`：若同一转换键已存在（不应发生）宁可回滚失败，也不静默丢失确认转换。
5. 0010 commit 事件、cursor、anchors、SyncRecord、coverage 与新的基线在同一事务；注入事件插入、基线更新、cursor 更新或 coverage 插入失败都有聚焦测试验证回滚与恰好一次重试。快照／availability 写入沿用此前既有事务边界（先于本批次，不被本批次回滚）。

## 6. 失效钩子（观察链中断）

以下入口都会让相关基线 `baseline_valid=0`（保留序号；若从未有基线则无需写行）：

- **单路径观察失败／不完整**：`validate_confirmed_path` 的不可用、移动、无权限、非 Git／不支持、读取失败、超时、截断等 `success=false`；工作区字段矛盾导致 `change_observation=None`；commit 历史收集失败或读取期间不完整（该路径覆盖未刷新，且不产出 checkout/worktree 事件）。其他路径的成功观察不受影响。
- **Git Source 整体无法观察**：`check_source_health` 非 AVAILABLE → `record_unavailable_sync` 先以独立事务作废全部 Git 基线，再在写失败 SyncRecord 的事务里再次作废（幂等）；因此后续 coverage 查询失败也不会丢失失效。`refresh_git_source` 在列 Project 或路径校验提前返回错误时作废全部 Git 基线；失效写入失败会以错误返回，不会忽略后继续。
- **Source 停用／启用**：`SourceRepository::set_enabled` 对 Git Source 的任何切换都在更新 `enabled` 的同一事务里作废全部基线；因此停用→重新启用或重复启用都不能跨期比较。
- **路径软移除／重新加入／重新确认快照**：`remove_path`、`add_or_update_path`（任何现有 Git 路径的 revive／再添加／再确认，含不可用观察）在各自既有事务里作废该 `(project_id, path_id)` 基线。显式 `add_git_root` 在观察失败时作废该 Project 的可比较基线并返回错误；`share_registered_path` 在观察／写入 target 之前先作废 source Git 路径基线（共享本身重新观察了源路径但未写 Git 刷新批次），失效失败则整个操作返回错误、不写 target。
- **Project 归档／恢复**：`set_project_archived_state` 在状态实际变化时于同一事务作废该项目全部基线；恢复后首次完整观察只重建。
- **Project 合并／拆分**：`merge_in_transaction` / `split_in_transaction` 在移动 ProjectPath、更新 Project 的同一事务中作废涉及的 source／keeper 或 source／target 两个 Project 的全部基线；新归因下的首次观察只重建，不跨转换比较。旧归因的历史事件保持不变。
- **扫描失败**：`scan_directory` 失败时作废扫描范围内已确认 Git 路径的基线（范围外路径不受影响）；扫描记录失败时作废本批 Git 路径基线。列出路径或作废写入失败会返回错误，不吞掉。
- **未真正完成观察**：`refresh_project` 在读取 Project 或路径校验提前返回错误时作废该 Project 全部基线并传播失效错误；`refresh_git_source` 的提前错误同理作废全部 Git 基线。并发陈旧计划报告未刷新、不写任何事件，也不破坏当前有效基线供新重试使用。

失效只影响“下一次是否可比较”；不会生成删除／清理／切换事件，也不改写旧事件或重置序号。所有可传播的失效写入错误都会使本次刷新／共享／扩展返回错误，不会继续比较或提交该批事件（fail closed）；聚焦测试通过 SQLite 触发器注入失效事务失败并验证服务层返回 `database-error`、无事件、无成功 SyncRecord。**残余限制（诚实说明）：** 若数据库对失效写入持续不可写，则没有任何持久方案能记录“这次观察中断”；调用方会收到错误且本次不会发事件，但数据库恢复后的下一次完整成功观察可能仍看到旧的 `baseline_valid=1` 并把期间状态差异当作一次转换（因为“失效写入失败”本身无法留下持久证据）。这不是可在此约束内彻底消除的窗口，依赖 SQLite 写入恢复／错误可见性；不要把它误述为跨不可写数据库的绝对保证。

## 7. 限制与未改变的行为

- 两部分证据必须来自同一份完整有效的快照；不保存／展示文件名、diff 或计数，不推断用户动作、保存、清理、stash 或分支创建删除。
- 没有后台定时器、新 Source 或轮询；沿用现有成功只读 Git 入口。不读取 reflog、mtime、提交谱系作为这两类事件的时间或来源。
- Source Health／Sync Result／Coverage／Freshness 的取值范围和算法未改；某路径失败仍可能产生 PARTIAL、其他路径刷新成功。新基线只随成功路径的既有同步批次写入；失效先于主批次持久化。
- 不新增 IPC、不改变 Activity 读排序（已知时间在前、未知时间在后）。同一次观察内两条事件按 rowid 先 checkout 后 worktree；相同 `collected_at` 的列表展示顺序仍遵循既有 `id ASC` 确定性规则。

## 8. 聚焦测试

- `cargo test --lib git_change`：归一、全部 checkout 转换、工作区类别、计数抖动、矛盾证据、A→B→A→B 序号去重键、双事件顺序、payload 不含 OID／路径。
- `cargo test --test git_change_activity`：真实临时 Git 仓库与真实 SQLite 迁移下的基线、未变化、全部 checkout 矩阵（含 unborn／detached OID／同分支 OID）、工作区粗类别与冲突、矛盾证据恢复、失联／Source 停用／路径移除恢复／归档恢复、共享根双 Project、linked worktree 独立、只读指纹、事件／基线／cursor／coverage 故障注入回滚与重试恰好一次、双事件同事务、merge/split 失效；新增服务层失效写入失败（触发器 ABORT 使 `refresh_source` 返回 `database-error`、无事件／无成功 SyncRecord）与“已知坏路径 A 先失效、随后路径 B 规划读取失败”的顺序回归测试（恢复后不跨缺口发事件）。
- `vitest run src/activityFormat.test.ts src/Activity.test.tsx`：两个新类型的受控映射、畸形 payload、仅检测到区段、发生时间未知无 `<time>`、检测时间显示、未知观察不进入日期桶且既有映射回归。
- 版本断言更新至 migration 14（`database`、`diagnostics` 及相关 schema 测试）；未改旧迁移。

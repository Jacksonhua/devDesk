# DevDesk Collector 规范

**版本：** 1.4-draft

## 1. 目标

Collector 是 DevDesk 的核心基础设施，负责从外部来源只读获取信息，并将其转换为内部统一模型。

Collector／Connector 只负责检测、只读获取、标准化并返回结果；不负责外部系统写操作、不自行写库、不依赖 UI、不承担复杂业务决策。Application Service 或由其负责的同步协调器统一验证并持久化，拥有批次事务边界（ADR-0019）。每个采集身份由一个唯一 Source 实例持有启用配置、Source Health、Sync Result、同步历史与 Data Freshness。

## 2. 统一生命周期

Collector 内部：

1. Detect：检测来源是否存在、是否可访问、版本是否受支持。
2. Health Check：检查来源状态和权限。
3. Collect：读取初始或增量数据。
4. Normalize：转换为内部 DTO / Domain Model，并生成稳定业务键／去重信息；返回标准化变更、候选游标与警告／错误，不直接写库。

Application Service／同步协调器在收到结果后：

5. Validate：确认结果范围、身份、权限与 schema 合法性。
6. Persist：通过 Repository 将本批次的快照与 ActivityEvent 写入；成功批次才计入覆盖范围。
7. Commit：同一 Unit of Work 原子提交本批次的变更、事件、SyncRecord／覆盖信息与游标；失败则回滚且游标不前进。
8. Publish：提交成功后通过应用事件通知 UI 更新；UI 不等待全部 Collector 完成才展示已有数据。

## 3. 接口建议

```rust
#[async_trait]
pub trait Collector: Send + Sync {
    fn id(&self) -> &'static str;

    async fn detect(&self) -> Result<DetectionResult>;

    async fn collect(
        &self,
        context: &CollectContext
    ) -> Result<CollectResult>;

    async fn health_check(&self) -> Result<HealthStatus>;
}
```

`CollectContext` 至少包含：
- 本次运行 ID
- 上次成功游标或时间点
- 是否全量扫描
- 取消信号
- 超时和资源限制
- 当前数据源配置

`CollectResult` 至少包含：
- 标准化后的变更集／批次
- 候选新增、更新、跳过和错误统计（最终以持久化结果为准）
- 新游标
- 开始/结束时间
- 可诊断的警告

## 4. 采集原则

### 4.1 只读
外部来源只允许读取。不得执行写入型 Git 命令、Agent 控制命令或 GitHub mutation API。

### 4.2 增量
优先使用来源提供的更新时间、游标或文件变更信息。增量机制必须允许安全回退到有限范围的重新扫描。
首次登记 Git 仓库时，可在有限最近窗口内回填本地提交作为明确标记的 Historical Backfill；发生时间为 commit 的 committer 时间，采集时间为导入时间，窗口与条数有界（ADR-0021）。其他来源不能把当前快照无证据地补造成历史事件。

### 4.3 幂等
重复运行同一采集任务不得生成重复对象或事件。Collector 在标准化时生成稳定业务键／去重信息，同步协调器在幂等持久化时使用并验证唯一性。

### 4.4 隔离
一个 Collector 的失败不能阻止其他 Collector 工作。单个文件损坏或格式变化应记录错误并跳过可隔离的数据项。

### 4.5 可观测
每次采集由同步协调器记录状态、耗时、数据量、游标、错误类型和最后成功时间；Collector 提供必要的耗时与诊断信息。避免日志记录 Token、原始对话或完整敏感路径。

### 4.6 诚实表达状态

分别表达三个维度，不得用一个枚举互相覆盖：

- **Source Health**：只取 `AVAILABLE`、`UNAVAILABLE`、`PERMISSION_DENIED`、`UNSUPPORTED`、`ERROR`、`UNKNOWN`。用户启用／停用是独立配置叠加层，不进枚举；`DETECTED` 是瞬时检测结果，不持久化为健康值。未安装或暂不可达为 `UNAVAILABLE` 并附原因；只有健康检查也确认不可访问时才改变 Source Health。
- **Sync Result**：每次运行完整成功、部分完成、失败或取消，以及实际覆盖范围。部分分页失败时必须指出哪些范围或对象没有刷新。
- **Data Freshness**：取值为 `UNVERIFIED`、`FRESH`、`STALE`，纯粹比较“当前时间－最近成功确认时间”与来源声明 TTL。尚无成功确认时为 `UNVERIFIED`；TTL 内为 `FRESH`；超过 TTL 为 `STALE`。`STALE` 是叠加在数据上的标志，不是 `AVAILABLE` 的替代值。

来源可用、本次同步被限流或请求失败、数据仍在 TTL 内因此为 FRESH，可以同时成立；这类请求失败属于 Sync Result，不会立即改变 Source Health 或把鲜度改成 STALE。成功的未变化扫描重置 TTL 计时，但不推进内容变化时间，不生成 ActivityEvent。部分同步按实际覆盖范围／对象分别计算鲜度。TTL 使用 §5 已校准的内部声明值，不是由刷新周期计算出来的。缺少信息不能被解释为“已完成”“已删除”或“刚刚发生”。

### 4.7 发生时间证据

- Git commit 首次回填使用 committer 时间，不使用 author 时间；回填必须标记为历史证据。
- GitHub 只使用与事件严格对应的语义时间（如 `created_at`、`merged_at`）作为 `occurred_at`；通用 `updated_at` 不是事件发生时间。
- 仅由轮询快照推断、拿不到对应事件时间的变化，`occurred_at` 保持未知，只能按 `collected_at` 标为“检测到”。
- Git 分支／工作区变化只有快照差异证据：`occurred_at=NULL`、`time_source=NULL`、`collected_at` 为确认时间、`is_backfilled=0`，只能显示“仅检测到”，不进入已确认发生的日期分桶。

### 4.8 Git 分支与工作区变化（0015 已确认）

本节是 0016 的强制采集契约；0015 不实现采集。完整决策见 ADR-0022。

- **范围。** 只从同一 Project 范围内同一 ProjectPath 的相邻、完整、成功的本地 Git 快照归一后比较。`GitSnapshot.head`：`Branch {name,..}` → 命名身份（`name` 是状态值，忽略 `unborn` 和 OID），`Detached` → `detached`（忽略 OID）。命名分支 A→B、命名分支↔分离 HEAD 产生 `GIT_CHECKOUT_CHANGED`。同分支名 OID 变化、分离 HEAD 间 OID 变化不产生 checkout 事件，不冒充新 commit。`GIT_COMMIT_CREATED` 仍只由 0010 提交采集产生。
- **工作区粗类别。** `conflicted > 0` → `CONFLICTED`；否则 `clean == true` 且 staged／modified／untracked 均为零 → `CLEAN`；否则 `CHANGES`。只有类别转换产生 `GIT_WORKTREE_CHANGED`；计数变化、staged／unstaged 分布变化、同一类别内变化不产生事件。字段自相矛盾或证据不完整按观察链中断处理，不产生事件。
- **不补造历史。** 首次完整观察（含新确认、移除后重加、归档／停用后恢复）只建立基线，不产生事件；V1 不读取 reflog、文件 mtime、目录时间、提交谱系或 committer 时间给这两类事件做历史回填或作为发生时间。reflog 可选、可过期、可重建且只记录 ref 变化，不能直接证明 checkout／工作区语义时间；缺失扫描不能推导删除、清理或切换。无严格时间时保持未知（ADR-0008）。
- **中断与恢复。** 对某 ProjectPath，不可用／失联、权限不足、非 Git／不支持、读取失败、超时、截断或输出不完整、Source 停用后重新启用、路径移除后恢复、Project 归档后恢复，或该轮没有真正完成对该路径的观察：作废该路径可比较基线。恢复后的首次完整成功观察只建新基线，不报告跨缺口的前后差异，也不补造中间过程。其他路径不受影响；未变化成功观察只推进确认信息，不产生事件。
- **身份、去重与原子提交。** 事件 `source_type='GIT'`、`source_id=projectPathId`、`project_id` 为观察时 Project；同一 Project 的 linked worktree 独立，共享根按各 Project 分别归因。标题只陈述粗状态转换，不推断用户动作；payload 只含转换种类与前后粗状态，不含绝对路径、文件名、diff、内容或原始命令输出。持久化每路径基线、有效性和单调转换序号／generation；去重实例是这次确认的净转换而非永久状态对。事件、新基线／序号、同步记录与覆盖必须原子提交；注入失败回滚，陈旧 generation 不写，重试恰好一次。复用 Git Source 既有只读成功观察入口，不新增 Source／调度／网络／通知或写 Git 命令，不改变 Source Health／Sync／Coverage／Freshness 规则。

## 5. 内部刷新周期与鲜度 TTL（0034 已校准）

下表是 V1 每个唯一 Source 身份最终采用的内部固定默认值。它们已写入 `sources.refresh_interval_ms` 与 `sources.refresh_ttl_ms`（migration `0024_source_refresh_calibration.sql`），并由后端 `SourcePolicy` 常量与测试保持同一口径。`refresh_interval_ms` 只控制自动刷新最早何时到期；`ttl_ms` 独立比较当前时间与最近成功确认。二者不是 SLA，也没有统一的推导公式。

| Source 身份 | 刷新周期 | TTL | 取值理由 |
|---|---:|---:|---|
| Project Scanner (`project_scanner`) | 15 分钟 | 30 分钟 | 全目录遍历并校验已发现的 Git 工作树，是本地来源中最重的一类；实测仍远低于周期，15 分钟留出充分余量。目录变化通常不要求近实时，30 分钟允许一次错过的周期后仍保留已确认数据。 |
| Git (`git`) | 5 分钟 | 15 分钟 | 本地分支、工作区和提交变化需要较快被观察到；5 分钟周期与实测耗时相比仍有很大余量。15 分钟让短暂失败或关闭期间保留旧确认，不立即把本地数据标成过期。 |
| Codex (`agent_codex`) | 5 分钟 | 15 分钟 | 多个会话文件需要逐文件读取首条元数据；实测周期成本为秒级以下到约 1 秒，5 分钟足够跟随活跃会话而不持续扫描。TTL 独立按可接受的新鲜度窗口设为 15 分钟。 |
| OpenCode (`agent_opencode`) | 5 分钟 | 15 分钟 | 单个本地 SQLite 的只读投影，实测是 Agent 组中最轻的；与其它 Agent 保持一致的 5 分钟感知周期，TTL 按会话元数据的新鲜度窗口独立设为 15 分钟。 |
| Claude Code (`agent_claude_code`) | 5 分钟 | 15 分钟 | 逐 JSONL 文件读取白名单元数据，实测开销低；5 分钟周期覆盖活跃会话变化，15 分钟 TTL 允许两次错过的自动周期。 |
| DSH (`agent_dsh`) | 5 分钟 | 15 分钟 | 每个会话需要解压 zstd 首行并读取可选标题投影；实测仍明显低于周期，5 分钟足以发现会话变化，15 分钟 TTL 与其它 Agent 一致但不共享计算关系。 |
| GitHub (`github`) | 15 分钟 | 30 分钟 | 一个 Source 统一拥有 Repo／PR／Issue 的选中仓库范围与覆盖；网络请求和分页受 GitHub 延迟与限流影响，本地 probe 只测确定性写入部分，未把网络等待当作固定成本。15 分钟避免高频 API 轮询，30 分钟允许一次远程刷新失败后仍保留最近确认，超过后才标为 STALE。 |

GitHub 按 ADR-0019 只有一个 Source 实例；页面只同步与当前视图相关的远端端点，但共享上表的 Source 级周期与 TTL。旧文档中的“1–3 分钟”“5–10 分钟”等是校准前建议，不是本表默认值，也不得被称为 SLA 或 TTL。Settings 不暴露可编辑的频率／TTL；保留启用／停用与手动刷新。可重复测量、环境、失败边界与理由见 [性能、资源与 TTL／周期校准（0034）](../../docs/design/performance-ttl-calibration-0034.md)。

页面进入复用窗口（0068）：**进入页面**触发的自动刷新另用 15 分钟窗口，仅当该 Source 当前所有 scope 的最早成功确认不足 15 分钟且最近同步不是失败／部分完成时才跳过 `refreshSource`／`syncGithub*`；缺失确认、任一 scope 未确认、达到 15 分钟，或最近一次同步 FAILED／PARTIAL／CANCELLED 时仍按既有规则刷新。它是页面进入的调度规则，不是 TTL，也不改变下表的 `refresh_interval_ms`／`ttl_ms` 或鲜度判定；10 分钟定时器、窗口重新可见与手动刷新仍按 Source 的 `refreshIntervalMs`／无条件执行。详见 [页面进入 15 分钟复用窗口（0068）](../../docs/design/page-entry-refresh-reuse-0068.md)。

## 6. 失败与重试

- 网络错误、临时文件锁等可重试错误采用退避策略。
- 授权失效需要提示用户重新授权，不应无限重试。
- 格式不支持应标记 UNSUPPORTED，避免高频重复失败。
- 失败不覆盖最后一次成功快照。
- 部分分页失败时，只把实际成功并持久化的范围标记为新确认；未刷新范围和对象保留旧确认时间并标明未覆盖。
- 游标只在持久化成功后推进。
- 重试应有上限和随机抖动，避免多个任务同时形成请求峰值。

## 7. 并发与资源控制

- 每个数据源限制并发。
- 每个独立采集身份只有一个 Source 实例；Collector 不在内部启动独立持久化通道。
- SQLite 写入应短事务、串行化或通过写入队列协调。
- 大文件解析采用流式或分块方式，避免一次性读入大量内容。
- Collector 必须支持取消和超时。
- UI 不等待所有 Collector 完成才展示已有数据。

## 8. 安全

- 外部文件和 API 响应均视为不可信输入。
- 对路径、文件大小、JSON 深度和字段长度做限制。
- 仅访问用户配置或明确支持的目录。
- 外部只读是语义只读：不得改变用户可观察的源码、暂存、引用、远端、GitHub 或 Agent 状态；工具自身不改变这些语义的缓存刷新可以发生，但应优先使用无副作用的读取方式并记录已知影响。
- Agent 采集为 metadata-only：不生成摘要，不从内容推断标题，不持久化或展示正文与工具输出。为定位元数据而必须瞬时解码包含正文的记录时，正文立即丢弃，不得进入日志、数据库或 UI。
- 不解析或持久化与功能无关的原始内容。
- 日志脱敏。

## 9. 测试要求

每个 Collector 至少测试：
- 来源不存在。
- 来源可用且有数据。
- 空数据。
- 重复扫描。
- 增量更新。
- 单条记录损坏。
- 版本/格式变化。
- 读取权限不足。
- 采集中断和恢复。
- 数据库写入失败后游标不前进。
- 批次在快照、事件、覆盖信息或游标任一步失败时整体回滚，游标不前进；成功提交后才计入覆盖范围并发布 UI 更新。
- 首次导入不生成伪造的历史活动。
- 时间未知的观察变化保持发生时间未知，不被采集时间替代。
- 成功但未变化的扫描只推进确认信息，不生成内容更新或活动。
- GitHub 部分分页失败只刷新实际覆盖范围，未覆盖对象保留旧确认时间。
- 时间与 TTL 边界测试：UNVERIFIED、FRESH、STALE；未变化成功确认重置计时；同步失败本身不立即变更鲜度。
- Source Health 与启用配置分离：DISABLED 不写入健康枚举；DETECTED 不持久化；未安装／暂不可达为 UNAVAILABLE + 原因；限流／请求失败归 Sync Result，只有健康检查确认不可访问才改变健康。
- 历史回填边界：仅有界导入 Git commit 历史，committer 时间作 occurred_at、导入时间作 collected_at、显式历史标记；不把 GitHub updated_at 当事件发生时间合格证。
- Git 分支／工作区证据：命名分支互切与分支↔分离 HEAD 才产生 checkout 变化；同分支 OID 变化／分离 HEAD 间 OID 变化不产生；工作区只有 `CLEAN`／`CHANGES`／`CONFLICTED` 类别转换产生事件，计数抖动不产生；所有事件 occurred_at 未知，只按检测显示。
- Git 变化基线：首次只建基线；未变化不产生事件；观察链缺失／失败／不支持／停用重启后该路径基线失效，恢复首次只重建基线；同 Project+Path 去重按确认的净转换实例，不永久绑定状态对；事件、基线／转换序号及同步批次任一步失败整体回滚、重试不重复；共享根、linked worktree 与路径移除按 ProjectPath 独立处理；不得声称分支删除、用户动作或文件级变化。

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

来源可用、本次同步被限流或请求失败、数据仍在 TTL 内因此为 FRESH，可以同时成立；这类请求失败属于 Sync Result，不会立即改变 Source Health 或把鲜度改成 STALE。成功的未变化扫描重置 TTL 计时，但不推进内容变化时间，不生成 ActivityEvent。部分同步按实际覆盖范围／对象分别计算鲜度。TTL 初始取内部声明值并在实现前以刷新周期与测试校准。缺少信息不能被解释为“已完成”“已删除”或“刚刚发生”。

### 4.7 发生时间证据

- Git commit 首次回填使用 committer 时间，不使用 author 时间；回填必须标记为历史证据。
- GitHub 只使用与事件严格对应的语义时间（如 `created_at`、`merged_at`）作为 `occurred_at`；通用 `updated_at` 不是事件发生时间。
- 仅由轮询快照推断、拿不到对应事件时间的变化，`occurred_at` 保持未知，只能按 `collected_at` 标为“检测到”。

## 5. 调度策略（初始建议）

| Collector | 初始策略 |
|---|---|
| Project Scanner | 启动时、用户手动扫描；后续可按目录变更优化 |
| Agent Collector | 1–3 分钟增量扫描，需实测资源消耗 |
| Git Collector | 3–5 分钟读取状态，支持手动刷新 |
| GitHub PR | 5–10 分钟，按 API 限流调整 |
| GitHub Issue | 10–15 分钟 |
| GitHub Repo | 30 分钟或按需（不采集远端 Branch，分支来自本地 Git） |

以上是初始建议值，不是硬性 SLA，也不能直接充当新鲜度阈值。V1 的刷新周期与鲜度 TTL 是按来源声明的内部固定默认值，须在实现前用真实测量与测试校准；Settings 不暴露可编辑的频率／TTL，只提供启用／停用与手动刷新。调整采集频率与判定过期是两件事，待两者关系有明确规则后再开放高级配置。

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

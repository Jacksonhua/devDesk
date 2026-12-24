# Agent Adapter 规范

**版本：** 1.4-draft
**已验证来源：** Codex、OpenCode、Claude Code、DSH（DeepSeek Harness）

## 1. 目标

为不同 AI Coding 工具提供独立、可替换的只读适配器，将可获取的会话元数据转换为 DevDesk 的统一 AgentSession 模型。

## 2. 基本原则

- Adapter 只读访问本地数据。
- 不启动、控制或向 Agent 发送任务。
- V1 严格 metadata-only：不生成摘要，不保存或展示消息正文、工具输出，不从首条提示或最后回复推断标题；只使用来源明确提供的元数据、显式标题和来源引用。
- 为定位元数据而必须瞬时解码包含正文的记录时，正文立即丢弃，不得进入日志、数据库或 UI；未来任何正文派生内容须另行隐私决策。
- 不假定不同工具使用相同的数据目录、格式或状态语义。
- 每个 Provider 独立检测、解析并报告健康状态；每个 Agent 来源由一个唯一 Source 实例持有启用配置、Source Health、Sync Result 与鲜度，AgentProvider 注册表只保存稳定 key、显示名与 Adapter 映射，不重复持有运行时状态（ADR-0019）。
- 版本或格式未知时明确报告，不猜测解析结果。

## 3. 建议模块结构

```text
adapters/
├── core/
│   ├── mod.rs
│   ├── adapter.rs
│   ├── detection.rs
│   ├── models.rs
│   └── errors.rs
├── codex/
├── claude_code/
├── opencode/
└── dsh/
```

## 4. 接口建议

```rust
pub trait AgentAdapter: Send + Sync {
    fn provider_key(&self) -> &'static str;

    async fn detect(&self) -> Result<DetectionResult>;

    async fn discover_sessions(
        &self,
        since: Option<DateTime<Utc>>
    ) -> Result<Vec<AgentSessionRecord>>;

    async fn health_check(&self) -> Result<HealthStatus>;
}
```

V1 不生成摘要，不保存或展示对话正文与工具输出；为定位元数据而必须瞬时解码包含正文的记录时，正文立即丢弃。若未来确有摘要等正文派生需求，应单独定义权限、范围和隐私策略。

## 5. 统一会话模型

建议标准化字段：
- provider_key
- external_session_id
- title（可空）
- working_directory（可空）
- started_at（可空）
- ended_at（可空）
- last_activity_at（可空）
- status（ACTIVE / COMPLETED / FAILED / UNKNOWN）
- source_reference（可空）
- source_updated_at（可空）

不能可靠映射的字段保留为空或来源扩展字段，不得根据文件名、时间或猜测生成虚假状态。
`status` 只表示最近一次可靠观察到的会话状态，只能使用来源证据支持的 `ACTIVE`、`COMPLETED`、`FAILED`、`UNKNOWN`：`FAILED` 仅在来源明确表达失败时使用，`UNKNOWN` 不表示失败；`COMPLETED` 不是终态，来源之后可靠证明同一 Session 恢复运行时可再次变为 `ACTIVE`，只有证据证明真实状态转换时才生成事件。不能从静默、时间流逝或文件消失推断状态。来源暂不可达或数据过期属于新鲜度叠加信息，不得反过来把上次可靠状态改写为未知。每个 Provider 的原生状态到这四个值的映射必须由其脱敏样本与解析测试固定，不能猜测。`working_directory` 是来源明确给出的观察字段；ProjectPath 是由用户确认的规范化工作副本根，二者不能混为一谈。Adapter 的 DTO 与持久化映射以 DATA_MODEL.md 为权威，不各自漂移。

## 6. 项目关联

只使用来源中明确的工作目录等证据，与用户确认的 ProjectPath 做规范化匹配。ProjectPath 是 Git 工作树顶层或用户确认的非 Git 根；同一 Project 内不重复，同一目录可由用户显式加入多个 Project；每个 linked worktree 各自独立。

- 工作目录精确命中唯一归属的已确认 ProjectPath，或唯一归属于某个已确认根（如 monorepo 子目录）：可自动关联。
- 命中多个 Project，或只能靠共享 Git common dir 等弱证据推断 worktree／仓库关系：只给候选，由用户确认，不自动关联。
- 无候选：保持未关联；子目录不创建新 ProjectPath。
- 不因目录暂时不存在就删除会话或项目。

## 7. 增量与去重

推荐唯一约束：`UNIQUE(provider_id, external_session_id)`。

增量策略依来源而定：
- 优先利用更新时间或稳定游标。
- 无游标时使用文件修改时间和有限回看窗口。
- 文件修改时间不能作为 Session 身份。
- 内容变化后更新快照，但不要重复生成同一事件。
- 游标只在写入成功后推进。

## 8. Provider 健康状态

Provider 健康与兼容状态归属其唯一 Source 实例，只取：
- `AVAILABLE`
- `UNAVAILABLE`（附原因，例如未安装、路径暂不可达）
- `PERMISSION_DENIED`
- `UNSUPPORTED`
- `ERROR`
- `UNKNOWN`

启用／停用是独立配置叠加层，不是健康枚举；`DETECTED` 只是瞬时检测结果，不持久化为健康值。它们不是 AgentSession 的生命周期状态，也不包含鲜度叠加值。限流或请求失败属于 Sync Result；只有健康检查也确认来源不可访问时才改变 Source Health。UI 仍必须区分“未安装或不可达”“未授权”“格式不支持”和“采集失败”。

## 9. 各 Provider 的实施策略

### Codex
**第一验证目标。** 先确认当前安装方式、实际数据目录、会话文件格式和版本差异。使用样本文件建立解析测试与状态映射表；不把某一版本的目录结构视为永久稳定 API，不为凑齐 ACTIVE／COMPLETED／FAILED 而推断。

### OpenCode
**第二验证目标。** 确认用户实际使用的版本和数据存储模式。若数据位于本地数据库，使用只读连接／只读快照并注意活动 WAL，不查询正文表；不要在未知 Schema 上写入。其状态映射以验证过的版本与脱敏样本为准。

**0021 实现（已固定到 OpenCode Desktop 2.4.1）：** CLI `opencode v2.4.1`，数据库 `~/.local/share/opencode/opencode.db`，通过 SQLite 原生只读 WAL 连接读取 `session_v2` + `project` 的白名单元数据（不查询 `session_message`／`session_part`／`blob`／凭据表）。`directory` → working_directory，显式 `title` → title，`time_created` → started_at，`time_updated` → last_activity_at，空闲时 `time_idle` → ended_at。状态：`time_busy > time_idle` → ACTIVE（busy）；空闲 `idle_outcome=succeeded|failed|interrupted` → COMPLETED／FAILED／UNKNOWN（后者不映射为失败，单独保留 `idle:interrupted`）；缺少 outcome 证据不推断。该 Provider 用 snapshot 状态观察接入 0019：首次建基线无活动，之后只在实际 status 变化时写统一的 AGENT_SESSION_* Activity，不含追加历史游标。`source_group_key` 来自 OpenCode 自己的 project，名称显示显式 name 或 worktree basename，不创建 DevDesk Project 关联。详见 [OpenCode Adapter（0021）](../../docs/design/opencode-adapter-0021.md)。

### Claude Code
**第三验证目标。** 先确认本机数据位置、会话记录格式和项目关联字段。其记录可能把正文与元数据交织，需严格限制读取和立即丢弃正文；只提取会话元数据，只有来源显式状态才映射到标准状态，否则为 UNKNOWN。

**0022 实现（已固定到 Claude Code 2.1.185）：** 读取 `~/.claude/projects/**/*.jsonl`，仅顶层白名单 `type/sessionId/cwd/version/timestamp/aiTitle`；message/tool/attachment/lastPrompt/error 文本瞬时读出后丢弃，不入库/日志/UI。`sessionId` 为外部身份，不取文件名；`ai-title.aiTitle` 是唯一标题来源，缺失为空；`cwd` → working_directory 并用显式 cwd 路径键/basename 做来源分组标签；最早时间戳 → started_at，最新 → last_activity_at，无可靠结束时间。已验证记录不含会话级显式状态，因此一律 UNKNOWN（`stop_reason`、`turn_duration`、`isApiErrorMessage` 均非会话状态）；缺失版本或未验证版本跳过并报告 PARTIAL。损坏/截断行跳过但保留有效记录、8 MiB 行上限、权限/不可读走 Source 独立失败。详见 [Claude Code Adapter（0022）](../../docs/design/claude-code-adapter-0022.md)。

### DSH
DSH 在本产品语境中指 DeepSeek Harness。

**DSH 实现（已固定到 DSH Desktop 0.3.0-rc.4，migration 0021）：** 版本探测使用桌面安装自带的 `resources/runtime/cli/bin/dsh.cmd --version`（只读取版本），仅接受精确版本 `0.3.0-rc.4`；版本不同报告 `dsh-version-unsupported`（Source Health `UNSUPPORTED`）。会话位于 `%USERPROFILE%\.dsh\sessions\<编码后的工作区>\<id>\session.v4.jsonl.zstd`（`DSH_HOME` 可覆盖根目录）；只解码**第一行** `type="session"`、`version=4` 的会话头，白名单字段 `id`、`createdAt`、`cwd`、`origin`。与 DSH 侧栏口径一致，`origin=subagent` 与 `origin=side` 不作为用户会话入库（其余文件计入 `files_seen`）。按显式 `cwd` 的路径键与 basename 建立来源分组（只显示标签，不创建 DevDesk Project）。标题与最近活动只读 DSH 自己的 `storages/session_projcache/sessions/<id>.json` 中两个白名单投影行：`rows.title.val`（DSH 已接受的客户端可见标题，含用户重命名、标题 provider 或确定性 fallback）和 `rows.sessionListMetadata.val.lastPromptAt`（最近一次人工 prompt 的时间）；`titleInput`、preview、systemSections、消息/工具投影和其余行不进入类型化 DTO、不保存、不输出。缓存缺失或损坏时标题与最近活动为空，不丢会话。已验证 v4 会话头没有可用的统一会话级状态，全部保持 `UNKNOWN`，不写 status observation、不生成 AGENT Activity。详见 [DSH Adapter 设计](../../docs/design/dsh-adapter.md) 与 [ADR-0025](../adr/0025-dsh-metadata-only-agent-provider.md)。

## 10. 测试与兼容

每个 Adapter 应提供脱敏样本和解析测试，覆盖：
- 新版本和旧版本样本。
- 缺失字段。
- 空会话。
- 截断或损坏文件。
- 重复扫描。
- 增量更新。
- 不可访问目录。
- 大文件和异常字段长度。
- 包含正文和工具输出的记录不被保留、记录到日志或展示，显式标题之外不根据内容推断字段。
- 未变化扫描只推进最后确认信息，不产生内容更新或活动事件。
- 状态映射表：ACTIVE／COMPLETED／FAILED／UNKNOWN；FAILED 仅显式来源，UNKNOWN 不表示失败，完成不是终态，证据支持的真实状态转换才生成事件。
- 路径关联：精确匹配、monorepo 唯一祖先、多个 Project 候选、相同仓库的不同 worktree、目录暂时不可访问；不得按弱证据自动关联。

测试样本不得包含真实 Token、个人隐私或完整敏感对话。

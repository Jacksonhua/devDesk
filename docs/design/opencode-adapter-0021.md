# 0021 — OpenCode Adapter（OpenCode Desktop 2.4.1）

- 日期：2026-12-24（Asia/Shanghai）
- 范围：第二个 Agent Provider 接入现有的唯一 Source、Agents 列表、项目关联、TaskLink、状态/Activity 链路；不新增页面 Provider 特判，不读取消息/工具输出。

## 探测与数据位置

- 已验证 CLI：`$LOCALAPPDATA\Programs\ai.opencode.desktop\resources\opencode-cli.exe --version`
  返回 `opencode v2.4.1`；本机桌面版安装目录为 `%LOCALAPPDATA%\Programs\ai.opencode.desktop`。
- 支持矩阵当前只有精确版本 `2.4.1`。未验证版本在原 Source 上报告 `UNSUPPORTED` 与 `opencode-version-unsupported`，不影响其他来源；不把旧内部 Schema 当永久契约。
- 会话数据库位于用户 Home 下的 `.local/share/opencode/opencode.db`（支持 `XDG_DATA_HOME` 覆盖数据根）。它由 OpenCode 桌面版维护；DevDesk 仅以 `read_only(true)` + `busy_timeout` 打开，不复制主文件当完整数据、不 checkpoint、不运行迁移、不写源库。活动的 `-wal`/`-shm` 通过 SQLite 的普通只读 WAL 视图读取。
- 迁移 `0019_opencode_agent_source.sql` 只向 DevDesk 自己的 `agent_providers`/`sources` 登记静态 `opencode` Provider 与唯一 `agent_opencode` Source（enabled、health=UNKNOWN、当时内部 TTL=300000）；0034 终值为周期 300000、TTL 900000，见 [0034 校准记录](performance-ttl-calibration-0034.md)。不触碰 OpenCode 的表。

## 白名单读取与映射

唯一查询是 `session_v2` 元数据列加其 `project` 的 `name`/`worktree`：`id`、`title`、`directory`、`project_id`、`time_created`、`time_updated`、`time_busy`、`time_idle`、`idle_outcome`。不查询 `session_message`、`session_part`、`blob`、`account`、`credential` 或其他正文/凭据数据。

| 来源字段 | AgentSession 字段 |
|---|---|
| `session_v2.id` | `external_session_id`（内部 UUID 仍由 DevDesk 创建） |
| `session_v2.title`（来源已有显式非空列，缺失/空白保持空，不从消息推断） | `title` |
| `session_v2.directory` | `working_directory`（之后才由 0018 规范化匹配 ProjectPath） |
| `time_created`（毫秒） | `started_at` |
| `time_updated`（毫秒） | `last_activity_at`（来源修改时间，不等同于用户操作或活动发生时间） |
| `time_idle`（空闲时） | `ended_at`；重新 ACTIVE 时清空 |
| 来源自带的 `project_id` + `project.name`／`worktree` | `source_group_key`／`source_group_label`（有显式名称用名称，否则 worktree basename；不复用 DevDesk Project 关联） |

### 状态映射（固定于 2.4.1 的实证语义）

| 原生证据 | 标准状态 | `status_native` | 发生时间来源 |
|---|---|---|---|
| `time_busy` 存在且晚于 `time_idle`（或尚无 idle） | `ACTIVE` | `busy` | `time_busy` → `opencode_time_busy` |
| 空闲、`idle_outcome='succeeded'` | `COMPLETED` | `idle:succeeded` | `time_idle` → `opencode_time_idle` |
| 空闲、`idle_outcome='failed'` | `FAILED` | `idle:failed` | `time_idle` → `opencode_time_idle` |
| 空闲、`idle_outcome='interrupted'` | `UNKNOWN` | `idle:interrupted` | `time_idle` → `opencode_time_idle` |
| 无时间证据或未知 outcome | 保留或 `UNKNOWN` | 无 | 无 |

`interrupted` 不映射为 FAILED（原生有独立 failed 语义）；未知 outcome 不生成结论。该快照里只有当前状态、没有可靠事件历史时可验证的最新观察才写入。状态观察作为 snapshot 类型接入 0019：首次完整扫描保存当前状态与基线但不写 Activity；之后每次 snapshot 与持久化 status 比较，只有状态不同才产生同构的 `AGENT_SESSION_STARTED`／`COMPLETED`／`FAILED`／`INTERRUPTED` 事件。事件 token 用状态标记＋对应源时间戳去重；没有 0019 追加式文件游标，`status_processed_count=0`。状态观察失败不覆盖上次可靠状态。

## 复用行为

- `adapter_for` 新增 `opencode`；`AgentAdapter` 增加 Provider 自己的 session scope key/label（`opencode_sessions` / `OpenCode 会话数据库`），`refresh_agent_adapter` 使用该 scope 与 `opencode-sync-failed` 等 Provider 前缀错误码。错误经统一 Source Health/SyncRecord/新鲜度保存，不会写其他来源。
- 所有 Session 行（包括子会话 `parent_id` 非空）作为来源实际存在的 session 入库；同 Provider 内按 internal/external 唯一。重复扫描幂等，已有行在源缺失时绝不删除。
- 项目关联、候选确认、归档/合并迁移、TaskLink、Activity 页面均复用 0018/0019/0020 的通用实现；Agents 页只去掉 Codex 专属文案，增加 OpenCode native label 展示，没有按 Provider 特判列表。
- 数据形状不在已验证 schema 时读取报 `opencode-database-unreadable`/`opencode-schema-unsupported` 并保留旧快照；独占锁占用等待超时后同样失败，解锁可恢复；读只使用 metadata 列。

## 验证

- `tests/opencode_adapter.rs`：在单独的写连接保持未 checkpoint 的 live WAL 上读取（主库/WAL 字节在扫描前后完全不变）；五类状态与无证据；群组 label；显式标题 trim/缺失；正文探针不进入结果；不验证 schema 不创建表；数据库独占锁失败并解锁恢复。
- 单元测试：版本解析/支持矩阵；`time_busy > time_idle`、succeeded/failed/interrupted 与缺失 outcome 的映射；真实 fixture 无正文探针。`agents.rs` 端到端快照刷新：首次基线无 Activity、COMPLETED→ACTIVE→COMPLETED、未变化不重复、FAILED/Unknown、源数据库消失时保留上次状态并记录 Failed sync。
- 2026-12-24 本机只读探测：CLI `AVAILABLE` / `2.4.1`；OpenCode 数据库有 75 个 session_v2 行、10 个原生 project，扫描成功生成 75 个会话、74 COMPLETED + 1 UNKNOWN（`idle:interrupted`）、全部有原生项目分组，0 sync error。该探测只输出聚合计数，不输出标题、目录或正文。

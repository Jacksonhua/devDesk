# 0022 — Claude Code Adapter（Claude Code 2.1.185）

- 日期：2026-12-24（Asia/Shanghai）
- 范围：第三个 Agent Provider 接入共享的 Source / Agents 列表 / Project 关联 / TaskLink / 状态与 Activity 链路。

## 探测与数据位置

- 已验证 CLI 输出 `2.1.185 (Claude Code)`（Windows 上解析 PATH 中 Claude 安装入口或对应的 `claude.exe`）；支持矩阵当前仅精确版本 `2.1.185`。未验证版本 Source Health 为 `UNSUPPORTED`，原因 `claude-version-unsupported`，不影响其他 Provider。
- 数据位置为 `%USERPROFILE%\.claude\projects`（可用 `CLAUDE_CONFIG_DIR` 覆盖根目录）。递归读取 `.jsonl`，兼容 Claude 的会话子目录；不读取 `.claude.json`、`history.jsonl`、settings、plans、shell/snapshot 环境、凭据或任何非 `.jsonl` 文件。
- Migration `0020_claude_code_agent_source.sql` 只在 DevDesk 自己的 `agent_providers`/`sources` 登记静态 `claude_code` Provider 与唯一 `agent_claude_code` Source（当时内部 TTL 300000）；0034 终值为周期 300000、TTL 900000，见 [0034 校准记录](performance-ttl-calibration-0034.md)。不创建/修改 Claude 文件。

## 最小白名单字段

每条 JSONL 只反序列化顶层判断字段：`type`、`sessionId`、`cwd`、`version`、`timestamp`、`aiTitle`（仅 `type=ai-title`）。`message`（含 content/tool results）、`attachment`、`lastPrompt`、`toolUseResult`、`system.content`（含 away_summary）、`error` 文本、`file-history-snapshot.snapshot` 等不进入 DTO、数据库、日志或 UI；行缓冲仅在解析当前行时瞬时存在，随后丢弃。内容探针测试覆盖正文、工具输出与 API 错误文本。

- 身份：来源显式 `sessionId`，绝不从文件名推断（fixture 的文件名故意不等于 session id）。
- 标题：仅来源 `ai-title` 记录的 `aiTitle` 字段；显式空值/缺失保持空，不读取 `lastPrompt` 或消息推断。超长标题不截断、不采纳。
- 工作目录：显式 `cwd`；不修改或创建其对应 DevDesk Project，后续仍由 0018 的规范化匹配处理。
- 时间：`timestamp` 解析成 UTC 毫秒；最早值 → `started_at`，最新值 → `last_activity_at`；没有可靠来源的会话结束时间，`ended_at` 保持 NULL。`file-history-snapshot` 等没有 `sessionId` 的辅助记录忽略。
- 来源项目：仅用该来源显式 `cwd` 的路径键与 basename 做 Agents 分组标签（如 `claude-demo`）；不因此创建或改动 DevDesk Project。
- 记录版本：只接受已验证的 `version=2.1.185`；同一会话记录缺失版本、混合多个版本或出现未验证版本时跳过该会话并报告 `claude-record-version-unsupported`（源同步为 PARTIAL），不猜测结构。

## 状态与 Activity

Claude Code 2.1.185 的已检查记录没有可验证的会话级生命周期状态字段；`end_turn`/`stop_reason`、`system/turn_duration`、`isApiErrorMessage`、出现结束记录或静默都不能证明会话 completed/failed。因此所有 session 保持 `UNKNOWN`，不生成 `status_native`／`status_observed_at`，不制造 Activity 转换；统一时间线和其它 Provider 不受影响。fixture 特意包含 `stop_reason=end_turn`、`turn_duration`、API error 与 `isApiErrorMessage` 记录，断言仍为 UNKNOWN 且 Activity 为空。

## 读取健壮性

- 损坏或截断的 JSONL 行跳过并计为该文件异常，其余有效记录/元数据仍保存；源同步记录 PARTIAL 与 `claude-transcript-partial`，不会把部分解析当作完整成功。空文件/无 `sessionId` 的辅助记录不误报为会话。
- 单行长度上限 8 MiB；超限行不分配无限内存，丢弃该行并标记部分异常，后续行继续。合法的 500 KB 大内容行能被跳过读取而不保留内容。
- 未找到 `.claude/projects`、文件不可读、源不可达、权限拒绝等分别走统一 Source Health / Sync 结果；既有 Session 不删除、不把缺失当删除。
- 复用唯一 Source、幂等 upsert（`(provider_id, external_session_id)`）、批次事务、0018 项目关联/候选确认/归档合并与 TaskLink。无新增 UI Provider 特判；Agents 页继续用通用来源分组与标准状态展示。

## 验证

- `tests/claude_code_adapter.rs`：正文/工具/错误探针不进入结果；显式 `aiTitle`、cwd、version、最早/最新时间与分组；文件字节扫描前后不变；损坏/截断行部分成功且不丢有效元数据；500 KB 大内容行；缺失 cwd/title/时间保持为空；缺失/不支持版本被跳过并报错。
- 模块单元测试：CLI 版本解析/支持矩阵、标题 trim/长度边界、分组标签。
- `agents.rs` 端到端测试：真实结构经共享 `refresh_agent_adapter`/仓储后状态为 UNKNOWN、无 Activity、Source coverage key 为 `claude_code_sessions`、其他 Provider 不受影响。
- 2026-12-24 本机只读探测：CLI `AVAILABLE` / `2.1.185`；9 个 Claude session、9 个有 cwd/started/last_activity、2 个有来源显式标题、4 个 cwd 分组、全部 UNKNOWN、0 AGENT Activity、sync Succeeded。只输出聚合计数，未输出标题/目录/正文。

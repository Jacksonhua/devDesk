# 0017 — Codex Adapter 完整纵向切片

- 日期：2026-12-23
- 范围：Codex 桌面应用内置 CLI 的只读元数据来源、迁移、唯一 Source、 Agents 页面。
- 不做：Project 关联 UI（0018）、状态变化 Activity（0019）、打开或控制 Codex（另见 0057）。

## 数据与来源

- Migration `0015_agent_sessions.sql` 新增 `agent_providers` 与 `agent_sessions`。Provider
  只存静态注册元数据；每个 Provider 的 enabled/健康/同步/鲜度仍只由 `sources` 中唯一的
  `AGENT` Source 持有。新的 Codex Source 为 `agent_codex`；旧库若已经有一个 `provider_key=codex`
  的 Agent Source，则迁移保留它而不新增重复行。
- `agent_sessions` 保存来源明确的 `external_session_id`（Codex rollout 的 `payload.id`）、
  可空标题、工作目录、来源引用、可空时间与标准状态；`project_id` 暂为空。唯一约束是
  `(provider_id, external_session_id)`。没有摘要、正文或工具输出列。
- Codex 适配器只读每个 `sessions/**/rollout-*.jsonl[.zst]` 的首条 `session_meta` 记录。首行
  有界读取（≤512 KiB）；曾解析的旧版元数据结构固定了支持版本白名单。`payload.id` 是会话
  身份，`payload.session_id` 只是根线程引用，不能用作唯一键。`cwd` 存入工作目录；可解析的
  `payload.timestamp` 存为开始时间；`title`、`ended_at`、`last_activity_at` 缺失保持空，
  `status` 始终 `UNKNOWN`。`session_index.jsonl` 的 `thread_name` 不当作显式标题。
- 版本检测优先找 MSIX 桌面包内置的 `app/resources/codex.exe`（按包版本目录选择最新的，
  也回退 PATH 的 `codex`），只用 `--version` 探测。若数据目录不可用、CLI 缺失、权限不足、
  版本不在已验证范围，Source Health 分别给出 `UNAVAILABLE` / `PERMISSION_DENIED` /
  `UNSUPPORTED`（或 `ERROR`）；不会猜测解析未知版本。
- 已知验证边界：预检读取了本机 70 个实际会话文件的结构（它们来自 8 个较旧 alpha 版本），
  并且当前安装 CLI `0.180.0-alpha.5` 能通过版本探测；仓库中的 fixture 是脱敏合成数据，
  不是用户的会话。当前版本尚未用实际生成的会话样本追加验证，报告不把这部分说成已完成。

## 同步语义

- `refresh_source` 先做健康检查并记录 Health；只有可用时才收集。收集包括扫描文件、
  解析白名单元数据，之后在一个短事务中 upsert 会话、写一条 Sync Record 与一个
  `codex_sessions` coverage scope。
- 首次发现只建基线，不写 `ActivityEvent`。未变化的成功扫描只推进 `collected_at`，不推进
  `updated_at`；内容变化才推进 `updated_at`。单次没有看到的旧行不会被删除。
- 有坏文件时保留可读文件为 `PARTIAL` 并记录错误；全部失败是 `FAILED`，不推进
  coverage 确认。健康检查失败本身记录 `FAILED` 同步，不覆盖旧会话或可信的旧确认时间。
  文件级错误只保存固定原因码/通用消息，不把原始行或 serde 错误写入日志/数据库/UI。

## Agents 页面

- 页面路由 `/agents` 替换原 `ModulePlaceholder`。`list_agents` IPC 返回
  `AgentProvider[]`，每个 Provider 带自己的 Source 视图与按来源时间排序的真实 Session。
- Provider 卡片分别显示 Health、Freshness、最新 Sync Result、最近成功确认，并提供刷新来源
  与启用/停用（复用既有 Source API）。不可用、权限被拒绝、不支持、空数据和已停用分别表达。
- 会话账本展示显式标题（有则显示）、Session ID、工作目录、来源时间与状态；缺失字段显示
  “未提供”，`UNKNOWN` 不作为失败。沿用 Graphite Ledger / Daylight Paper token 和窄屏布局。
- 本次**未**加入打开会话、用目录启动 Codex 或 Project 跳转，也没有加入 Provider 的“打开
  Codex”。这些按约定留在 0057（并依赖 0018 的已确认 Project 关联）。

## 验证

- Agents 单元/持久化测试 7 项：版本白名单、版本输出解析、元数据白名单与 probe 排除、
  0.180 fixture、zstd 扫描、幂等确认时间、缺失文件保留、部分同步。
- `database.rs` 6 项；`diagnostics` 6 项；`git_commit_history` 18 项；`github_repos` 18 项；
  `project_path_lifecycle` 12 项；`project_repo_associations` 12 项；`projects` 17 项；
  `sources` 10 项；`tasks` 39 项。旧 schema 表清单、migration 版本 15 与新增 Agent Source
  种子均已同步。
- 前端 `AgentsPage.test.tsx` 5 项；受影响前端测试（AgentsPage、App.navigation、App、
  Projects、StartupRecovery、Tasks）共 6 文件 / 135 项通过；`pnpm --dir apps/desktop build`
  通过（只有既有 chunk size warning）。
- `cargo fmt --all -- --check` 通过；`cargo clippy --all-targets -- -D warnings` 通过。
- 使用独立 `CARGO_TARGET_DIR=F:\AI_space\devdesk-targets\0017`（不在 `%TEMP%`），
  `CARGO_PROFILE_DEV_DEBUG=0`。
- 最终 main 合并树全量 Rust 测试通过；受控前端全量 `--maxWorkers=2 --testTimeout=20000`
  为 33 文件 / 469 项通过；`pnpm --dir apps/desktop build` 通过。用真实本机 Codex 目录做只读
  探测：Health = `AVAILABLE`、CLI = `0.180.0-alpha.5`，`files=70 parsed=70 failed=0`。
- 真实窗口复核见下节；当前环境没有 `0.180.0-alpha.5` 实际生成的会话，只有
  已验证旧版本结构、真实目录解析结果和脱敏 fixture。当前版本新样本仍属于后续验收
  限制，不应被误报为已经完成。

## 真实窗口复核（2026-12-23 22:42）

使用隔离 QA 配置（identifier `com.devdesk.desktop.qa0017`、
`appDirectoriesOverride=<TEMP>\devdesk-0017-qa-app`）构建 debug Tauri exe，QA 数据库由
生产库的 SQLite backup 复制；生产数据库未被本次复核写入。

- 在真实 WebView2 窗口点击侧栏 `Agents`，初始显示 Provider 健康 `UNKNOWN`、鲜度
  `UNVERIFIED`、0 个会话，并明确提示来源尚待检查。
- 点击真实 `刷新来源` 后，页面变为 `AVAILABLE / FRESH / SUCCEEDED`，显示 70 个会话；
  会话行使用真实元数据，全部为 `UNKNOWN`、标题空，来源时间与工作目录来自来源数据。
- 关闭并重新打开 QA 窗口后，Health/Freshness/70 个会话仍从数据库中恢复，不需要再次
  刷新即显示已确认来源；再次点击刷新也只推进确认时间，没有新增重复会话。
- 窄屏 760px 首次复核发现 Provider 操作区（启用/刷新）与标题挤在同一行；已加宽布局
  换行规则并重新构建复查，操作区独占一行、标题与状态不再重叠。
- 脱敏截图：[1280 宽屏顶部（保留来源状态与计数）](evidence/agents-0017-real-window-wide.png) ·
  [760 窄屏顶部（修复后）](evidence/agents-0017-real-window-narrow.png)。截图裁剪在会话
  明细行之前，避免把真实 Session ID／工作目录写入仓库；未脱敏原始截图只保存在本机
  `F:\AI_space\devdesk-targets\0017-real-window-evidence\` 供人工复核，不提交。

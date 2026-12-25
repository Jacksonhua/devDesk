# DSH（DeepSeek Harness）Adapter

- 日期：2026-12-24（Asia/Shanghai）
- 范围：第四个 Agent Provider —— 本机 DSH Desktop 0.3.0-rc.4，只读会话元数据接入现有 Source / Agents / Project 关联 / TaskLink 链路。
- 迁移：`apps/desktop/src-tauri/migrations/0021_dsh_agent_source.sql` 只向 DevDesk 自己的 `agent_providers`、`sources` 注册静态 Provider `dsh` 与唯一 Source `agent_dsh`（enabled、UNKNOWN、当时 TTL 300000）；0034 终值为周期 300000、TTL 900000，见 [0034 校准记录](performance-ttl-calibration-0034.md)。不创建或修改任何 DSH 文件、数据库或配置。

## 探测与数据位置

- 运行中桌面应用版本与安装自带 CLI 均为 `0.3.0-rc.4`（`resources/runtime/cli/bin/dsh.cmd --version`）。受支持版本目前**只精确接受 `0.3.0-rc.4`**；其他版本报告 `dsh-version-unsupported`（Source Health `UNSUPPORTED`），不影响其他 Provider。
- DSH 会话根目录为 `%USERPROFILE%\.dsh\sessions`（`DSH_HOME` 可覆盖根目录）；每个会话是 `sessions/<编码后的工作区>/<id>/session.v4.jsonl.zstd`。
- 本机只读探测（2026-12-24）：105 个 `.zstd` 文件均为 `version: 4`、`type: "session"` 的会话头；`origin=subagent` 81 个、无 `origin` 的顶层会话 24 个；5 个 `cwd` 工作区。24 个顶层会话中，DSH 自身 accepted title 有 23 个、`lastPromptAt` 有 23 个。
- DSH 自己的 session list（`dsh-api-session-controller/src/list.ts`）把 `origin=subagent` 与 `origin=side` 排除在侧栏之外；DevDesk 采用相同口径，只把顶层（非 subagent/side）会话入库。被排除的会话仍计入 `files_seen`，不计作失败。

## 最小白名单字段

只解码会话文件的第一行，并将首条记录按以下白名单反序列化：

- `type` 必须为 `"session"`，`version` 必须为 `4`；否则跳过该文件并报告部分失败（`dsh-session-invalid` / `dsh-record-version-unsupported`）。
- `id` → `external_session_id`（trim 后非空、≤256 字节）。
- `createdAt` → `started_at`（UTC 毫秒；仅接受正数）。
- `cwd` → `working_directory`（来源显式给出的路径，不验证、不创建、不修改；trim 后非空）。
- `origin` 仅用于排除 `subagent` / `side`；不保存原生状态。

首行之后的 event / message / tool / 正文行不解码、不入库、不写日志、不出现在 DTO/UI。Zstandard 以流式解压器只读取第一行，并有 512 KiB 行长度上限。原文件只读打开，扫描前后字节不变。

## 标题与最近活动

DSH 把客户端可见标题与元数据保存在独立的投影缓存文档 `~/.dsh/storages/session_projcache/sessions/<id>.json`。只读取其中两个白名单位置（要求 `record.rows` 存在；其他行全部忽略）：

- `rows.title.val`：DSH 已接受的客户端可见标题（来源可为用户显式重命名、标题 provider 或 DSH 内置 fallback）。trim 后非空、≤120 字节、不含控制字符才采纳；缺失/无效保持空，不截断、不生成标题。
- `rows.sessionListMetadata.val.lastPromptAt`：DSH 投影的最近一次人工 prompt 时间（UTC 毫秒，正数）→ `last_activity_at`。

**明确不读取**：`titleInput`（首个 eligible 人类消息原文）、`preview`、`sessionListMetadata` 以外的消息/工具投影、`workingDirectory` 以外的缓存字段、任何 event/message 正文。投影缓存缺失或损坏只令标题/最近活动为空，不丢会话、不把 Source 标为失败。当前本机 24 个可见会话中 23 个有标题和最近活动（1 个无）；该读取不访问 DSH 的 SQLite，也不使用 `state` 或 rollout 正文字段。

## 来源分组与显示

- `source_group_label` = 显式 `cwd` 的末级目录名；`source_group_key` = `cwd` 的规范路径键（与 DevDesk 其他来源同一 `path_key`）。
- 这只是 Agents 会话列表的来源分组标签，**不创建、不修改 DevDesk Project**；Project 关联仍走既有的显式/自动关联规则，候选需用户确认。
- `source_reference` 记录相对 DSH home 的文件引用（不含正文）。`ended_at` 保持 NULL；`last_activity_at` 仅来自上述 `lastPromptAt`。

## 状态与 Activity

DSH v4 会话头没有经本机验证的统一会话级生命周期字段；`origin`、`isSeeded`、`delegationDepth`、`agentPreset` 都不是状态。全部会话保持 `UNKNOWN`，不写 status observation / status_native / status_observed_at，不生成 AGENT Activity，不影响其他 Provider。以后若增加状态映射，必须先有 DSH 版本对应的显式状态证据与脱敏样本。

## 读取健康与部分失败

- 版本探测：使用桌面安装自带启动器 `resources/runtime/cli/bin/dsh.cmd --version`，只解析一行版本输出，限 60 字节；失败分为 `dsh-cli-missing`（UNAVAILABLE）、`dsh-cli-permission-denied`（PERMISSION_DENIED）、`dsh-cli-probe-failed` / `dsh-cli-version-unreadable`（ERROR）、`dsh-version-unsupported`（UNSUPPORTED）。
- 缺失 `sessions` 目录报告 `dsh-sessions-unavailable`（UNAVAILABLE，不创建目录、不编造会话）。
- 坏文件（空/非 zstd/首行超限/类型或版本不对等）计入 `failed_files` 并报告第一个原因，其余有效会话继续入库；源同步结果为 PARTIAL，不把部分解析当作完整成功。
- 重复 `id` 跳过重复文件并报告 `dsh-session-duplicate-id`。
- 复用唯一 Source、幂等 upsert (`(provider_id, external_session_id)`)、批次事务、既有 Project 关联/TaskLink；不新增表，不建 DSH 文件/目录。

## 打开方式

- DSH 有桌面应用：默认走**桌面应用**，`open_agent_app('dsh')` / 默认 `open_agent_session` 只启动已安装的 `DeepSeek Harness.exe`（固定引用、无参数、关闭 stdio，不打开指定会话、无 session 深链）。
- 详情 Drawer 仍显示桌面应用与 CLI 两个通道：桌面可用时按默认；CLI 返回 `dsh-cli-desktop-managed`（DSH 的 `desktop` profile 由 Electron 应用独占管理，当前没有经过验证的 CLI 继续会话入口，不自造 `--resume` 参数）；指定目录打开返回 `agent-directory-unsupported`。这两个不可用原因如实显示，不静默切换。
- 打开动作只在用户显式点击时发生；预检与扫描不启动外部应用。

## 测试与验证

- `apps/desktop/src-tauri/tests/dsh_adapter.rs`（5 个集成测试）：只读白名单与 subagent/side 排除；正文/工具/titleInput/preview 探针不出现在结果/调试输出；扫描前后字节不变；缺失或损坏的投影缓存只令标题/活动为空；不支持版本/坏文件部分失败且保留有效会话；缺失 sessions 目录诚实报告；Windows 假 CLI 探测验证版本通过、未验证版本拒绝、缺失启动器 UNAVAILABLE。
- 模块单测：版本解析/支持矩阵、工作区目录名分组边界。
- `external_open::tests`：DSH 默认桌面计划（无参数、非控制台）、CLI 不可用原因、目录不支持、缺失桌面不回退 CLI、readiness 双通道。
- 迁移/来源测试：`sources.rs`、`database.rs`、`diagnostics.rs` 及其余硬编码 migration 数量断言更新到 21。

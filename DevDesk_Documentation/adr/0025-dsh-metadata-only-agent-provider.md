# ADR-0025：DeepSeek Harness（DSH）只读 Agent Provider

- **状态：** Accepted
- **日期：** 2026-12-24
- **相关：** ADR-0011（metadata-only）、ADR-0016（会话状态证据）、ADR-0024（所有 Provider 用户显式打开）

## 背景

此前 AGENTS.md 与产品文档把 DSH（DeepSeek Harness）仅有作候选占位，因为其具体版本与只读数据契约未验证。2026-12-24 对本机 DSH Desktop **0.3.0-rc.4** 做了只读探测，确认了版本、会话头、投影缓存位置与可见会话口径；用户要求把 DSH 作为第四个 Agent 来源接入。

## 决定

### 已固定的版本与只读契约

- 受支持版本精确为 **`0.3.0-rc.4`**（桌面应用与安装自带 `resources/runtime/cli/bin/dsh.cmd --version` 一致）；版本探测只读取版本并在不匹配时报告 `dsh-version-unsupported`。版本白名单与 `external_open` 独立，打开入口不按元数据版本白名单阻断。
- 迁移 `0021_dsh_agent_source.sql` 只在 DevDesk 自己的 `agent_providers` / `sources` 注册静态 Provider `dsh`（显示名 DeepSeek Harness）与唯一 Source `agent_dsh`；不建新表、不改 DSH 任何文件/数据库/配置。
- 会话位于 `%USERPROFILE%\.dsh\sessions\<encoded-workspace>\<id>\session.v4.jsonl.zstd`（`DSH_HOME` 可覆盖根目录）。**只解码首行 `type="session"`、`version=4` 的会话头**，白名单 `id`、`createdAt`、`cwd`、`origin`；不读取 message/event/tool 正文，不写日志/数据库/UI。
- 与 DSH 自己的 session list 一致，`origin=subagent` 与 `origin=side` 不作为用户侧栏会话入库（仍计入 `files_seen`）；顶层会话才入库。
- **标题与最近活动只读 DSH 自己已接受的投影缓存** `~/.dsh/storages/session_projcache/sessions/<id>.json` 中的 `rows.title.val` 与 `rows.sessionListMetadata.val.lastPromptAt`。前者是 DSH 的客户端可见标题（用户重命名、标题 provider 或内置 fallback），后者是最近一次人工 prompt 时间。明确忽略 `titleInput`（首个 prompt 原文）、preview、systemSections、消息/工具投影与其他所有缓存行；缓存缺失/损坏只令标题/活动为空。**不从正文、文件时间或文件名推断标题。**
- `cwd` 作为显式 `working_directory`，`createdAt` 作为 `started_at`，`lastPromptAt` 仅作为 `last_activity_at`；`source_group_key/label` 由显式 cwd 规范路径键/basename 派生，只作 Agents 来源分组标签，不创建/修改 DevDesk Project。`ended_at` 保持 NULL。
- DSH v4 会话头没有可验证的统一会话级状态证据；全部 `UNKNOWN`，不写 status observation、不生成 AGENT Activity，不影响其他 Provider。
- 坏文件/未验证格式跳过并报部分失败；其他有效会话仍入库，源同步为 PARTIAL。缺失 sessions 目录报告 `dsh-sessions-unavailable`；投影缓存问题不使 Source 失败。

### 打开方式

- DSH 有桌面应用：遵循 ADR-0024，默认 `desktop`。默认/应用动作启动已安装的 `DeepSeek Harness.exe`（固定引用、无参数、关闭 stdio），不定位到具体会话，不附加 prompt。
- 详情 Drawer 仍展示两个通道。CLI 返回 `dsh-cli-desktop-managed`（DSH 的 `desktop` profile 由 Electron 应用独占管理，当前没有经过验证的 CLI 继续会话入口；不自造 `--resume` 参数）；指定目录打开返回 `agent-directory-unsupported`。不可用原因如实展示，不静默降级为其他命令。
- 仅用户显式点击才创建进程；预检/扫描/刷新不启动 DSH。

## 后果

- Agents 页展示第四张 Provider 卡片（DeepSeek Harness）与来源分组会话；不增加 Provider 专属前端分支，打开可用性沿用 `AgentOpenReadiness`。
- PRD、数据模型、Agent Adapter 规范与 ADR-0024 更新为四个 Provider；后续若接入 DSH 新版本需补充版本样本、契约测试与状态证据，不得把 0.3.0-rc.4 的字段映射当作永久协议。
- 现有 Source 注册顺序按 `created_at, id` 排定：`agent_claude_code`、`agent_codex`、`agent_dsh`、`agent_opencode`；迁移版本从 20 升到 21。

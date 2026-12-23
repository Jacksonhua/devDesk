# 0057 — Agents 打开入口：会话、工作目录与 Project

- 日期：2026-12-24（Asia/Shanghai）
- 先决决定：[ADR-0023](../../DevDesk_Documentation/adr/0023-explicit-user-triggered-codex-open.md) 将“不启动 Agent”边界仅放宽为用户显式点击的 Codex 打开动作。

## 受控后端

`external_open.rs` 是唯一决定打开动作的模块，不把可变值拼成 shell 命令：

- `CodexLaunchPlan` 只有两种参数模板：`codex app`、`codex app <validated-directory>`、`codex resume --all <validated-external-session-id>`（交互式 resume 使用新控制台）。`--all` 为固定已验证选项，不传 prompt、模型、沙箱、审批选项或任意路径。
- 点击时重新运行已安装 Codex CLI 的版本探测（当前支持 `0.180.0-alpha.5`），只从 DevDesk 数据库内部 `agent_sessions.id` 找到 Codex Provider 会话；外部 ID 仅允许安全的 ASCII 标识字符、不以 `-` 开头。不存在、非 Codex、ID 无效、版本不支持或缺 CLI 均返回明确错误。
- 目录在预检/点击时都重新验证：存在、绝对路径、是目录且可读取；缺失、非目录、非绝对、权限拒绝或未提供目录都有明确代码/原因，不回退父目录、子目录或其他会话。
- 进程启动失败返回 `codex-open-failed`；成功只表示操作系统接受进程创建，不等待、不捕获输出、不读取退出码。任何打开命令都不写数据库、不写 Activity、不更改 Source/会话快照或外部项目/Git/Agent 状态。
- 只读 `get_codex_open_readiness` 返回 `app` 与按内部 session id 索引的 `session`/`directory` 可用性；它只探测 CLI 版本、读取已存会话并 stat 目录，**不启动 Codex**。页面加载/刷新只调用此只读预检。
- 四个 Tauri 命令：`get_codex_open_readiness`、`open_codex_app`、`open_codex_session(sessionId)`、`open_codex_session_directory(sessionId)`；只由用户点击调用后三者。

## Agents UI

- 仅 Codex Provider：卡片动作区增加“打开 Codex 应用”，与会话行的“在 Codex 中打开会话”“用 Codex 打开目录”；其他 Provider 不显示这些 Codex 入口。预检未完成时按钮禁用并说明正在检查；版本不支持/缺失/路径无效时禁用并显示后端真实原因；操作中显示“正在打开…”且禁用；spawn/API 失败在原卡片/会话行显示 `role=alert`，不改变已有 Provider、会话或来源状态。
- 会话行把 Session ID 放在标题/缺失标题之后，始终作为更小的次要等宽元数据并带 `title="Session ID"`；主要标题仍只使用来源显式标题。
- 工作目录单元在仅由 0018 `AUTO`/`USER` 确认且目标 Project 为活动、存在直接关联时提供 `Project 详情` 内链（`/projects/:id`）。候选待确认、未关联、归档 Project、缺失 Project 均不显示可点击链接；不猜测或回退。该内链对所有 Provider 的已确认直接关联都适用。
- 继续复用 Graphite Ledger / Daylight Paper tokens、现有 Button/StatePanel 与窄屏堆叠；没有新导航或新状态数据。打开错误只存在于本页内存，刷新/重建页面可重新验证。

## 验证

- 后端单元测试（`external_open.rs`）：`app`/目录/会话参数计划、固定选项与安全 ID 校验；缺失/非目录/非绝对目录；可用、无效 Session ID、路径缺失、文件冒充目录、版本不支持时的 readiness；会话缺失、非 Codex、无效外部 ID、目录缺失在准备层失败；校验失败后数据库行未改变；测试不调用真实启动函数、不启动 Codex。
- 前端 `AgentsPage.test.tsx`：仅显式点击调用打开 API；加载/刷新不调用；app 打开忙碌/失败/保持会话快照；会话与目录按钮调用对应 API；不可用原因使按钮真正 disabled 并显示可访问说明；确认活动直接 Project 才有详情内链，候选/未关联/归档没有；Session ID 为次要元数据；OpenCode 等非 Codex Provider 不出现 Codex 入口。

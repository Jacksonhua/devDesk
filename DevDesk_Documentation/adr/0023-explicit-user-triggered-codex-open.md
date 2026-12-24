# ADR-0023：用户显式触发的 Codex 外部打开

- **状态：** Superseded by ADR-0024
- **日期：** 2026-12-24
- **范围：** 仅 Agents 页上的 Codex 打开入口（0057）；不放宽其他 Provider 或自动启动权限。

> 2026-12-24 补充：本 ADR 的“仅 Codex”和“按元数据版本白名单拦截打开”两项限制已被 [ADR-0024](0024-provider-independent-explicit-open.md) 取代；只读语义、仅用户点击、固定参数数组与无外部写入的原则继续有效。

## 背景

此前产品边界是 DevDesk 不启动或控制 Agent。实际使用中，用户需要在查看已同步元数据后，显式从 DevDesk 跳转到对应工作环境：打开 Codex 应用、在 Codex 中继续某个已验证的 Codex 会话，或让 Codex 打开某个已确认的会话工作目录。为保留“观察、不控制”的核心边界，本 ADR 仅允许这一条用户触发例外，而不是把启动能力变为通用能力。

## 决定

### 允许的动作与参数

1. **打开 Codex 应用**：只运行已验证安装的 Codex 可执行文件的 `app` 子命令，不带用户提供的可变参数。
2. **打开会话**：只把经 DevDesk 已同步索引确认的 Codex 会话的 external session id 作为 `resume --all <session-id>` 的单个参数，交给已验证的 Codex CLI；`--all` 是固定的、已验证的命令选项，避免按 DevDesk 自身当前目录筛选。新控制台用于交互式 CLI，不注入 prompt、模型、沙箱或审批参数。
3. **用 Codex 打开目录**：只向 `codex app <directory>` 传递一个已验证为绝对路径、当前存在、可读取目录的字符串（来自该 Codex 会话的显式 working_directory）。不猜测父目录、子目录、项目根或另一个会话，不拼接 shell 字符串。
4. **Project 跳转**：若 AgentSession 已由 0018 确认属于一个直接 Project（AUTO/USER 且 Project 为活动可用），只提供 DevDesk 内部的 Project 详情路由；未关联、候选待确认、歧义、归档或缺失 Project 不生成链接。

### 受控进程与验证

- `codex.exe` 来自已验证安装位置，不调用 shell，不把可变数据拼接为命令行字符串；使用参数数组启动进程。
- 点击时重新检测 Codex CLI 的精确受支持版本（当前 `0.180.0-alpha.5`），并重新从 DevDesk 数据库读取内部 AgentSession；会话必须属于 Codex Provider、存在且 external id 只含允许的标识符字符（不得以 `-` 开头）。不支持版本、缺失 CLI、缺失会话、无效会话 ID 或路径验证失败都返回明确错误，不降级到另一个会话或目录。
- 目录必须在点击时可读取为目录；不存在、不可访问、权限拒绝、非目录、非绝对路径或未提供目录均不启动。
- 进程启动失败（spawn 错误）以 `codex-open-failed` 返回 UI。启动成功只代表 OS 接受了进程创建；DevDesk 不等待它、不捕获输出、不解析其退出码，也不推断 Agent 状态。
- 只提供仅由用户显式点击触发的 Tauri 命令；页面加载、刷新、轮询、同步、Project 切换和导航都不启动 Codex。准备就绪检查只做只读检测/文件系统校验，不启动 Codex app/CLI；实际启动函数只由对应点击命令调用。

### 只读语义与不变式

- 打开动作不传递 prompt，不调用任务执行/非交互子命令，不修改 Codex 会话、Agent 状态、Codex 配置或任何账户/凭据。
- 不修改源码、Git 状态或 DevDesk 的 Project/Task/Activity/Session 数据；打开失败不改变既有会话快照、Source Health、Freshness 或 Sync 结果。
- 仍不启动或控制 OpenCode/Claude Code；它们的 Codex 打开按钮不显示。Codex 打开入口仅改善从观察到用户继续工作的显式交接，不意味着 DevDesk 创建任务或控制 Agent。
- 自动测试只验证检测/参数计划与验证错误，不调用真实进程启动；真实窗口走查也不点击会实际打开 Codex 的按钮，除非人工明确确认。

## 后果

- 需要独立的 `external_open` 边界与小型启动计划结构，便于测试参数而不真实执行进程。
- UI 必须预先显示受控打开不可用的原因（版本不支持、路径缺失/无效、未提供目录、会话 ID 无效等），并在点击时对实际失败显示错误。
- 未来为其他已验证 Provider 增加类似入口前，必须确认其受支持版本和受控参数，并另行更新 ADR，不把本 ADR 泛化到未知 Agent。

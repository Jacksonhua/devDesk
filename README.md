# DevDesk

**把本地项目、任务和开发动态，收进一张桌面工作台。**

DevDesk 是一个面向 Windows 的本地优先个人开发工作台。它把本地项目与 Git、自己的任务、经验证的 AI Coding 工具会话元数据，以及你选择同步的 GitHub 仓库汇到一起，帮你快速看清：最近什么在动、哪里需要关注、接下来要做什么。

**V1（1.0）** · Windows 10/11 · 本地 SQLite · 外部只读

[**从 Latest Release 下载 Windows 安装包**](https://github.com/Jacksonhua/devDesk/releases/latest) · 附 `SHA256SUMS.txt`

![DevDesk Projects 页面：项目卡片显示本地 Git 状态与 GitHub 仓库关联](docs/assets/readme/projects-graphite.png)

DevDesk 不替代 IDE、终端、Git 客户端或 AI Coding Agent，也不替你做决定。它只收集和整理这些工具已经留下的证据。

## V1 能做什么

| 模块 | 能力 |
| --- | --- |
| **Overview** | 最近活跃项目、今日任务与状态分布、最近活动、需要关注的事项和来源状态，汇总成一个以项目为先的工作台。 |
| **Projects** | 扫描目录发现候选并由你确认 Project；管理路径和 linked worktree、归档与恢复、非破坏性合并与拆分；只读查看分支、工作区、最近提交和 remote；关联 GitHub 仓库。 |
| **Tasks** | 六列个人看板：创建、编辑、拖拽流转、优先级、本机日历截止日期、搜索／筛选、全屏和详情抽屉；支持逻辑删除与恢复，以及链接到 Agent Session、GitHub PR／Issue。 |
| **Activity** | 跨 Task、Git、GitHub 和 Agent 的统一时间线：按本机日期范围、项目、类型和关键词筛选；显示发生时间与确认时间，并单独标识未知时间、历史回填和「仅检测到」。 |
| **Agents** | 只读查看 Codex、OpenCode、Claude Code、DeepSeek Harness（DSH）的会话元数据，按实际版本验证兼容性；展示有证据支持的状态、标题、时间、工作目录与项目归属；可用时显式打开本地工具或会话入口。 |
| **GitHub** | 使用 GitHub App + device flow 连接单个 `github.com` 账号，只同步你明确选择的仓库；只读浏览仓库、Pull Request 和 Issue，展开评论、Review、Commits、变更文件与 CI 状态等详情。 |
| **Settings** | 数据库健康、来源状态与同步诊断；启用／停用来源、手动刷新；手工备份、完整性校验与确认后恢复。 |

全局支持浅色 **Daylight Paper** 与深色 **Graphite Ledger** 主题。

| Tasks · 六列看板 | Agents · 只读会话元数据 |
| --- | --- |
| ![Tasks 页面：六列看板与任务卡片](docs/assets/readme/tasks-graphite.png) | ![Agents 页面：来源状态与会话元数据](docs/assets/readme/agents-graphite.png) |

## V1（1.0）的边界

DevDesk 观察外部系统，但不会接管它们：

- **语义只读。** 不修改源码、暂存区、Git 引用／分支／远端或工作区，不执行 commit、push、merge、rebase。
- **GitHub 只读。** 不调用 GitHub 写入 API，不创建、评论、关闭或合并 Issue／PR；同步范围只有你选择的仓库。GitHub 详情字段是否可用取决于实际授权与同步结果。
- **Agent 仅元数据。** 不保存或展示对话正文、工具输出，不生成摘要，不从正文推断标题；不启动、控制或编排 Agent。
- **不做自动联动。** Agent Session 完成、PR 合并都不会自动把 Task 标成完成；状态由你自己维护。
- **没有内置生成式 AI 工作流。** V1 不提供 AI 摘要、AI 对话、自动规划或自动执行任务；后续 AI 设计文档不属于 1.0 已实现能力。
- **被动提醒，不是通知系统。** Needs Attention 只显示有来源、原因和时间的确定性事项；V1 没有系统通知、推送或规则引擎。

## 本地优先与数据

- 数据默认保存在本机 SQLite：`%APPDATA%\com.devdesk.desktop\data\devdesk.db`（WAL／SHM 位于同目录）；日志位于 `%LOCALAPPDATA%\com.devdesk.desktop\logs\devdesk.log`，写入前脱敏。
- 不包含 DevDesk 云端账号、云同步、分析、遥测或自动更新。连接或同步 GitHub 时才会访问 GitHub 的只读 API；GitHub App 令牌保存在操作系统凭据库。
- Settings 的备份是 SQLite 一致性快照，包含 WAL 中已提交内容；完整写入并校验后才可恢复。恢复前会确认，失败保留原库；备份不上传，也不会自动删除旧备份。
- 归档 Project、删除 Task 都是可恢复的内部操作；V1 不提供物理清空历史或自动保留期清理。

## 安装与运行

从 [Latest Release](https://github.com/Jacksonhua/devDesk/releases/latest) 下载最新的 Windows x64 安装包（NSIS）与 `SHA256SUMS.txt`。下载后可用 `Get-FileHash <安装包> -Algorithm SHA256` 与校验文件对照。若尚未发布任何 Release，也可以直接按下面的源码步骤运行或构建。

### 从源码运行

前置：Windows 10/11、WebView2 Runtime、Rust stable（MSVC 工具链）、Visual Studio Build Tools（C++）、Node.js 24+、pnpm。

```powershell
pnpm --dir apps/desktop install --frozen-lockfile
pnpm desktop:dev
```

### 构建 Windows 安装包

```powershell
pnpm desktop:build
pnpm desktop:verify:bundle
```

`pnpm desktop:build` 会运行 TypeScript 检查、Vite 生产构建、Cargo release 构建并生成 NSIS 安装包；`pnpm desktop:test` 运行前端与 Rust 测试。默认产物位于 `apps/desktop/src-tauri/target/release/bundle/nsis/`（设置 `CARGO_TARGET_DIR` 时位于对应的 `release/` 下）。安装器按当前用户安装、未签名，Windows SmartScreen 可能提示未知发布者；请核对自己构建输出的 SHA-256，并只使用可信来源的产物。

更完整的依赖、构建缓存、安装／卸载、日志与恢复说明见 [桌面应用文档](apps/desktop/README.md)。

## 进一步阅读

- [桌面应用说明](apps/desktop/README.md)：开发命令、安装包、数据位置、诊断与恢复机制。
- [产品需求文档](DevDesk_Documentation/product/PRD.md)
- [系统架构](DevDesk_Documentation/architecture/ARCHITECTURE.md) 与 [数据模型](DevDesk_Documentation/architecture/DATA_MODEL.md)
- [术语表](GLOSSARY.md)
- [发布流程](docs/workflows/release.md)：版本号、tag、自动构建、Release 资产与失败重试。
- [内部文档索引](docs/README.md)：设计迭代、决策记录与开发工作流（面向开发与维护者）。

---

DevDesk 优先面向 Windows，当前版本为单用户、单机使用。

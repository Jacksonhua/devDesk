<div align="center">
  <strong>简体中文</strong> · <a href="README.en.md">English</a>
</div>

<h1 align="center">
  <img src="docs/assets/readme/hero.zh.png" alt="DevDesk — 把本地项目、任务和开发动态，收进一张桌面工作台。" width="100%">
</h1>

<p align="center">
  <img alt="V1 · Windows 10/11" src="https://img.shields.io/badge/V1-Windows%2010%2F11-5967c4?style=flat-square&amp;labelColor=161a20">
  <img alt="本地 SQLite" src="https://img.shields.io/badge/storage-Local%20SQLite-2a3038?style=flat-square&amp;labelColor=161a20">
  <img alt="外部来源只读" src="https://img.shields.io/badge/external%20sources-read--only-2a3038?style=flat-square&amp;labelColor=161a20">
  <a href="https://github.com/Jacksonhua/devDesk"><img alt="GitHub Stars" src="https://img.shields.io/github/stars/Jacksonhua/devDesk?style=flat-square&amp;label=Stars&amp;labelColor=161a20&amp;color=5967c4"></a>
  <a href="https://github.com/Jacksonhua/devDesk"><img alt="GitHub Forks" src="https://img.shields.io/github/forks/Jacksonhua/devDesk?style=flat-square&amp;label=Forks&amp;labelColor=161a20&amp;color=5967c4"></a>
</p>

<p align="center">
  <a href="https://github.com/Jacksonhua/devDesk/releases/latest"><strong>下载最新版</strong></a>
  &nbsp;·&nbsp; <a href="#quick-start">开始使用</a>
  &nbsp;·&nbsp; <a href="#preview">界面预览</a>
  &nbsp;·&nbsp; <a href="#features">特性</a>
  &nbsp;·&nbsp; <a href="https://github.com/Jacksonhua/devDesk/releases">更新日志</a>
</p>

<a id="preview" name="preview"></a>

## 界面预览

<img src="docs/assets/readme/overview-graphite.png" alt="DevDesk Overview 页面：以项目为先的工作台，显示最近活跃项目、今日任务、最近活动和需要关注的事项。" width="100%">

<div align="center"><sub><strong>Overview</strong> — 先看哪里需要关注，再看今天还有什么要做。</sub></div>

DevDesk 是面向 Windows 的本地优先个人开发工作台。它不替代 IDE、终端、Git 客户端或 AI Coding Agent，只把本地项目与 Git、自己的任务、经验证的 AI Coding 会话元数据，以及你选择同步的 GitHub 仓库汇到一处：最近什么在动、哪里需要关注、接下来做什么，一眼看清。

### Projects · 项目、分支与工作区

<img src="docs/assets/readme/projects-graphite.png" alt="DevDesk Projects 页面：项目卡片展示本地分支、工作区状态和关联的 GitHub 仓库。" width="100%">

<div align="center"><sub><strong>Projects</strong> — 本地 Git 只读，Project、路径和仓库关联由你确认。</sub></div>

### Tasks · 六列看板，任务由你掌握

<img src="docs/assets/readme/tasks-graphite.png" alt="DevDesk Tasks 页面：六列个人任务看板和任务卡片，包含项目、优先级与截止日期。" width="100%">

<div align="center"><sub><strong>Tasks</strong> — 从待整理到已完成，优先级、截止日期和任务详情都在同一张看板上。</sub></div>

### Activity · 有来源，才进入时间线

<img src="docs/assets/readme/activity-graphite.png" alt="DevDesk Activity 页面：按日期分组的跨来源活动时间线，显示发生时间、检测时间与项目归属。" width="100%">

<div align="center"><sub><strong>Activity</strong> — 发生时间与确认时间分开呈现；时间未知、历史回填与「仅检测到」都有明确标记。</sub></div>

### Agents · 只看会话元数据，不读对话正文

<img src="docs/assets/readme/agents-graphite.png" alt="DevDesk Agents 页面：只读查看 Codex 等 AI Coding 来源的健康状态、同步结果与会话元数据。" width="100%">

<div align="center"><sub><strong>Agents</strong> — 只读查看 Codex、OpenCode、Claude Code 与 DeepSeek Harness 的会话元数据，不保存对话正文或工具输出。</sub></div>

### GitHub · 只读，也只读你选定的仓库

<img src="docs/assets/readme/github-graphite.png" alt="DevDesk 的 GitHub Pull Requests 页面：只读浏览已同步的 Pull Request、同步覆盖与本地快照状态。" width="100%">

<div align="center"><sub><strong>GitHub</strong> — 一个 GitHub App 连接，只同步你明确选择的仓库，只读浏览 PR、Issue 与代码变更详情。</sub></div>

<a id="features" name="features"></a>

## 特性

| 模块 | 你能看到什么 |
| --- | --- |
| **Overview** | 最近活跃项目、今日任务、最近活动、需要关注的事项与来源状态——先看哪里需要你。 |
| **Projects** | 只读查看分支、工作区、最近提交和 remote；确认路径与仓库关联；归档、恢复、非破坏性合并与拆分。 |
| **Tasks** | 六列个人看板：创建、编辑、拖拽流转、优先级、本机日历截止日期、搜索／筛选、详情抽屉、逻辑删除与恢复，以及链接到 Agent Session、GitHub PR／Issue 的 TaskLink。 |
| **Activity** | Task、Git、GitHub、Agent 的跨来源时间线；区分发生时间与确认时间，明确标识未知时间、历史回填和「仅检测到」。 |
| **Agents** | 只读查看 Codex、OpenCode、Claude Code、DeepSeek Harness（DSH）的会话元数据；按实际版本验证兼容性。 |
| **GitHub** | 单个 `github.com` 账号，通过 GitHub App 与 device flow 授权；只同步明确选择的仓库，只读查看 PR、Issue 与详情。 |
| **Settings** | 数据库健康、来源状态与同步诊断；启用／停用来源、手动刷新；手工备份、完整性校验与确认后恢复。 |

### 项目为先

DevDesk 用 Project 组织工作，而不是把路径、仓库和任务混成一堆。自动发现只给候选，是否确认、路径怎样归属、如何合并与拆分，都由你决定。

### 证据说话

时间线只记录来源证据能证明的发生或变化。发生时间未知就显示未知；历史回填、仅检测到和来源状态都保留了可核对的语义。

### 本地优先

数据保存在本机 SQLite，不需要 DevDesk 云账号，也没有云同步、分析、遥测或自动更新。Needs Attention 是被动、可解释的事项，不是系统通知。

<a id="quick-start" name="quick-start"></a>

## 开始使用

从 [Latest Release](https://github.com/Jacksonhua/devDesk/releases/latest) 下载最新的 Windows x64 安装包（NSIS）与 `SHA256SUMS.txt`。下载后可用 `Get-FileHash <安装包> -Algorithm SHA256` 与校验文件对照。若尚未发布任何 Release，也可以直接按下面的源码步骤运行或构建。

**前置条件：** Windows 10/11、WebView2 Runtime、Rust stable（MSVC 工具链）、Visual Studio Build Tools（C++）、Node.js 24+、pnpm。

### 从源码运行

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

## 本地优先与只读边界

### 数据留在自己的电脑里

- 数据默认保存在本机 SQLite：`%APPDATA%\com.devdesk.desktop\data\devdesk.db`（WAL／SHM 位于同目录）；日志位于 `%LOCALAPPDATA%\com.devdesk.desktop\logs\devdesk.log`，写入前脱敏。
- 不包含 DevDesk 云端账号、云同步、分析、遥测或自动更新。连接或同步 GitHub 时才会访问 GitHub 的只读 API；GitHub App 令牌保存在操作系统凭据库。
- Settings 的备份是 SQLite 一致性快照，包含 WAL 中已提交内容；完整写入并校验后才可恢复。恢复前会确认，失败保留原库；备份不上传，也不会自动删除旧备份。
- 归档 Project、删除 Task 都是可恢复的内部操作；V1 不提供物理清空历史或自动保留期清理。

### DevDesk 不会替你动手

- **语义只读。** 不修改源码、暂存区、Git 引用／分支／远端或工作区，不执行 commit、push、merge、rebase。
- **GitHub 只读。** 不调用 GitHub 写入 API，不创建、评论、关闭或合并 Issue／PR；同步范围只有你选择的仓库。
- **Agent 仅元数据。** 不保存或展示对话正文、工具输出，不生成摘要，不从正文推断标题；不启动、控制或编排 Agent。
- **不做自动联动。** Agent Session 完成、PR 合并都不会自动把 Task 标成完成；状态由你自己维护。
- **没有内置生成式 AI 工作流。** V1 不提供 AI 摘要、AI 对话、自动规划或自动执行任务。
- **被动提醒，不是通知系统。** Needs Attention 只显示有来源、原因和时间的确定性事项；V1 没有系统通知、推送或规则引擎。

<a id="tech" name="tech"></a>

## 技术信息

- **技术底座：** Tauri 2 · React · TypeScript · Rust · SQLite／SQLx。
- **平台：** 优先面向 Windows 10/11，当前为单用户、单机使用。
- **主题：** 深色 Graphite Ledger（默认）与浅色 Daylight Paper。
- **外部系统：** 语义只读；每个来源独立报告健康状态、同步结果与数据新鲜度。

### 进一步阅读

- [桌面应用说明](apps/desktop/README.md)：开发命令、安装包、数据位置、诊断与恢复机制。
- [产品需求文档](DevDesk_Documentation/product/PRD.md)：产品定位、范围与行为边界。
- [系统架构](DevDesk_Documentation/architecture/ARCHITECTURE.md) 与 [数据模型](DevDesk_Documentation/architecture/DATA_MODEL.md)
- [术语表](GLOSSARY.md)
- [发布流程](docs/workflows/release.md)：版本号、tag、自动构建、Release 资产与失败重试。
- [内部文档索引](docs/README.md)：设计迭代、决策记录与开发工作流（面向开发与维护者）。

---

<div align="center">
  <strong>简体中文</strong> · <a href="README.en.md">English</a>
</div>

<div align="center"><sub>DevDesk 优先面向 Windows，当前为单用户、单机使用。</sub></div>

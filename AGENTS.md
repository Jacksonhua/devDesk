# DevDesk Agent Workflow

本文件约束整个仓库。`DevDesk_Documentation/AGENTS.md` 仍约束产品文档内容；两者冲突时，本文件关于 Git／任务工作流的规则优先。

## 开始任何会话

1. 先确认当前目录是 `main` 协调工作树还是任务 worktree：比较 `git rev-parse --git-dir` 与 `git rev-parse --git-common-dir`，并运行 `git branch --show-current`。
2. **实现工作不得从 main 开始。** main 只用于整合、看板和 tracker 提交。若当前是 main 且用户要开始一个任务，让用户运行 `pnpm board`，在看板点击“开始任务”，然后以页面显示的新 worktree 目录打开新会话。
3. 每个新实现会话应位于任务 worktree，分支形式为 `feature/<里程碑>/<四位编号>-<slug>`，例如 `feature/M1/0003-confirm-local-git-project`。若不在对应 worktree，不提交实现代码，先说明需要的目录。
4. 阅读 [任务看板与 worktree 工作流](docs/workflows/task-board.md)、[界面规范](DESIGN.md) 和相关规格／工单。执行实现前核对工单验收条件。
5. 不在一个 worktree 内切换去实现别的任务；不同任务／会话各自使用自己的 worktree 和分支。

## 写入边界

- **只由 main 的看板服务修改：** `issues/*.md`、`issues/README.md`、`board.html`。在任务 worktree 中不要编辑这些文件，也不要直接调用 git 修改 main 上的进度。
- 开始任务、勾选验收项、完成任务只能通过 main 的本地看板（`pnpm board`）或其 HTTP API。不要绕过禁用按钮、手工改 `status`、伪造 `completed_at` 或清空阻断原因。
- main 的 tracker 提交由服务自动产生；开始前保持 main 干净，不要混入实现改动。
- 任务 worktree 的起始工单副本只是起始快照，不代表实时进度。状态以 main 上的工单和实时看板为准。
- 验收项只能基于真实运行、测试或明确人工证据勾选；完成后仍须提交业务改动、合并回 main。

## 工作流程

1. 在 main 根目录运行 `pnpm board`，在浏览器点“开始任务”。页面给出 worktree 绝对路径后，在这个目录启动新 DSH 会话。
2. 在任务 worktree 中开发并测试，只提交本任务实现。不要修改 tracker 文件，不创建嵌套 worktree。
3. 工作完成后先在任务 worktree 提交全部改动并保证工作区干净；回到 main，把 feature 分支合入 main（例如 `git merge --no-ff feature/M1/...`）。合并冲突由人／实现者负责解决，不能强推。
4. 看板逐项勾选已核验验收项，全部为真后才能点“完成任务”。完成要求：全部验收项已勾选、任务 worktree 干净、分支是当前 main 祖先、main 干净。
5. 看板不自动合并或删除分支／worktree。完成后保留 worktree，避免另一个会话仍使用时被移除。

## UI

- 所有 DevDesk UI 统一以 Awesome Design MD 的 **linear.app** 风格为视觉依据；使用 [DESIGN.md](DESIGN.md) 里的本地约束和允许的固定色值。
- 看板 HTML 必须自包含，无外部字体、脚本、CDN 或自动网络请求。状态不能只靠颜色表达；键盘焦点必须可见。
- 不把未验证的 DSH、Notifications、GitHub Review／远端 Branch 等范围外能力包装成已实现。

## 基本工程约束

- 运行 `pnpm test:board` 验证任务看板工具；本阶段不实现 0001–0035 的 DevDesk 产品功能。
- 不提交真实凭据、个人会话正文或未脱敏日志。
- 远程 `origin` 为 `git@github.com:Jacksonhua/devDesk.git`；不 force push，推送前确认分支和远端提交关系。

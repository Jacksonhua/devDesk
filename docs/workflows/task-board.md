# 任务看板与 Git worktree 工作流

DevDesk 的任务进度来自 main 上的 Markdown 工单。HTML 只是从工单生成的视图。每个实现会话在独立 worktree 中工作，因此多个会话可并行做不同任务。

## 准备

- Windows、Git、Node.js 24+、pnpm。
- 在 **main 主工作区**的仓库根运行 `pnpm board`；默认打开地址显示在终端（`http://127.0.0.1:4317/`）。该服务只监听本机回环地址。
- 端口冲突时可用 `node tools/task-board/server.mjs --port 4318`。
- 退出用 Ctrl+C。服务不会向外联网，也不需要任何凭据。

## 新建任务

1. 在本地看板右上角点“新建任务”。
2. 填写标题、里程碑 M0–M4、AFK／HITL、简短 ASCII slug、What to build、每行一条验收条件，以及可选的阻塞任务。
3. 提交后生成下一个编号的 `issues/NNNN-slug.md`，状态为 `open`，看板和索引立即更新并提交到 main。此时不创建分支或 worktree。

## 开始任务

1. 在 main 看板展开状态为 `open` 的任务，确认“开始任务”可用。按钮不可用的原因会列在详情里：未完成的阻塞任务、main 有未提交改动、已存在的分支或 worktree 目录等。
2. 点击“开始任务”。看板会把状态置为 `in_progress`，在 main 提交 tracker 改动，并创建：
   - 分支 `feature/<里程碑>/<四位编号>-<slug>`；
   - worktree `.worktrees/<里程碑>/<四位编号>-<slug>`。
3. 页面显示该 worktree 的绝对路径，点击“复制路径”。
4. 在 DSH 中以该路径作为工作区打开**新的会话**。项目不修改全局 DSH 设置，也不自动启动会话。
5. 不要直接在 main 实现业务代码。任务 worktree 中的 `issues/` 只是起始快照；实时状态看 main 的看板。

## 验收、提交与完成任务

1. 在该 worktree 完成实现并运行相关测试。只提交本任务实现，不提交 tracker 文件改动。
2. 在任务 worktree 保持 `git status --porcelain` 为空——所有改动先提交，临时／未跟踪文件要么清理要么明确处理。
3. 回到 main 主工作区（确保 main 干净），把 feature 分支合入 main，例如：

   ```powershell
   git merge --no-ff feature/M1/0003-confirm-local-git-project -m "merge task 0003"
   ```

   看板不会替你自动合并；有冲突就按代码和任务内容处理。不要 force push 或绕过正常合并。
4. 在 `pnpm board` 打开的页面展开任务，逐条点选已实际验证的验收项。每次勾选都会写回 main 上对应 Markdown 并重建 HTML。
5. 全部验收项已勾选、任务 worktree 干净、分支已合入 main 后，点击“完成任务”。状态变为 `done`，写入完成时间，并刷新看板与静态快照。
6. 看板不会删除分支或 worktree。确认没有其他会话仍在运行时，可手工清理 worktree（`git worktree remove <路径>`）；这不是完成任务所必需的步骤。

## 状态与阻断

- `open`：待开始；新建任务默认状态。
- `in_progress`：已有分支和 worktree；验收项可编辑。
- `done`：验收全过、分支已合入、任务 worktree 干净。
- 状态只有一套：`issues/*.md`。`board.html` 和索引由同一状态生成；不要手工改进度。
- main 不干净、分支／worktree 冲突、依赖未完成、验收未全选、worktree 有未提交或未跟踪改动、未合入 main 等都会拒绝或禁用相应操作并给出原因。
- 工具是本地个人助手：看板按单进程队列处理操作；不替代 Git 代码审查和冲突处理。

## 并行实现注意事项

多个会话/任务 worktree 并行时，还必须遵守 [并行任务、迁移与子 agent 协作](parallel-tasks-and-subagents.md)：migration 版本是全仓全局序列，创建/合并前要检查所有活跃分支；子 agent 要限时、小步提交、失败后立即从 WIP 恢复；实现者只跑聚焦测试，controller 在最终树跑一次全量；并发实现不要共用可变 Cargo target，共享测试 mock 要收敛。

## 静态快照与重建

- 根目录 `board.html` 是最近一次生成的只读快照；可直接用浏览器打开，不会发 API 请求或修改文件。
- 每次通过看板操作都会同时更新 snapshot。需要从当前 Markdown 单独重建时，在干净的 main 主工作区运行 `pnpm board:build`；有变化时它会提交到 main。
- `issues/README.md` 的总表同样由看板生成，新建任务和状态改动会自动反映，不用手改。

## 开发维护

- `pnpm test:board` 运行 Node 原生测试：工单解析、工作流前置条件与回滚、渲染转义、HTTP API。
- 设计规格：[task-board-workflow-design.md](../../docs/superpowers/specs/2026-12-19-task-board-workflow-design.md)；实现计划：[task-board-workflow.md](../../docs/superpowers/plans/2026-12-19-task-board-workflow.md)。
- UI 风格见 [DESIGN.md](../../DESIGN.md)，统一依据 Awesome Design MD `linear.app`。

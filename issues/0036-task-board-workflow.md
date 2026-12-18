---
id: 36
title: 任务看板与 Git worktree 工作流
milestone: M0
type: AFK
label: ready-for-agent
status: done
blocked_by: []
started_at: 2026-12-18T17:12:00Z
completed_at: 2026-12-18T17:33:25.489Z
---

# 0036 — 任务看板与 Git worktree 工作流

## What to build

按已批准设计交付本地任务看板与工作流工具：以 main 上的 issues Markdown 为唯一事实源，提供本地服务和静态 `board.html` 快照，支持新建任务、开始任务、逐项验收和完成任务。任务开始必须创建命名一致的 feature 分支和独立 worktree，完成必须通过验收、干净工作区和已合入 main 的校验。

## Acceptance criteria

- [x] Issue Store 可解析并写回现有工单、验收项与索引；拒绝非法状态、slug、重复编号和缺失或自指的阻塞关系，HTML 转义用户输入。
- [x] 新建任务表单产生递增编号的 Markdown 工单，初始为 open，不创建分支；索引与看板立即反映变更。
- [x] 开始任务检查前置阻塞与干净 main，写入 in_progress 与开始时间，创建 `feature/M0/0036-task-board-workflow` 这类分支与 `.worktrees/<里程碑>/<编号>-<slug>`，失败会回滚。
- [x] 验收项只能逐项勾选／取消并同步写回 issue；全部勾选、worktree 干净、分支已合入 main 后才可完成，失败时状态保持 in_progress。
- [x] 静态 `board.html` 为真实只读快照；本地服务的看板提供状态、验收与里程碑进度、过滤与新建／开始／勾选／完成操作，错误可读。
- [x] UI 统一依据 Awesome Design MD 的 linear.app 风格，无外部字体、脚本或 CDN，桌面和窄屏均可读可操作。
- [x] AGENTS、DESIGN、工作流说明与脚本入口清楚规定每个新会话在对应 worktree 中工作，main 不开发，feature 分支不改 tracker。
- [x] 自动化测试覆盖流程前置条件、失败回滚、幂等与 HTTP 接口，并在浏览器实际走查；合入 main 后由看板自身标记完成。

## Blocked by

None - can start immediately.

## 依据

- [批准的设计](../docs/superpowers/specs/2026-12-19-task-board-workflow-design.md)
- [实现计划](../docs/superpowers/plans/2026-12-19-task-board-workflow.md)

---
id: 64
title: "GitHub Issue / PR 深度字段采集：Review、CI、讨论、Commits/Files"
milestone: M3
type: AFK
label: ready-for-agent
status: done
blocked_by: []
started_at: 2026-12-25T14:17:31.024Z
completed_at: 2026-12-25T14:40:46.235Z
---

# 0064 — GitHub Issue / PR 深度字段采集：Review、CI、讨论、Commits/Files

## What to build

补齐上轮 UI 留下的「未获取」能力：为 Issue 采集评论正文/时间线，为 PR 采集 Review 状态与审查记录、Review 评论、普通评论、Commits、Files Changed（仅文件名/状态/增删统计，不存 patch 源码）、可靠 Mergeable，以及 CI Checks / Commit Statuses 的聚合状态与明细。复用现有 GitHub App 只读认证与同步入口；Review/评论/Commits/Files 用现有 Pull requests: Read 与 Issues: Read 权限。CI 需要新增 Checks: Read 与 Commit statuses: Read，App 授权设置无法由代码修改，需在文档中明确列出并要求所有者在 GitHub 侧增加权限后重新批准；无权限时只让 CI 数据不可用并保留原因，不拖垮 PR 列表同步。新增 migration 0023 及只读表，新增只读 GitHub REST 客户端与同步/查询逻辑，更新 Issues/PR 列表与详情 UI 展示真实数据/权限原因。

## Acceptance criteria

- [x] 迁移 0023 增加 Issue 评论、PR 评论/Review/Review 评论/Commits/Files/CI 检查及锁定状态等只读表/可空列；不修改既有已发布 migration，不删除历史数据。
- [x] 新增 GitHub 只读客户端调用：issue comments、PR issue comments、PR reviews、review comments、commits、files、PR 单条详情（mergeable）与 CI checks/commit statuses；所有请求仅 GET，token 不泄漏。
- [x] 同步流程会为本地已同步的 Issue/PR 拉取深度数据；单条/单端点失败保留已有快照并记录可读覆盖/错误，不使已成功的列表快照回滚，CI 权限不足不阻断其他 PR 数据。
- [x] Issues 详情页展示真实评论正文与时间线（含作者/时间/空态/未知态）。
- [x] PR 详情页展示 Review 状态与审查记录、评论正文、Review 评论讨论、Commits、Files Changed（文件名/增删统计，不显示 patch 源码）与真实 Mergeable。
- [x] PR 列表显示基于真实 Review/CI/Mergeable 数据的摘要；无权限/未同步/真实无数据/失败可以区分，未知绝不显示为成功或失败。
- [x] 权限文档更新：说明新增 Checks: Read 与 Commit statuses: Read 的必要性、需 GitHub App 所有者重新批准；同步 UI 在权限不足时给出明确可行动原因。
- [x] 测试覆盖各新客户端解析、存储往返、部分失败/权限不足保持历史、UI 渲染空态/未知/权限态与只读无写操作；不影响既有 GitHub 功能。
- [x] cargo fmt --check、cargo clippy --all-targets -- -D warnings、cargo test --all-targets、pnpm --dir apps/desktop build 与前端全量测试通过。

## Blocked by

None - can start immediately.

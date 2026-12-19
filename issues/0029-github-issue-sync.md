---
id: 29
title: GitHubIssue 只读同步
milestone: M3
type: AFK
label: ready-for-agent
status: done
blocked_by: [26]
started_at: 2026-12-19T11:56:15.511Z
completed_at: 2026-12-19T12:57:45.470Z
---

# 0029 — GitHubIssue 只读同步

## What to build

从已选仓库只读同步 Issue 快照到 GitHub 页面列表与详情。使用 GitHub 外部 Issue ID 作为对象身份，number 仅在仓库内定位；支持分页、增量／条件请求、部分失败、限流与覆盖记录，不把 PR 混入 Issue，不向 GitHub 写入任何内容。

## Acceptance criteria

- [x] 仅同步所选仓库的 Issue；按 GitHub 外部 Issue ID／仓库范围识别，不把 number 当跨仓库全局键。
- [x] GitHub 的 issues 端点若返回 PR，必须识别并排除，不重复进入 Issue 列表；对应 PR 仍可由 0028 管理。
- [x] 保存必要的真实只读字段（仓库、编号、外部 ID、标题、状态、URL、必要时间／关联引用及说明若确有需要且符合范围）并在列表／详情可见；缺失不编造。
- [x] 支持分页、ETag／条件请求或等效增量；按已确认错误处理区分授权失效、限流、5xx／网络，失败不覆盖成功快照且不无限重试。
- [x] 明确记录部分覆盖，仅刷新实际成功范围；批次、覆盖与游标提交原子，失败回滚，重复同步幂等、首次只建基线。
- [x] 无创建、编辑、关闭、评论或其他 Issue mutation API 入口；不采集 Review、远端 Branch 或 PR 详细审查信息。
- [x] UI 空／错／部分覆盖／鲜度状态真实；测试覆盖 PR 过滤、分页失败、限流、不可访问不删历史。

## Blocked by

- [0026](0026-github-repo-sync.md)

## 依据

- [PRD GitHub](../DevDesk_Documentation/product/PRD.md), [GitHub 集成](../DevDesk_Documentation/architecture/GITHUB_INTEGRATION.md)
- [ADR-0004](../DevDesk_Documentation/adr/0004-read-only-collection.md), [ADR-0018](../DevDesk_Documentation/adr/0018-github-app-device-authorization.md)

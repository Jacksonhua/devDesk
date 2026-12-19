---
id: 28
title: GitHubPullRequest 只读同步
milestone: M3
type: AFK
label: ready-for-agent
status: done
blocked_by: [26]
started_at: 2026-12-19T10:45:12.242Z
completed_at: 2026-12-19T11:26:40.968Z
---

# 0028 — GitHubPullRequest 只读同步

## What to build

从已选仓库只读同步 Pull Request 的快照到 GitHub 页面列表与详情。使用 GitHub 外部 PR ID 为对象身份、仓库范围内 number 仅作显示／定位；支持分页、增量／条件请求、部分失败、限流与覆盖范围，保留历史不被失败覆盖。只处理 PR 本身，不采集 Review 状态／请求或远端 Branch 快照。

## Acceptance criteria

- [x] 仅同步所选仓库内的 PR；外部 PR ID 与所属仓库构成稳定身份，number 不当跨仓库唯一键；PR 被误当 Issue 时不重复展示。
- [x] 保存真实可用只读字段（标题、状态、所属仓库、编号、URL、必要时间、作者／关联引用若实际需要）并在列表／详情可见；缺失保持空，不编造。
- [x] 初始与增量取数支持分页、ETag／条件请求或等效机制；处理 401／403（区分限流）、429 重试时间、5xx／网络退避与权限失效，不无限重试。
- [x] 批次在持久化后统一提交快照、覆盖与游标；失败或部分页失败只更新成功范围，未覆盖对象保留旧确认时间并标未覆盖，失败不覆盖旧数据。
- [x] 重复同步幂等，不产生重复 PR／快照／ActivityEvent；首次发现只建基线，无变化扫描不生成活动。
- [x] V1 不调用任何 PR mutation API，不提供评论、修改、合并或 Review 入口；不新增 Review 状态、请求审查信息或远端 Branch 数据模型。
- [x] 页面有真实 Loading／Empty／Error／部分覆盖／鲜度展示，可追溯来源与最后确认；测试覆盖分页中断、限流、权限失效、重复同步与已删除不可见不删历史。

## Blocked by

- [0026](0026-github-repo-sync.md)

## 依据

- [PRD GitHub](../DevDesk_Documentation/product/PRD.md), [GitHub 集成](../DevDesk_Documentation/architecture/GITHUB_INTEGRATION.md)
- [ADR-0004](../DevDesk_Documentation/adr/0004-read-only-collection.md), [ADR-0018](../DevDesk_Documentation/adr/0018-github-app-device-authorization.md)

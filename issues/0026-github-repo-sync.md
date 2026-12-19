---
id: 26
title: GitHubRepo 基础同步与稳定身份
milestone: M3
type: AFK
label: ready-for-agent
status: done
blocked_by: [25]
started_at: 2026-12-19T08:58:24.817Z
completed_at: 2026-12-19T09:39:48.123Z
---

# 0026 — GitHubRepo 基础同步与稳定身份

## What to build

只对用户选择的仓库，以只读 GitHub API 同步 GitHubRepo 基础快照到列表／详情，并让它在改名、转移、不同 remote URL 形式下保持同一个稳定身份。处理分页、条件请求／增量、限流与部分失败；它是后续 PR、Issue、ProjectRepo 匹配与 Activity 的远程仓库事实源。

## Acceptance criteria

- [x] GitHubRepo 以 GitHub 外部 Repository ID 为稳定身份，保留当前 owner/name、URL、可见性等所需只读元数据；number／短名不充当全局身份。
- [x] 仓库改名或转移后，同一外部 ID 更新当前展示与 URL，不创建重复 GitHubRepo；SSH 与 HTTPS URL 差异不产生新对象。
- [x] 只采集 0025 选中的仓库，并遵守只读 API 和最小权限；不存在建库、改设置、Issue／PR／Review 写入或触发 Workflow 的入口。
- [x] 单次同步支持分页、ETag／条件请求或等价增量，遵守限流与重试上限；显式记录成功／部分失败与覆盖范围，游标只在成功批次后前进。
- [x] 失败或部分分页不覆盖上次成功快照，不刷新未覆盖范围的确认时间；重试幂等，不重复快照或活动。
- [x] 首次发现只建立基线，不把首次导入的旧仓库当“刚刚创建／更新”的活动；通用 updated_at 不作事件时间。
- [x] GitHubRepo 页面能显示真实列表／详情、同步诊断与空／错误／部分状态；不泄露令牌或加入评审信息。

## Blocked by

- [0025](0025-select-github-sync-repositories.md)

## 依据

- [ADR-0015](../DevDesk_Documentation/adr/0015-observed-remote-association-and-github-identity.md), [ADR-0018](../DevDesk_Documentation/adr/0018-github-app-device-authorization.md)
- [GitHub 集成：增量与错误处理](../DevDesk_Documentation/architecture/GITHUB_INTEGRATION.md)

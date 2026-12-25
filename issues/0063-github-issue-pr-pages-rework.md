---
id: 63
title: "GitHub Issues / Pull Requests 列表与详情页面重构（含字段扩展）"
milestone: M3
type: AFK
label: ready-for-agent
status: done
blocked_by: []
started_at: 2026-12-25T13:37:38.499Z
completed_at: 2026-12-25T14:10:05.190Z
---

# 0063 — GitHub Issues / Pull Requests 列表与详情页面重构（含字段扩展）

## What to build

把 GitHub Issues 与 Pull Requests 页面从"同步诊断为主、大卡片堆字段"重构为以业务列表和详情为主的工作台视图，并把 GitHub 列表接口已经返回但未入库的字段补进只读快照（不改授权、不改同步调度）：Issues 增加 labels、assignees、milestone、comments_count、body；PR 增加 body、source_branch、target_branch、mergeable（nullable）。迁移 0022 新增 nullable 列并对既有快照保持诚实未知；清空 Issue/PR 页 ETag 以便下次同步回填新字段。
列表页：标题+说明；轻量同步状态条（同步结果、最近同步时间、快照数量、手动同步入口、诊断入口）；状态统计；搜索/状态筛选/排序（Issue 另有 Label 筛选，Label 未同步时如实说明）；紧凑行式列表（不使用大卡片）；分页/加载更多；PR 行展示分支、草稿、Mergeable/Review/CI 的可用或未获取状态。
详情页：主内容区+右侧元信息栏；Issue 展示编号/标题/状态/仓库/作者/创建更新时间/正文/Labels/Assignee/Milestone/评论数与 GitHub 入口/数据来源与快照时间；PR 展示分支 Source→Target/正文/Review/CI/Mergeable/Commits/Files/评论讨论的可用或未获取状态/ GitHub 入口/数据来源与快照时间。
诊断：从列表主区域移除完整诊断卡片，移入可访问的同步记录/诊断抽屉（或独立页），完整保留来源健康、同步结果、数据新鲜度、TTL、分页覆盖、失败原因与历史。不得虚构或删除任何诊断能力。

## Acceptance criteria

- [x] 后端新增 migration 0022（全局未占用版本），为 github_issues 增加 labels、assignees、milestone、comments_count、body，为 github_pull_requests 增加 body、source_branch、target_branch、mergeable 等 nullable 字段；既有行迁移后显示未知而非 0 或失败。
- [x] Issue/PR 列表 API 客户端解析上述 GitHub 已返回字段，repository 的 upsert/读取/DTO 正确往返；既有 ETag/304、missing_at、活动事件、部分失败语义不变。
- [x] Issues 列表页采用紧凑行式布局（非大卡片），包含页面标题说明、轻量同步状态条、Open/Closed 统计、搜索、状态筛选、Label 筛选、排序与加载更多；行内展示编号、标题、状态、Labels、Author、Assignee、评论数、更新时间或明确的未获取态。
- [x] Pull Requests 列表页采用一致框架，行内展示编号、标题、Open/Closed/Merged、Source→Target 分支、Author、草稿、Review/CI/Mergeable 的可用或未获取状态、更新时间；缺失 Review/CI/Mergeable 绝不显示为失败。
- [x] 完整同步诊断从 Issues/PR 主内容区域移除，主页面只保留最近同步时间、结果、本次数据数量与手动同步入口；诊断抽屉保留来源健康、同步结果、数据新鲜度、TTL、分页覆盖、失败原因、同步历史，测试可展开访问。
- [x] Issue 详情页为主内容区+右侧元信息栏：返回 Issues、编号/标题/状态/仓库/作者/创建更新时间、正文、Labels/Assignee/Milestone、评论数/讨论可用于未获取态、GitHub 原始入口、数据来源与快照更新时间。
- [x] PR 详情页为主内容区+右侧元信息栏：返回 PR、编号/标题/状态/仓库/作者/时间、正文、Source→Target 分支、Review/CI/Mergeable、Commits/Files、评论/Review 讨论（已有或未获取态）、GitHub 入口、数据来源与快照更新时间。
- [x] 既有路由 /github/issues、/github/issues/:repositoryId/:issueId、/github/pull-requests、/github/pull-requests/:repositoryId/:pullRequestId 复用且无重复页面；GitHub 导航 active、详情返回链接正确。
- [x] 未连接、未同步、加载、读取失败、同步失败、部分成功、数据过期、missing 历史标记与真实 0 等状态在列表/详情有诚实展示；不伪造缺失数据。
- [x] 受影响旧测试与新增测试通过；cargo fmt --check、cargo clippy --all-targets -- -D warnings、pnpm --dir apps/desktop build 与前端全量测试通过。

## Blocked by

None - can start immediately.

# DevDesk V1 本地工单

本文件由任务看板从 issues/*.md 生成。共 5 个里程碑、73 个任务；已完成 71／进行中 1／待开始 1。初始 V1 范围为 35 项，0036 是本地任务看板工作流。状态由 pnpm board／pnpm board:build 维护，不要手工改这张表。

范围以 [V1 基线决定](../README.md) 为准，术语以 [GLOSSARY](../GLOSSARY.md) 为准，阶段目标以 [开发计划](../DevDesk_Documentation/development/DEVELOPMENT_PLAN.md) 为准。

## 标签与约定

- `AFK` / `ready-for-agent`：产品决定已足够，可被实现者领取；仍须等 `blocked_by` 全部 done。
- `HITL` / `ready-for-human`：需要人做产品决定、外部操作或人工验收。
- 状态单调：`open` → `in_progress` → `done`；只有进行中可勾选验收项。
- 每个新会话在独立 worktree 中工作；分支为 `feature/<里程碑>/<编号>-<slug>`，目录为 `.worktrees/<里程碑>/<编号>-<slug>`。
- main 独占 tracker 写入；完成后请按 `docs/workflows/task-board.md` 合入 main。

## 里程碑

| 里程碑 | 目标 | 工单 | 完成标志 |
|---|---|---|---|
| M0 — 可靠桌面地基 | 可启动、持久化、可安装的 Windows 桌面壳 | [0001](0001-desktop-walking-skeleton.md), [0002](0002-windows-install-diagnostics.md), [0036](0036-task-board-workflow.md), [0037](0037-app-navigation-ui-foundation.md) | 重启仍有数据，有可安装构建，日志不泄密；任务看板工作流可用 |
| M1 — 首个可用纵向切片 | Project／Git／Task／Activity／Overview 的真实闭环 | [0003](0003-confirm-local-git-project.md), [0004](0004-project-path-identity-and-lifecycle.md), [0005](0005-project-repo-association.md), [0006](0006-task-kanban-slice.md), [0007](0007-task-priority-and-due-date.md), [0008](0008-task-soft-delete-restore.md), [0009](0009-task-activity-timeline.md), [0010](0010-git-commit-history-events.md), [0011](0011-source-health-sync-freshness.md), [0012](0012-overview-real-data.md), [0013](0013-needs-attention-rules.md), [0014](0014-project-merge-split.md), [0015](0015-git-change-evidence-policy.md), [0016](0016-git-branch-worktree-activity.md), [0038](0038-projects-folder-picker.md), [0039](0039-overview-v2-workbench.md), [0040](0040-scan-ux-console-and-filters.md), [0041](0041-overview-graphite-ledger-design-system.md), [0042](0042-daylight-paper-theme.md), [0043](0043-compact-theme-toggle-button.md), [0044](0044-projects-card-layout-redesign.md), [0045](0045-tasks-kanban-visual-redesign.md), [0046](0046-tasks-drag-hit-area.md), [0047](0047-windows-native-dragdrop-intercept.md), [0048](0048-tasks-drag-polish.md), [0049](0049-tasks-drag-scroll-jitter.md), [0050](0050-tasks-readonly-drawer-status.md), [0051](0051-tasks-filter-double-focus-ring.md), [0052](0052-activity-timeline-drawer-redesign.md), [0054](0054-tasks-medium-six-column-board.md), [0055](0055-project-detail-entry-actions.md), [0060](0060-startup-refresh-before-first-paint.md), [0061](0061-faster-source-refresh.md), [0062](0062-ux-copy-diagnostics-activity-title.md), [0067](0067-settings-final-ui-ux-remediation.md) | 不接 Agent／GitHub 也能真实使用；首要交付目标 |
| M2 — Agent 元数据 | Codex → OpenCode → Claude Code 逐个接入同一链路 | [0017](0017-codex-agent-metadata-slice.md), [0018](0018-agent-session-project-association.md), [0019](0019-agent-session-status-activity.md), [0020](0020-task-link-agent-session.md), [0021](0021-opencode-adapter.md), [0022](0022-claude-code-adapter.md), [0057](0057-agents-open-codex-entries.md), [0058](0058-agents-projects-session-visibility.md) | 仅采集来源明确提供的元数据，证据状态与关联可用 |
| M3 — GitHub 只读 | 单 github.com 账号、用户选定仓库的 Repo／PR／Issue | [0023](0023-github-app-readonly-prerequisites.md), [0024](0024-github-device-flow-token-lifecycle.md), [0025](0025-select-github-sync-repositories.md), [0026](0026-github-repo-sync.md), [0027](0027-project-repo-github-repo-matching.md), [0028](0028-github-pull-request-sync.md), [0029](0029-github-issue-sync.md), [0030](0030-github-semantic-time-activity.md), [0031](0031-task-link-github-objects.md), [0053](0053-project-github-association-guide.md), [0056](0056-project-github-guide-user-flow.md), [0059](0059-github-page-rework.md), [0063](0063-github-issue-pr-pages-rework.md), [0064](0064-github-pr-issue-detail-collection.md), [0066](0066-github-external-links-open-default-browser.md) | 只读同步、部分覆盖、语义时间、Project 关联、TaskLink |
| M4 — V1 加固与验收 | 备份、跨来源演练、性能／TTL 校准、人工验收 | [0032](0032-wal-safe-backup-restore.md), [0033](0033-cross-source-failure-drills.md), [0034](0034-performance-ttl-calibration.md), [0035](0035-v1-human-acceptance.md), [0065](0065-v1-github-product-readme.md), [0068](0068-page-entry-refresh-reuse-15-min.md), [0069](0069-fix-agents-overview-entry-slow.md), [0070](0070-github-tag-release-workflow.md), [0071](0071-brand-readme-landing.md), [0072](0072-readme-user-focused-simplify.md), [0073](0073-bump-version-v1-0-0.md) | V1 候选版通过人工验收 |

## 工单总表

| # | 工单 | 里程碑 | 类型 | 状态 | Blocked by |
|---|---|---|---|---|---|
| 0001 | [Tauri 桌面壳、SQLite 初始化与重启持久化](0001-desktop-walking-skeleton.md) | M0 | AFK | done | 无 |
| 0002 | [Windows 可安装包与脱敏诊断日志](0002-windows-install-diagnostics.md) | M0 | AFK | done | 0001 |
| 0003 | [确认本地 Git 工作副本为 Project](0003-confirm-local-git-project.md) | M1 | AFK | done | 0001, 0037 |
| 0004 | [ProjectPath 身份、共享根、失联与归档](0004-project-path-identity-and-lifecycle.md) | M1 | AFK | done | 0003 |
| 0005 | [从本地 remote 证据确认 ProjectRepo 关联](0005-project-repo-association.md) | M1 | AFK | done | 0003 |
| 0006 | [Task 看板与原子活动写入](0006-task-kanban-slice.md) | M1 | AFK | done | 0003 |
| 0007 | [Task 优先级、本机截止日期与排序](0007-task-priority-and-due-date.md) | M1 | AFK | done | 0006 |
| 0008 | [Task 逻辑删除、恢复与历史保留](0008-task-soft-delete-restore.md) | M1 | AFK | done | 0006 |
| 0009 | [Task 活动时间线](0009-task-activity-timeline.md) | M1 | AFK | done | 0006 |
| 0010 | [Git 提交回填与新提交活动](0010-git-commit-history-events.md) | M1 | AFK | done | 0003, 0009 |
| 0011 | [Source 健康、同步结果、覆盖与鲜度](0011-source-health-sync-freshness.md) | M1 | AFK | done | 0003 |
| 0012 | [Overview 使用真实 Project、Task 与 Activity](0012-overview-real-data.md) | M1 | AFK | done | 0006, 0009, 0010 |
| 0013 | [Needs Attention 两类确定规则](0013-needs-attention-rules.md) | M1 | AFK | done | 0007, 0011, 0012 |
| 0014 | [Project 非破坏性合并与拆分](0014-project-merge-split.md) | M1 | AFK | done | 0003, 0004, 0006, 0009 |
| 0015 | [Git 分支与工作区变化证据规则](0015-git-change-evidence-policy.md) | M1 | HITL | done | 0010 |
| 0016 | [Git 分支与工作区变化接入 Activity](0016-git-branch-worktree-activity.md) | M1 | AFK | done | 0010, 0015 |
| 0017 | [Codex Adapter 完整纵向切片](0017-codex-agent-metadata-slice.md) | M2 | AFK | done | 0003, 0011 |
| 0018 | [AgentSession 项目关联与歧义确认](0018-agent-session-project-association.md) | M2 | AFK | done | 0004, 0017 |
| 0019 | [AgentSession 状态与 Activity 证据](0019-agent-session-status-activity.md) | M2 | AFK | done | 0009, 0017 |
| 0020 | [TaskLink 到 AgentSession](0020-task-link-agent-session.md) | M2 | AFK | done | 0006, 0008, 0017 |
| 0021 | [OpenCode Adapter](0021-opencode-adapter.md) | M2 | AFK | done | 0017, 0018, 0019 |
| 0022 | [Claude Code Adapter](0022-claude-code-adapter.md) | M2 | AFK | done | 0021 |
| 0023 | [GitHub App 最小只读权限与测试仓库前置](0023-github-app-readonly-prerequisites.md) | M3 | HITL | done | 无 |
| 0024 | [GitHub device flow、令牌刷新与撤销](0024-github-device-flow-token-lifecycle.md) | M3 | AFK | done | 0011, 0023 |
| 0025 | [由用户选择要同步的 GitHub 仓库](0025-select-github-sync-repositories.md) | M3 | AFK | done | 0024 |
| 0026 | [GitHubRepo 基础同步与稳定身份](0026-github-repo-sync.md) | M3 | AFK | done | 0025 |
| 0027 | [ProjectRepo 与 GitHubRepo 匹配和确认](0027-project-repo-github-repo-matching.md) | M3 | AFK | done | 0005, 0026 |
| 0028 | [GitHubPullRequest 只读同步](0028-github-pull-request-sync.md) | M3 | AFK | done | 0026 |
| 0029 | [GitHubIssue 只读同步](0029-github-issue-sync.md) | M3 | AFK | done | 0026 |
| 0030 | [GitHub PR／Issue 语义时间活动](0030-github-semantic-time-activity.md) | M3 | AFK | done | 0009, 0028, 0029 |
| 0031 | [TaskLink 到 GitHub PR／Issue](0031-task-link-github-objects.md) | M3 | AFK | done | 0020, 0028, 0029 |
| 0032 | [WAL 安全的备份、校验与恢复](0032-wal-safe-backup-restore.md) | M4 | AFK | done | 0031 |
| 0033 | [跨来源故障、升级与恢复演练](0033-cross-source-failure-drills.md) | M4 | AFK | done | 0031 |
| 0034 | [性能、资源与 TTL／周期校准](0034-performance-ttl-calibration.md) | M4 | AFK | done | 0031 |
| 0035 | [V1 候选版人工验收与签署](0035-v1-human-acceptance.md) | M4 | HITL | open | 0032, 0033, 0034 |
| 0036 | [任务看板与 Git worktree 工作流](0036-task-board-workflow.md) | M0 | AFK | done | 无 |
| 0037 | [DevDesk 应用导航壳与共用 UI 基座](0037-app-navigation-ui-foundation.md) | M0 | AFK | done | 0001 |
| 0038 | [Projects 扫描目录选择器与表单对齐](0038-projects-folder-picker.md) | M1 | AFK | done | 0003 |
| 0039 | [Overview V2：优化为简洁实用的开发者工作台](0039-overview-v2-workbench.md) | M1 | AFK | done | 无 |
| 0040 | [扫描体验：隐藏 Git 控制台并优化目录过滤与上限提示](0040-scan-ux-console-and-filters.md) | M1 | AFK | done | 无 |
| 0041 | [Overview Graphite Ledger：设计系统与视觉重构](0041-overview-graphite-ledger-design-system.md) | M1 | AFK | done | 无 |
| 0042 | [Daylight Paper：可切换的暖色浅色主题](0042-daylight-paper-theme.md) | M1 | AFK | done | 无 |
| 0043 | [主题切换：Header 右上角紧凑图标按钮](0043-compact-theme-toggle-button.md) | M1 | AFK | done | 无 |
| 0044 | [Projects 卡片布局重构：轻量项目卡片](0044-projects-card-layout-redesign.md) | M1 | AFK | done | 无 |
| 0045 | [Tasks 看板视觉重构与拖拽状态变更](0045-tasks-kanban-visual-redesign.md) | M1 | AFK | done | 无 |
| 0046 | [修复 Tasks 拖拽落点范围：空列下方与列间空隙](0046-tasks-drag-hit-area.md) | M1 | AFK | done | 无 |
| 0047 | [修复 Windows 原生拖放处理拦截 Tasks HTML5 拖拽](0047-windows-native-dragdrop-intercept.md) | M1 | HITL | done | 无 |
| 0048 | [优化 Tasks 拖拽手感：完整卡片拖影与边缘自动横滚](0048-tasks-drag-polish.md) | M1 | AFK | done | 无 |
| 0049 | [修复 Tasks 拖拽到边缘时页面震动：去除叠加自动滚动](0049-tasks-drag-scroll-jitter.md) | M1 | AFK | done | 无 |
| 0050 | [Tasks 详情抽屉状态只读，移动入口收进更多菜单](0050-tasks-readonly-drawer-status.md) | M1 | AFK | done | 无 |
| 0051 | [修复 Tasks 筛选下拉双重焦点框](0051-tasks-filter-double-focus-ring.md) | M1 | AFK | done | 无 |
| 0052 | [Activity：时间线与只读详情抽屉重构](0052-activity-timeline-drawer-redesign.md) | M1 | AFK | done | 无 |
| 0053 | [Projects 的 GitHub 关联引导与 App 安装入口](0053-project-github-association-guide.md) | M3 | AFK | done | 0024, 0025, 0026, 0027 |
| 0054 | [Tasks：中屏六列自适应看板](0054-tasks-medium-six-column-board.md) | M1 | AFK | done | 无 |
| 0055 | [项目详情页：进入自动刷新与 Windows 资源管理器入口](0055-project-detail-entry-actions.md) | M1 | AFK | done | 无 |
| 0056 | [Projects GitHub 引导：用户语言流程与自动继续](0056-project-github-guide-user-flow.md) | M3 | AFK | done | 0053 |
| 0057 | [Agents 外部打开入口：会话、工作目录与项目](0057-agents-open-codex-entries.md) | M2 | AFK | done | 0017, 0018 |
| 0058 | [AgentSession 项目关联可见性：分组折叠与 Projects 标记](0058-agents-projects-session-visibility.md) | M2 | AFK | done | 0018 |
| 0059 | [GitHub 页面重构：仓库主体信息架构](0059-github-page-rework.md) | M3 | AFK | done | 无 |
| 0060 | [冷启动首页等待首轮刷新完成后再显示，避免闪现过期提醒](0060-startup-refresh-before-first-paint.md) | M1 | AFK | done | 无 |
| 0061 | [加速启动与页面进入的来源刷新](0061-faster-source-refresh.md) | M1 | AFK | done | 无 |
| 0062 | [界面文案与窄列诊断收口、Activity 单日标题去重](0062-ux-copy-diagnostics-activity-title.md) | M1 | AFK | done | 无 |
| 0063 | [GitHub Issues / Pull Requests 列表与详情页面重构（含字段扩展）](0063-github-issue-pr-pages-rework.md) | M3 | AFK | done | 无 |
| 0064 | [GitHub Issue / PR 深度字段采集：Review、CI、讨论、Commits/Files](0064-github-pr-issue-detail-collection.md) | M3 | AFK | done | 无 |
| 0065 | [V1 1.0 的 GitHub 产品首页 README](0065-v1-github-product-readme.md) | M4 | AFK | done | 无 |
| 0066 | [修复 GitHub 外部链接点击无反应：改为在系统默认浏览器打开](0066-github-external-links-open-default-browser.md) | M3 | AFK | done | 无 |
| 0067 | [Settings 页面最终 UI/UX 整改](0067-settings-final-ui-ux-remediation.md) | M1 | AFK | done | 无 |
| 0068 | [页面进入自动刷新：15 分钟内已有数据直接复用](0068-page-entry-refresh-reuse-15-min.md) | M4 | AFK | done | 无 |
| 0069 | [修复 Agents／Overview 页面进入仍等待数秒：重复静默加载、Overview 刷新态卡住、listAgents 慢探针](0069-fix-agents-overview-entry-slow.md) | M4 | AFK | done | 无 |
| 0070 | [GitHub 标签发布工作流与 Latest Release 下载入口](0070-github-tag-release-workflow.md) | M4 | AFK | done | 无 |
| 0071 | [产品官网式双语 README 与 DevDesk 品牌视觉升级](0071-brand-readme-landing.md) | M4 | AFK | done | 无 |
| 0072 | [面向最终用户的简洁双语 README 整改](0072-readme-user-focused-simplify.md) | M4 | AFK | done | 无 |
| 0073 | [将 DevDesk 版本统一升级为 v1.0.0](0073-bump-version-v1-0-0.md) | M4 | AFK | in_progress | 无 |

## 不在工单中

DSH、GitHub Review 状态／请求、远端 Branch 快照、Notifications、系统推送、自动保留期清理、物理清空历史不属于当前 V1。未验证的 DSH 只保留候选插槽，不是可领取的实现任务。

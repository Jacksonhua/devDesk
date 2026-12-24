---
id: 59
title: "GitHub 页面重构：仓库主体信息架构"
milestone: M3
type: AFK
label: ready-for-agent
status: done
blocked_by: []
started_at: 2026-12-24T16:33:55.133Z
completed_at: 2026-12-24T17:19:45.903Z
---

# 0059 — GitHub 页面重构：仓库主体信息架构

## What to build

把 GitHub 页面从"同步管理后台"重构为以"我的仓库"为主体的开发者工作台视图：页面头部只保留同步仓库（次要）与连接设置入口；正常时连接状态压缩为一行轻量状态条，HEALTH / SYNC RESULT / FRESHNESS / 同步历史 / 覆盖缺口 / 授权诊断全部移入诊断详情（抽屉或折叠面板），内容一项不删；页面主体为仓库卡片列表（名称、可见性、GitHub 外链、描述、Open PR / Issues 计数、最近活动、最近同步、数据鲜度、查看详情与单仓库同步入口），支持搜索与筛选；空态（未连接 / 已连接未选仓库 / 已选未同步）、加载、错误、部分成功状态完整且不伪造数据；计数语义区分真实 0 与未知（未同步 / 暂不可用 / 未授权），同步失败保留历史成功数据并明确标注。后端查询层补充仓库级 Open PR / Issue 计数与最近活动（复用 0028/0029 已同步数据聚合），无法提供的字段如实显示未知并列出缺口；连接状态行需要 GitHub 账号 login 时先列出后端缺口，不猜测。复用现有组件与 tokens，不改同步策略、TTL、GitHub App 授权流程与权限范围。

## Acceptance criteria

- [x] GitHub 页面头部只有标题、描述、同步仓库（次要按钮）与连接设置入口；查看 Pull Requests / 查看 Issues 不再是三个同级大按钮，PR / Issues 通过仓库区域导航进入。
- [x] 已连接正常时页面顶部只有一行轻量连接状态（账号、连接状态、最近同步时间、数据状态）加诊断详情入口；HEALTH、SYNC RESULT、FRESHNESS、同步历史、未覆盖范围、同步失败详情与授权范围诊断全部可在诊断详情中查看，无信息丢失。
- [x] 页面主体为「我的仓库」卡片列表：名称（owner/repo）为视觉主体并带 Private/Public 与 GitHub 外链，第二行描述，第三行 Open PR / Issues 计数，第四行最近活动、最近同步与数据鲜度，第五行查看详情与单仓库同步入口；卡片简洁可扫描，同步状态不占主视觉。
- [x] 计数语义可区分：真实 0 条、尚未同步、暂不可用、未授权访问在 UI 上呈现不同；缺失数据不显示为 0；同步失败不覆盖历史成功数据，展示历史数据并明确标注已过期或当前不可用。
- [x] 仓库列表支持按名称/描述搜索与状态筛选，多仓库场景可浏览。
- [x] 未连接、已连接未选仓库、已选未同步、加载、读取错误、同步部分成功六类状态均有完整且诚实的展示；未授权访问与同步失败、账号未授权 App 三种情况文案可区分。
- [x] 点击仓库卡片进入现有 /github/:repositoryId 详情页；详情页只做必要兼容性修改，路由不重复。
- [x] Open PR 计数、Open Issue 计数、最近活动来自后端真实查询（聚合已同步 PR/Issue 数据）；无法提供的字段在报告中列出缺口并在 UI 显示未知，不伪造。
- [x] pnpm --dir apps/desktop build（tsc --noEmit && vite build）通过；GitHubRepos / GitHubRepositorySelection / GitHubPullRequests / GitHubIssues 等受影响旧测试与新增测试通过；改动 Rust 时 cargo fmt --check 与 clippy -D warnings 通过。
- [x] 用户进入 GitHub 页面第一眼看到的是自己的仓库与值得关注的信息，而不是 DevDesk 的同步运行状态。

## Blocked by

None - can start immediately.

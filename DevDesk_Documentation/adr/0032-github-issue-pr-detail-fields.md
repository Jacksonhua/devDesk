# ADR-0032：GitHub Issue / Pull Request 详情字段只读扩展

- **状态：** Accepted
- **日期：** 2026-12-25
- **相关：** ADR-0004（外部只读）、ADR-0009（健康/同步/鲜度独立）、ADR-0018（GitHub App 单账号最小权限）

## 背景

0028 / 0029 把 Issue 与 Pull Request 快照限定为最小字段（编号、标题、状态、作者、draft、语义时间）。页面重构需要 Issue Body、Labels、Assignee、Milestone、评论数，以及 PR Body、Source/Target Branch、Mergeable 等业务信息。这些字段已经出现在现有只读列表响应 `GET /repos/{owner}/{name}/issues` 与 `GET /repos/{owner}/{name}/pulls` 中，但此前没有被解析和入库。

## 决定

1. 迁移 `0022_github_issue_pr_details.sql` 为现有两张快照表追加 **nullable** 列：
   - `github_issues`：`body`、`labels_json`、`assignees_json`、`milestone_title`、`comments_count`、`details_synced_at`
   - `github_pull_requests`：`body`、`source_branch`、`target_branch`、`mergeable`、`comments_count`、`details_synced_at`
2. 只解析现有列表接口响应中已经返回的字段；**不新增端点、不新增权限范围、不新增 GitHub mutation、不改变刷新周期/TTL/重试或覆盖规则**。Labels 与 Assignees 规范化为去重字符串数组 JSON；评论数用 `Option<i64>`，`Some(0)` 是真实 0，`None` 是未知；`mergeable` 用可空布尔，列表返回 null 时保持未知而不是 `false`。
3. 既有行迁移后新列保持 NULL：不把未知改写成空标签、0 评论或不可合并。`details_synced_at` 只在 200 快照真正写入富字段时更新；UI 以字段是否为 NULL 显示「未获取 / 尚未同步」，不得渲染为失败。
4. 一次性清空 `github_issue_pages.etag` 与 `github_pull_request_pages.etag`，让下一次同步拿 200 响应回填新列；304 的确认语义、覆盖记录、确认时间与游标规则保持不变。
5. 富字段只用于本地只读展示：正文按纯文本展示，不解析/注入 HTML，不进入日志或错误消息；继续保留现有 missing 标记、鲜度与同步诊断。评论内容、Review 状态、CI Checks、Commits/Files Changed 等仍**不在采集范围**，界面如实显示「未获取」。

## 后果

- 列表/详情页可以显示真实 Issue/PR 业务字段，同时保留所有旧诊断能力（移至独立诊断抽屉）。
- 本地会多保存 Issue/PR 正文这类来源内容；它和标题一样只来自用户已授权的 GitHub 仓库，仍受本地优先与只读边界约束。
- 新增页面依赖 nullable 字段；以后继续采集评论、Review、CI 或 Commits/Files 时，须另行决策与授权，不能在 UI 用占位或猜测补足。

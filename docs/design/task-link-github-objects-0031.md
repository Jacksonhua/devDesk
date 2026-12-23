# 0031 — TaskLink 到 GitHub PR／Issue

- 日期：2026-12-24（Asia/Shanghai）
- 范围：在同一 TaskLink 模型中增加 GitHubPullRequest、GitHubIssue 两种目标；不改 PR/Issue 同步、Activity 或 Task 生命周期。

## 身份与数据

- 无新 migration：复用 0020 的 `task_links` 表及其既有类型 CHECK、`UNIQUE(task_id,target_type,target_id)` 与 Task 外键。
- 稳定 `target_id` 是内部复合键 `repositoryId:objectId`：
  - `GITHUB_PULL_REQUEST`：`repositoryId` + `github_pull_requests.pull_request_id`；
  - `GITHUB_ISSUE`：`repositoryId` + `github_issues.issue_id`。
- 不使用 `number`、标题、URL、Task Project 或 `project_repos.id` 作为全局键；同一 `#42` 在不同仓库或 PR/Issue 类型之间完全独立。`create_task_link` 在 `BEGIN IMMEDIATE` 中检查对应复合键的本地同步行存在且 `missing_at IS NULL`；重复建立返回原 link 不建第二行；`GITHUB_PULL_REQUEST`/`GITHUB_ISSUE` 之外的 Branch、Review 等不支持类型明确拒绝。
- Task 逻辑删除/恢复沿用既有机制：Task 删除后 `list_task_links` 与新建都返回 `task-not-found`，SQL 行保留；恢复后同一 link 身份、创建时间、目标身份原样可见。只有显式解除、且只按 `(link_id, task_id)` 删除 link；没有外部写入。

## 读取投影

`TaskLinkView.githubTarget` 是当前同步快照的只读元数据：`repositoryId/repositoryFullName/objectId/number/title/state/htmlUrl/authorLogin/draft`、来源更新时间、最近同步/确认、missingAt、freshness/refreshedInLatest。PR/Issue 改名、仓库改名/转移只改变这些投影字段，link.id/target_id/created_at 不变。`projects` 是所有显式 active `project_repos(provider='github', external_repo_id=repository_id)` 所属 Project 的 `{id,name,status}`（含归档状态，按名称排序）；可以不关联任何 Project 或跨多个 Project，不猜 Task 所属 Project，不修改 ProjectRepo，也不因此新建归属。

可用性（`available/unavailable/missing` + code/message）：

- `source-disabled` / `source-unavailable`：GitHub Source 停用、健康不是 AVAILABLE（例如授权撤销/错误）等，链接保留并显示最后快照。
- `source-unverified`：没有可用的该类 scope 同步记录。
- `source-sync-failed` / `source-sync-cancelled`：最近 PR 或 Issue scope 同步失败/取消，仅让该目标类型不可用；链接/快照保留。
- `target-missing`：目标行存在且 `missing_at` 非空（最近一次成功的 GitHub 同步不再返回它）但保留最后快照，或目标本地行已不存在（没有 `githubTarget` 元数据）。不会静默删除 link。
- freshness `STALE` 独立用“GitHub 数据可能已过期”提示，不混同于身份缺失或 Task 状态。
- Activity 不新增/改写，Task 不因 PR `MERGED`/Issue `CLOSED` 自动完成或改变状态；ProjectRepo 取消关联只影响目标 Project 上下文。

## UI（复用 0020 的 Task 详情区块）

- 区块标题统一为“关联对象”，计数、空态、错误/重试、列表及解除按钮共用。选中候选用 `<optgroup>` 区分 Agent 会话、GitHub Pull Request、GitHub Issue；候选显示仓库全名、仓库内编号、标题，候选集排除已关联和 `missingAt` 非空目标。表单仍调用同一个 `createTaskLink(taskId,targetType,targetId)`，成功后用返回列表更新。
- GitHub 行区分 PR 与 Issue 图标/标签，显示标题、`owner/repo #number`、状态 `OPEN/CLOSED/MERGED`、作者、`目标 Project：…` 或“未关联 Project”、最近确认；不可用/缺失显示真实原因和最后快照，解除按钮始终可用。历史未知 targetType（如预留但尚未实现的类型）将得到后端“不支持显示”的诚实占位，不崩溃。
- 独立加载 Agent 与 GitHub 候选：任一侧失败只在表单上方显示对应错误和重试按钮，不隐藏已加载的链接或另一侧可用候选；创建/解除失败保留原列表并显示 `role=alert`。
- 复用试算/现有 tokens，无新导航或样式体系；窄屏继续纵向堆叠。

## 测试

- `tests/task_links_github.rs`：复合身份不按 number/标题匹配（同号不同仓库/类型）；非法 ID、缺失目标、`missing_at` 目标不可新建；创建校验内部行存在；跨 Project 显示显式 active ProjectRepo（多个项目，忽略软移除）；重复幂等、不改 Task/Activity；改名/转移保留 link 身份并显示新标题/仓库；同步失败仅影响对应目标类型、来源停用/不可用、missing_at、目标行缺失均保留并标原因；取消项目 GitHub 关联仅清 Project 上下文；Task 删除隐藏→恢复原 link→重复解除幂等。
- 既有 `tests/task_links.rs` 回归 AgentSession 目标；前端 `TaskLinksSection.test.tsx` 新增 GitHub 候选复合 targetId 创建、PR/Issue 分组、项目上下文/过期提示/不可用与缺失、GitHub 候选失败重试等测试；Tasks 页面既有测试覆盖共用抽屉。

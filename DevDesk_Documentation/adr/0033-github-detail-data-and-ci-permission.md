# ADR-0033：GitHub Issue / PR 深度详情数据只读采集

- **状态：** Accepted
- **日期：** 2026-12-25
- **相关：** ADR-0004（只读）、ADR-0009（健康/同步/鲜度独立）、ADR-0018（GitHub App 单账号最小权限）、ADR-0032（详情字段扩展）

## 背景

0063 已展示 Issue/PR 基础业务字段；Review 状态、CI Checks、评论正文、Review 讨论、Commits 与 Files Changed 仍在界面显示「未获取」。用户确认继续补齐这些能力的真实只读采集。它们不在原列表响应中，需要新增 GitHub REST GET 端点。

## 决定

1. 新增 migration `0023_github_detail_cache.sql` 和只读缓存表 `github_detail_cache`，按 `(subject_type, repository_id, subject_id, area)` 保存规范化 JSON 与独立同步状态（`SUCCEEDED/PARTIAL/FAILED`、真实 `SourceReason`、`synced_at`）。`area`：
   - Issue：`COMMENTS`
   - PR：`REVIEWS`、`COMMENTS`、`REVIEW_COMMENTS`、`COMMITS`、`FILES`、`CHECKS`、`MERGEABLE`
2. 只调用 GET 端点：Issue 评论、PR conversation comments、PR reviews、review comments、commits、files、单 PR 详情（mergeable/head sha）、check-runs、combined commit status。Reviews/comments/commits/files 复用既有 **Pull requests: Read** / **Issues: Read**；**Checks: Read** 与 **Commit statuses: Read** 是 CI 所需的新只读权限，必须由 GitHub App 所有者在 GitHub 侧设置并重新批准，代码不会修改 App 权限或授权流程。
3. 深度采集作为现有 PR / Issue 同步命令的第二个独立 pass 执行，基础列表同步的分页、ETag、覆盖、健康与事务语义不变。每个 area 独立成功/失败：失败只更新状态，不清空旧 `data_json`；`github_ci_permission_denied` 只影响 `CHECKS`，不阻断其它区域。基础同步失败/401 仍按既有逻辑处理。
4. 不保存 File patch 源码；Files 只保存文件名、状态、增删统计与 changes。评论/Review 正文、提交消息按纯文本展示，不注入 HTML、不写入日志或错误消息。没有写 GitHub 的入口，也没有 mutation API。
5. UI 用 `reviewSummary` / `ciSummary` 展示列表摘要，用单对象详情接口展示评论、Review、Commits、Files 明细；任何区域缺失、失败或权限不足都必须显示真实状态，不能伪装为 0、成功或失败。

## 后果

- 深度采集每个 PR 会多次请求 GitHub，可能触及用户级 rate limit；遇到限流停止本轮剩余详情，保留已抓取的数据与上次缓存，并在 UI 给出可重试原因。不改变固定 TTL/刷新周期。
- 现有 `docs/integrations/github-app-readonly-0023.md` 需列为「0064 追加权限」，在所有者批准 Checks/Commit statuses 之前 CI 显示「CI 需要授权」。
- 继续遵守“只读外部系统”：所有新增请求都是 GET，不创建/编辑/关闭/合并/评审任何 Issue 或 PR。

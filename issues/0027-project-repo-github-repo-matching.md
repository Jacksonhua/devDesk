---
id: 27
title: ProjectRepo 与 GitHubRepo 匹配和确认
milestone: M3
type: AFK
label: ready-for-agent
status: done
blocked_by: [5, 26]
started_at: 2026-12-19T09:52:36.450Z
completed_at: 2026-12-19T10:42:44.340Z
---

# 0027 — ProjectRepo 与 GitHubRepo 匹配和确认

## What to build

让用户已确认的 ProjectRepo 关联与稳定身份 GitHubRepo 建立明确关系：从本地 Git remote 观察和规范化 URL 提候选，由用户确认正确匹配。不同 URL 形式、改名或转移仍指向同一 GitHubRepo，不因字符串变化产生重复关联，也不自动把 Project 与仓库身份合并。

## Acceptance criteria

- [x] 候选由本地观察到的 remote 与已同步 GitHubRepo 的规范化 URL 匹配产生，明确标注为候选，不把 URL 字符串相等当作正式身份。
- [x] 用户能确认／修正 ProjectRepo ↔ GitHubRepo 关系；一个 GitHubRepo 可由多个 ProjectRepo／不同 Project 合法关联，不限制为独占。
- [x] 外部 Repository ID 优先，SSH／HTTPS、大小写等差异可归一候选；多个候选时让用户选，不自动猜测。
- [x] 仓库改名或转移后的 URL 变化沿用同一关联与同一 GitHubRepo，不产生第二个对象或重复 ProjectRepo；关系可解除且不删 GitHubRepo 历史。
- [x] 匹配只读处理 DevDesk 内部元数据，不修改本地 remote、GitHub 仓库或 Project 名称。
- [x] UI 区分未关联、候选待确认、已确认；测试覆盖 URL 多形式、多 Project、多候选、改名／转移和解除。
- [x] 只接受已同步 GitHubRepo；不引入 Review、远端 Branch 或未同步仓库。

## Blocked by

- [0005](0005-project-repo-association.md)
- [0026](0026-github-repo-sync.md)

## 依据

- [ADR-0015](../DevDesk_Documentation/adr/0015-observed-remote-association-and-github-identity.md)
- [GitHub 集成：Project 与 Repository 关联](../DevDesk_Documentation/architecture/GITHUB_INTEGRATION.md)

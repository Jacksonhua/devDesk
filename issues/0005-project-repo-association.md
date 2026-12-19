---
id: 5
title: 从本地 remote 证据确认 ProjectRepo 关联
milestone: M1
type: AFK
label: ready-for-agent
status: done
blocked_by: [3]
started_at: 2026-12-19T05:17:03.471Z
completed_at: 2026-12-19T06:10:39.960Z
---

# 0005 — 从本地 remote 证据确认 ProjectRepo 关联

## What to build

在项目详情中把本地 Git 观察到的 remote URL 作为证据，向用户提出 ProjectRepo 候选，由用户确认、修正或解除 Project 与远程仓库的关联。一个 Project 可关联多个远程仓库，同一远程仓库也可被多个 Project 关联。这个工单只管理内部关联，不实现任何远程同步；URL 不作为 Project 身份，也不能单独作为稳定远程仓库身份。

## Acceptance criteria

- [x] 项目详情区分显示“本地观察到的 remote URL”与用户确认的 ProjectRepo 关联，不把前者自动当后者。
- [x] 用户可确认多个 remote 候选、修正关联或解除关联；重复同一关联不产生重复记录，同一 Repo 可关联多个 Project。
- [x] SSH／HTTPS 等 URL 规范化形式可用于提出候选，但提示这是候选证据；不从 URL 相同推导 Project 合并或远程对象身份。
- [x] 无 remote 或 remote 不可访问时能保持无关联，不报伪造关联；失败不删除现有 ProjectRepo。
- [x] 解除关联只删内部关联，不删除 Project、历史 Activity 或其他 Project 的关联。
- [x] 界面明确标注尚未远程同步；不加入 GitHub API 或其他远程读取。
- [x] 测试覆盖多 remote、不同 URL 形式、重复确认、解除与复杂子模块场景；不将普通文件夹猜测为远程仓库。

## Blocked by

- [0003](0003-confirm-local-git-project.md)

## 依据

- [ProjectRepo 模型](../DevDesk_Documentation/architecture/DATA_MODEL.md), [PRD Projects](../DevDesk_Documentation/product/PRD.md)
- [ADR-0015](../DevDesk_Documentation/adr/0015-observed-remote-association-and-github-identity.md), [ADR-0012](../DevDesk_Documentation/adr/0012-project-as-user-curated-workstream.md)

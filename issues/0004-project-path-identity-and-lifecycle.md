---
id: 4
title: ProjectPath 身份、共享根、失联与归档
milestone: M1
type: AFK
label: ready-for-agent
status: done
blocked_by: [3]
started_at: 2026-12-19T04:37:11.152Z
completed_at: 2026-12-19T05:11:25.726Z
---

# 0004 — ProjectPath 身份、共享根、失联与归档

## What to build

让 ProjectPath 的合并、移动与生命周期符合已确认模型：Git 工作树顶层、每个 linked worktree 独立、非 Git 根仅由用户确认；同一 Project 不重复登记同一根，一个目录可由用户显式加入多个 Project；路径可访问性与用户归档意图分开。支持归档／恢复、移除关联，不因目录消失自动删除或归档。

## Acceptance criteria

- [x] ProjectPath 以规范化根路径与真实文件系统身份去重，唯一性是“Project＋根”，不是全局路径唯一；大小写、软链接／junction 的测试覆盖真实身份归一。
- [x] 同一 Project 不得重复添加同一根；用户可显式把已登记目录加入另一个 Project。
- [x] Git worktree 顶层和主工作树分别登记；创建／登记 linked worktree 不会把两者当作同一 ProjectPath，也不单凭共享 common Git dir 合并 Project。
- [x] monorepo 子目录不创建新 ProjectPath；用户可通过明确的非 Git 根操作确认独立 ProjectPath，而不是自动猜测。
- [x] 外置盘或目录暂时不存在时只显示路径不可访问；下次成功验证可恢复，不改变 ACTIVE／ARCHIVED，不删 Project、Task 或历史。
- [x] 归档／取消归档只切换用户意图与默认列表可见性，全部数据保留；移除 ProjectPath 关联不删 Session、Task 或 Activity。
- [x] V1 不提供 Project 硬删除、级联删除或清空历史入口。

## Blocked by

- [0003](0003-confirm-local-git-project.md)

## 依据

- [ProjectPath 模型](../DevDesk_Documentation/architecture/DATA_MODEL.md)
- [ADR-0013](../DevDesk_Documentation/adr/0013-non-destructive-project-merge.md), [ADR-0014](../DevDesk_Documentation/adr/0014-canonical-project-paths-and-availability.md)

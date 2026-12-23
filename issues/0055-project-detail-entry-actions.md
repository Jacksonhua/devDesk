---
id: 55
title: "项目详情页：进入自动刷新与 Windows 资源管理器入口"
milestone: M1
type: AFK
label: ready-for-agent
status: in_progress
blocked_by: []
started_at: 2026-12-23T11:02:50.243Z
---

# 0055 — 项目详情页：进入自动刷新与 Windows 资源管理器入口

## What to build

在项目详情页现有 UI 重构基础上，补齐两项已确认行为：

1. 进入项目详情页时自动执行一次本地只读观察，使页面首次呈现为最新状态；不做轮询，离开页面即停止，手动“刷新观察”继续保留。
2. 为每条可访问的本地工作副本增加“在资源管理器中打开”入口，本阶段先只实现 Windows。

进入页面时若为了减少等待先展示旧快照，必须明确显示“正在刷新”，不能把旧快照当作最新状态；观察失败时保留上次成功观察并显示错误与重试。自动观察和手动刷新都只读取本地 ProjectPath / Git 观察，不触发 GitHub 数据、Issue / Pull Request 同步，也不重新进行 ProjectRepo / GitHubRepo 匹配。

资源管理器入口打开该工作副本的根目录（Git worktree 根或非 Git 根），不修改文件、Git 或 GitHub 状态。路径暂不可访问时禁用并说明原因；打开失败时显示错误，不自动改开父目录。通过受控的 Tauri 后端命令确认路径存在且为目录后调用 Windows 资源管理器，前端不得拼接 explorer.exe 命令行；其他平台的适配不在本任务内。

不改数据库结构，也不改现有 API 契约语义（如新增打开目录的本地命令，仅作为独立新增能力）。原有刷新观察、路径增删共享、GitHub 关联和合并/拆分/归档功能保持不变。

## Acceptance criteria

- [x] 进入项目详情页时自动执行一次本地观察（复用手动刷新观察相同的本地只读逻辑），成功后页面展示最新状态。
- [x] 加载期间若展示旧快照，必须明确标识正在刷新，不能把旧快照当作最新状态。
- [x] 观察失败时保留上次成功快照并明确显示错误与重试入口。
- [x] 页面停留期间不进行定时轮询；离开页面后不继续自动观察；手动“刷新观察”仍可用。
- [x] 进入时自动观察和手动刷新都只针对本地 ProjectPath / Git；不触发 GitHub 数据同步、Issue / Pull Request 同步或 ProjectRepo / GitHubRepo 匹配。
- [x] Windows 下每条可访问的本地工作副本提供“在资源管理器中打开”按钮，点击打开其根目录（Git worktree 根或非 Git 根），且不修改文件、Git 或 GitHub 状态。
- [x] 路径暂不可访问时资源管理器按钮禁用并说明原因；打开失败显示错误，不能自动打开父目录。
- [x] 通过受控的 Tauri 后端命令校验目录存在且可访问后调用 Windows 系统资源管理器；不在前端拼接 explorer.exe 命令行；暂不实现其他平台。
- [ ] 不改数据库结构；不改现有 API 契约语义；原有刷新、路径管理、GitHub 关联、合并、拆分与归档功能保持。

## Blocked by

None - can start immediately.

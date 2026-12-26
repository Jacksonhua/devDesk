---
id: 73
title: "将 DevDesk 版本统一升级为 v1.0.0"
milestone: M4
type: AFK
label: ready-for-agent
status: done
blocked_by: []
started_at: 2026-12-26T03:10:43.320Z
completed_at: 2026-12-26T03:14:16.237Z
---

# 0073 — 将 DevDesk 版本统一升级为 v1.0.0

## What to build

按仓库发布流程把 DevDesk 当前版本从 0.1.0 统一升级为 1.0.0：更新根 package.json、apps/desktop/package.json、apps/desktop/src-tauri/Cargo.toml、apps/desktop/src-tauri/tauri.conf.json，并同步 Cargo.lock 中的 devdesk 包版本。桌面应用侧栏版本显示改为 v1.0.0，并与 package.json 保持单一来源，避免后续版本再次漂移。同步更新描述当前构建产物的开发文档文件名/路径。不要创建 tag、push 或创建 GitHub Release；保持 README 当前“尚无正式安装包”的发布事实。历史审计、历史设计/工单中的 0.1.0 记录不重写，测试用 0.1.0-test 等夹具版本不改。

## Acceptance criteria

- [x] package.json、apps/desktop/package.json、apps/desktop/src-tauri/Cargo.toml、apps/desktop/src-tauri/tauri.conf.json 的版本均为 1.0.0，且 tools/release/release-version.mjs 的清单一致性检查通过。
- [x] apps/desktop/src-tauri/Cargo.lock 中 devdesk 包版本同步为 1.0.0。
- [x] 桌面侧栏版本显示为 v1.0.0，并与 package.json 版本保持同步（由同一版本值驱动，或有测试保证一致）；不改变侧栏布局或其他 UI 行为。
- [x] 当前构建文档中的安装包文件名/路径更新为 DevDesk_1.0.0_x64-setup.exe（apps/desktop/README.md、docs/README.md）；历史审计、历史工单/spec 和测试夹具中的 0.1.0 不重写。
- [x] 运行相关前端聚焦测试、发布版本测试和桌面构建均通过；未创建 tag、未 push、未创建 Release，README 不虚构已发布安装包。
- [x] 最终 main 与任务 worktree 干净且分支已合入，按真实验收证据通过 main 看板勾选并完成任务。

## Blocked by

None - can start immediately.

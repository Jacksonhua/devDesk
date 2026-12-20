---
id: 43
title: "主题切换：Header 右上角紧凑图标按钮"
milestone: M1
type: AFK
label: ready-for-agent
status: done
blocked_by: []
started_at: 2026-12-20T15:49:27.203Z
completed_at: 2026-12-20T15:58:40.128Z
---

# 0043 — 主题切换：Header 右上角紧凑图标按钮

## What to build

将 Daylight/Graphite 主题切换从侧栏系统分组整行按钮移除，改为页面 Header 右上角操作区的图标小按钮（太阳/月亮），与刷新等操作对齐；Overview、使用共享 PageHeader 的页面及 Settings 均可访问，保持无障碍名称、键盘焦点、即时切换与持久化，不改业务逻辑。

## Acceptance criteria

- [x] 移除侧栏系统分组里的浅色模式/深色模式整行导航项，不再占据侧栏垂直空间。
- [x] Overview Header 右上角操作区新增 34px 左右的紧凑图标按钮（太阳/月亮），位于刷新操作附近，保持清晰的 hover/focus 与无障碍名称。
- [x] 使用共享 PageHeader 的其他页面及 Settings 在右上角操作区也显示同款小图标按钮，窄屏可用。
- [x] 主题切换即时生效、持久化，刷新后恢复；暗色/浅色两套主题及 Overview 其他行为不回归。
- [x] 受影响前端测试与全量测试通过，并用真实运行截图验证新按钮位置与两套主题。

## Blocked by

None - can start immediately.

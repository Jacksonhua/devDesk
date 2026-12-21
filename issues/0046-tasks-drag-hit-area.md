---
id: 46
title: "修复 Tasks 拖拽落点范围：空列下方与列间空隙"
milestone: M1
type: AFK
label: ready-for-agent
status: done
blocked_by: []
started_at: 2026-12-21T13:59:06.552Z
completed_at: 2026-12-21T14:14:00.633Z
---

# 0046 — 修复 Tasks 拖拽落点范围：空列下方与列间空隙

## What to build

修复 Tasks 看板拖拽改状态的真实可用性问题：0045 实现只在卡片进入当前列 section 边界内才接收 dragover/drop，而空列只有约 93px 高，用户拖到空列下方看板区域或在列间空隙松手时不会落列。将所有列在纵向上撑满看板可用高度（空列也有足够落点），并把 dragover/drop 处理提升到看板容器，按目标列或指针横坐标最近列解析落点，使列间空隙和看板空白也能可靠落列；保持跨列才调用 setTaskStatus、同列 no-op、失败不乐观移动、不写回列内排序。相关样式只复用现有 tokens，补足 cursor/title 的拖拽提示。不改 API/IPC/DB，不改业务。

## Acceptance criteria

- [x] 复现根因已确认：空列高度仅内容高度时，拖到空列下方空白处落在看板容器，原实现无 dragover/drop 处理。
- [x] 所有状态列在纵向上等高于看板可用高度（空列也撑开、不会截断卡片），看板在视口内自然填满且不出现页面级横向溢出。
- [x] 把 dragover/drop 解析提升到看板容器：指针在列上时取该列，在列间空隙或看板空白时按横坐标取最近状态列；高亮、drop 与最终调用 setTaskStatus 的列一致。
- [x] 保持拖拽业务语义：同列 no-op、跨列只调用一次 setTaskStatus、不乐观移动、失败保留原列并显示错误、不写回列内排序；键盘/触屏抽屉状态选择不回归。
- [x] 增加可发现的拖拽提示（卡片 pointer/grab 光标与 title 文案），不增加常驻拖拽把手或装饰。
- [x] 新增/更新组件测试覆盖“空列下方空白”和“列间空隙”落点，以及同列/失败回归；运行聚焦、受影响旧测试、TypeScript、build 与真实 Tauri 隔离窗口验证。

## Blocked by

None - can start immediately.

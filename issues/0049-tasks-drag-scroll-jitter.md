---
id: 49
title: "修复 Tasks 拖拽到边缘时页面震动：去除叠加自动滚动"
milestone: M1
type: AFK
label: ready-for-agent
status: done
blocked_by: []
started_at: 2026-12-21T15:03:51.759Z
completed_at: 2026-12-21T15:09:58.366Z
---

# 0049 — 修复 Tasks 拖拽到边缘时页面震动：去除叠加自动滚动

## What to build

修复 Tasks 拖拽到看板可视区边缘时页面/看板抖动：0048 自定义的 requestAnimationFrame 横向滚动与 Chromium 原生拖拽自动滚动叠加，实测约 1300px/s，且滚动时旧列高亮滞留、命中未随指针下当前列更新。移除自定义 rAF 自动滚动（保留浏览器原生滚动容器拖拽自动滚动）；拖放命中改为始终按当前可见列矩形 + 指针 clientX 计算（不信任滚动中可能滞留的 event.target），在看板滚动事件中按保存的指针位置同步 dragOverStatus 高亮，drop 仍按当前指针位置解析实际列并调用现有 setTaskStatus。保留 0047 dragDropEnabled=false、0048 整卡拖影与 120ms 高亮过渡；不改数据/API/DB。

## Acceptance criteria

- [x] 移除自定义 rAF 边缘自动滚动及 dragEdgeScrollStep 依赖，避免与 Chromium 原生拖拽自动滚动叠加造成超速/抖动；保留横向滚动容器原生自动滚动。
- [x] 命中解析只依据当前列 getBoundingClientRect（扣除实时 scrollLeft）与指针 clientX，不依赖滚动后可能滞留的 event.target；看板 scroll 事件期间按最近指针位置同步目标列高亮。
- [x] 在 1008px 宽真实/隔离 QA 中拖至右边缘并保持：滚动单调、速度明显回落（无约 1300px/s 叠加）、高亮始终与 elementFromPoint 当前列一致；在滚动后的目标位置松开时能落到指针所在列。
- [x] 保留整卡拖影、空白/列间落点、同列 no-op、失败不乐观移动、键盘/触屏抽屉替代与 0047 Windows 原生拦截关闭；跑聚焦/全量测试、TypeScript、构建并重开预览。

## Blocked by

None - can start immediately.

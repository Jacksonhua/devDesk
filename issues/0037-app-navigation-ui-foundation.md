---
id: 37
title: "DevDesk 应用导航壳与共用 UI 基座"
milestone: M0
type: AFK
label: ready-for-agent
status: done
blocked_by: [1]
started_at: 2026-12-19T01:50:26.934Z
completed_at: 2026-12-19T02:12:42.373Z
---

# 0037 — DevDesk 应用导航壳与共用 UI 基座

## What to build

按 `UI_UX_SPEC` 与 `DESIGN.md`（Awesome Design MD 的 `linear.app` 风格）先建立 DevDesk 产品界面的共用骨架，让后续业务切片在同一个壳中扩展：应用导航与路由容器、设计 tokens、可复用控件和统一状态表达。设计参考：用户分享的抖音视频《为什么你用 AI 做出来的后台，总有一股模板味？》（阿帅实验室，https://v.douyin.com/7x0yyFRDu68/）中可借鉴的去模板化思路，例如统一左侧导航图标并按功能分组、精简重复的顶部操作栏、明确信息层级。视频画面只作启发，像素值不是硬性规范，视觉冲突时以 `DESIGN.md` 与 `UI_UX_SPEC` 为准。

## Acceptance criteria

- [x] 应用壳承载主导航与路由：Overview、Projects、Agents、Tasks、GitHub、Activity、Settings；当前未接入的功能显示可解释的未接入状态，不编造假数据或指标。
- [x] 把 DESIGN.md 的 linear.app 约束落为共享 tokens：画布／表面／文字／细线／主强调色／成功色、圆角、间距、字体层级与焦点环；页面不得自行发明不一致的视觉体系。
- [x] 交付共用控件与状态：按钮、输入／选择、搜索、状态徽章、面板或卡片、模态／抽屉基础；Loading、Empty、Error、Permission Denied、Unavailable 有文字说明、可恢复动作且不只靠颜色。
- [x] 现有 0001 的最小数据库健康页迁入新壳并继续展示真实数据，作为新壳首条真实界面切片。
- [x] 键盘可操作导航、按钮与表单，焦点可见，语义标签和文本对比度合格；窄屏约 500px 宽度时导航与内容仍可读可操作。
- [x] 设计参考只吸收统一图标、按功能分组导航、精简顶部层级等可验证原则；不照搬视频中的具体像素值为硬性要求，冲突时以 DESIGN.md 和 UI_UX_SPEC 为准。
- [x] 自动化测试或浏览器走查验证共用壳与状态组件；后续任务可复用，不需重造导航、tokens 或基础状态组件。
- [x] 不提前实现 0012 Overview 聚合或 0006 Task 看板等业务逻辑，不加入 Notifications、未验证 DSH 等 V1 范围外内容。

## Blocked by

- [0001](0001-desktop-walking-skeleton.md)

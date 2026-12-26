---
id: 71
title: "产品官网式双语 README 与 DevDesk 品牌视觉升级"
milestone: M4
type: AFK
label: ready-for-agent
status: done
blocked_by: []
started_at: 2026-12-26T01:39:54.143Z
completed_at: 2026-12-26T02:17:07.784Z
---

# 0071 — 产品官网式双语 README 与 DevDesk 品牌视觉升级

## What to build

把根 README 重做为 Graphite Ledger 风格的双语产品官网（README.md 简体中文、README.en.md English），并以附件 2 的三片式几何结构为起点重新设计 DevDesk 正式品牌标志，同步替换 AppShell 侧栏品牌标记、apps/desktop/app-icon.png 与 src-tauri/icons 图标集，更新 DESIGN.md 品牌规则。

首屏按「语言切换 → 新标志＋品牌横幅 → 一句话定位 → 真实状态徽章 → 下载最新版／开始使用／界面预览／特性／更新日志 → 当前真实 Overview 截图」组织；向下展示 Overview、Projects、Tasks、Activity、Agents、GitHub 的真实截图，再给模块摘要、快速开始、只读边界、技术信息与文档入口。

视觉：炭黑 Graphite Ledger 画布、发丝线、Muted Indigo 交互；珊瑚色只用于品牌标志（炭黑圆角底板＋三片珊瑚面）；不照搬红猫的橙红视觉和装饰元素。附件 2：C:\Users\asd11\.dsh\attachments\v1\objects\07\0797a36d2d3727216d7d59fc3916e019d2f044d21b9cc517085276e85ca04c2b。

事实边界：仓库没有 LICENSE，不加许可徽章、不称开源许可；当前无 GitHub Release、版本为 0.1.0，不虚构版本、安装包或 SHA-256；下载入口遵循 0070 的 Latest Release 约定，当前仍可从源码运行；更新日志指向 GitHub Releases。截图必须是品牌更新后的真实应用界面，不使用合成 UI。

实现前先在任务 worktree 写设计 spec 并提交，请用户 review 后再进入实现；遵循 brainstorming → writing-plans 流程。

## Acceptance criteria

- [x] 新品牌标志完成：基于附件 2 重新设计为三片珊瑚面＋炭黑圆角底板；README、AppShell 侧栏、应用图标与 Tauri 图标集使用同一母版，DESIGN.md 补充品牌规则。
- [x] README.md 重构为简体中文产品官网式首页，新增结构对应的 README.en.md，顶部可互相切换，不照搬红猫视觉。
- [x] 首屏包含语言切换、品牌横幅、一句话定位、诚实状态徽章、五个入口，以及品牌更新后重新捕获的真实 Overview 截图。
- [x] 界面预览使用品牌更新后的真实截图覆盖 Overview、Projects、Tasks、Activity、Agents、GitHub（必要时脱敏），旧的不一致截图替换，具有双语 alt 与图注。
- [x] 徽章与下载文案不虚构：不加 LICENSE 徽章、不宣称开源许可，不写死 v1.0.0、Release 或 SHA-256；保留 0070 的 Latest Release 下载入口与 SHA256SUMS 说明，更新日志指向 GitHub Releases。
- [x] 双语文档的内部链接、锚点、图片路径校验通过；本地 GitHub 风格渲染在深/浅宿主与桌面/窄屏下检查通过。
- [x] 新图标在 16/32/128/1024px 可辨识，Tauri 图标资源有效；受影响的 AppShell／导航测试通过，并运行 pnpm --dir apps/desktop build。

## Blocked by

None - can start immediately.

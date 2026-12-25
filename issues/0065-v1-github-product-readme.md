---
id: 65
title: "V1 1.0 的 GitHub 产品首页 README"
milestone: M4
type: AFK
label: ready-for-agent
status: done
blocked_by: []
started_at: 2026-12-25T15:33:10.412Z
completed_at: 2026-12-25T15:49:03.189Z
---

# 0065 — V1 1.0 的 GitHub 产品首页 README

## What to build

当前 README 是内部文档中心（标注 1.4-draft），首屏是几十条内部文档导航，并把尚无实现的 AI V2 规划与工单列为入口，不适合作为 V1 1.0 的 GitHub 公开首页。本任务只重写根 README 并整理文档入口，不改产品代码、不升版本号、不打 tag、不创建 GitHub Release。

方向：把根 README 改成面向 GitHub 访客的产品发布页，说明 DevDesk 是 Windows 上本地优先的个人开发工作台：聚合 Project／任务／活动，只读观察本地 Git、经验证的 AI Coding Agent 会话元数据和用户明确选择的 GitHub 仓库。旧文档索引迁到单独文档入口；AI V2 文档留在仓库中，但不作为 1.0 能力或首页导航。写之前核对实际已交付的代码与工单，不能用 0032–0035 或 0064 未完成的能力冒充 1.0；1.0 冻结范围须先由用户确认。

## Acceptance criteria

- [x] 根 README 首屏清晰给出产品定位、Windows 平台和 V1 1.0 边界；不再以「文档版本 1.4-draft」或内部文档索引开头。
- [x] 功能摘要只列已交付且能指向代码或工单证据的 V1 能力，按 Overview、Projects、Tasks、Activity、Agents、GitHub 归纳；未完成的 0032–0035、0064 能力不写成已发布。
- [x] 明确 V1 不含内置 AI 摘要、AI 对话或自动修改／完成任务；AI V2 规划与工单不列入首页导航，也不营销为 1.0 功能。
- [x] 使用真实运行截图（至少一张，优先当前 V1 界面）并写替代文本；图片采用仓内相对路径且 GitHub 可渲染，不引用失效或未跟踪资源。
- [x] 安装／运行段列出 Windows 10／11、WebView2、安装包或源码构建前置与命令；只链接真实存在的 Release 资产，未发布的下载、版本号和校验值不得虚构。
- [x] 明确本地优先和只读安全边界：外部系统语义只读、Agent 仅元数据、GitHub 仅用户选定仓库且只读、本地 SQLite 数据位置，以及实际代码支持的云服务／遥测／自动更新边界。
- [x] 原 README 的内部文档索引迁到独立文档入口并在新 README 底部保留少量用户／贡献者入口链接；相对链接与锚点校验通过。
- [x] 不修改产品代码；验证包括 Markdown 链接检查和渲染预览，并在交付报告列出验证结果及待用户决定事项（LICENSE、1.0 冻结范围、Release 发布）。
- [x] 本任务不包含版本号升级、tag、push、GitHub Release 或发布安装包；这些须另行确认后执行。

## Blocked by

None - can start immediately.

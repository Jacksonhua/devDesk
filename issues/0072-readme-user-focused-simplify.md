---
id: 72
title: "面向最终用户的简洁双语 README 整改"
milestone: M4
type: AFK
label: ready-for-agent
status: done
blocked_by: []
started_at: 2026-12-26T02:46:59.004Z
completed_at: 2026-12-26T02:53:16.185Z
---

# 0072 — 面向最终用户的简洁双语 README 整改

## What to build

重新设计根目录 README.md 与 README.en.md，面向最终用户，以简洁、克制的 Graphite Ledger 产品首页呈现。严格按 Hero（产品介绍）→ Download（下载最新版）→ Features（四个核心能力）→ Preview（Overview、Projects、Tasks 三张现有真实截图）→ Trust（本地优先与数据安全）→ Getting Started（普通用户开始使用）→ Footer（相关链接）的顺序组织。复用现有 hero 与截图，不重新生成或修改图片；中英文结构一致、内容对应，保留 GitHub Markdown 兼容性。

本次只调整文档。不得修改产品功能、业务逻辑、应用 UI、应用配置或图片资源。把技术栈、Rust/Node/pnpm 前置条件、源码运行、构建命令、构建流程和产物路径、数据库和日志路径、SQLite 备份恢复机制等开发者内容保留在合适的开发文档（优先复用 apps/desktop/README.md，如有缺口再补充）。不伪造用户指南、Release、版本号、安装包、文件大小或 SHA256；保留 GitHub Repository、Latest Release 与 Releases 地址，下载入口继续指向 https://github.com/Jacksonhua/devDesk/releases/latest，明确当前暂无正式安装包。Changelog 可指向 GitHub Releases 页面；用户使用指南当前不存在，不伪造链接。所有 Markdown 内部链接与图片路径必须验证有效。

## Acceptance criteria

- [x] 用户打开 README 能立即理解 DevDesk 是什么：Hero 仅保留产品名、定位“你的本地开发工作台”、简短介绍、Windows 10/11、本地优先/数据自主标签以及“下载最新版”“查看界面”“开始使用”入口，不堆徽章或技术栈。
- [x] Download 是醒目的主要操作区：入口指向 https://github.com/Jacksonhua/devDesk/releases/latest，不伪造安装包名、版本号或文件大小；当前未有正式安装包时明确说明暂未发布，并为版本、发布时间、Windows x64 安装包、大小、SHA256、历史版本/更新日志预留清晰结构。
- [x] Features 只呈现四个核心能力且内容与需求一致：Projects 项目管理、Tasks 任务看板、Agents AI Coding 会话（仅元数据、不读取正文）、GitHub 仓库动态（仅明确选择的授权仓库），每项 1–3 条简洁说明。
- [x] Preview 只保留 Overview、Projects、Tasks 三张现有真实截图，复用现有图片不重新生成，宽度统一、说明简短，其他页面不在 README 展示。
- [x] Trust 简洁准确说明本地 SQLite、无需云账号、无云同步/遥测/分析、Git 与 GitHub 只读、AI 仅会话元数据、不修改源码/Git 分支/远程；不展示数据库路径、日志路径或备份实现细节。
- [x] Getting Started 只保留普通用户五步：下载安装、添加或发现本地项目、连接 AI Coding 工具、按需连接 GitHub、开始管理项目和任务；不出现 Rust/Node/pnpm/源码运行/构建命令，不伪造不存在的用户指南链接。
- [x] Footer 保留 GitHub Repository、Releases、Changelog、开发者文档等必要入口；PRD、数据模型、内部设计记录和开发工作流不再作为普通用户主要入口。
- [x] README.md 与 README.en.md 信息架构一致、内容对应、语气简洁友好，保留语言互链与原有 GitHub Repository/Releases 地址；GitHub Markdown 兼容，不使用不支持的交互组件。
- [x] 将 README 中移除的开发者内容保留到合适开发文档（优先复用 apps/desktop/README.md，必要时小幅补充），无技术说明丢失；不改产品功能、业务逻辑、应用 UI、配置或图片资源。
- [x] 所有 Markdown 内部链接、锚点与图片路径验证有效；核对无伪造 Release/版本/资产或用户指南；完成最终 diff、构建/测试影响说明与验收结果记录。

## Blocked by

None - can start immediately.

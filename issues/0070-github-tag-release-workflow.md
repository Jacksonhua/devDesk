---
id: 70
title: "GitHub 标签发布工作流与 Latest Release 下载入口"
milestone: M4
type: AFK
label: ready-for-agent
status: done
blocked_by: []
started_at: 2026-12-26T01:14:09.083Z
completed_at: 2026-12-26T01:21:56.615Z
---

# 0070 — GitHub 标签发布工作流与 Latest Release 下载入口

## What to build

新增由版本 tag 触发的 GitHub Actions 发布工作流：在 Windows runner 上构建 DevDesk 的 NSIS x64 安装包，校验产物，生成 SHA256SUMS，并为该 tag 创建或更新 GitHub Release。README 的下载入口改为指向 GitHub Latest Release。

发布流程需要可重复执行、失败时不产出误导性的 Latest Release，并且 tag 版本必须与仓库中的版本字段一致；正式版 Release 不是 draft/prerelease。workflow_dispatch 仅用于构建验证，不创建 Release。当前 V1 只支持 Windows，因此本次只为 Windows x64 配置构建，不伪造 macOS/Linux 安装包。本任务不创建或推送 tag，也不实际发布 Release。

## Acceptance criteria

- [x] 新增 .github/workflows/release.yml：push v* tag 触发，workflow_dispatch 可手动构建验证但不创建 Release。
- [x] 工作流使用 windows-latest，安装 Node.js 24、固定版本 pnpm 与 Rust stable，使用锁文件安装依赖，并运行项目已有的测试和 NSIS 发布构建脚本。
- [x] 发布前校验 tag 的语义版本与 package.json、apps/desktop/package.json、apps/desktop/src-tauri/Cargo.toml、tauri.conf.json 的版本一致；不一致或非 v<semver> tag 时明确失败且不发布。
- [x] 构建后用 apps/desktop/scripts/verify-windows-bundle.mjs 校验安装包，并产出安装包与 SHA256SUMS.txt；将两者上传为 workflow artifact。
- [x] 对稳定版 tag 创建或更新对应的正式 GitHub Release（非 draft/prerelease），使用 GITHUB_TOKEN 最小权限、自动 notes，并上传校验通过的安装包和 SHA256SUMS.txt；上传完成前不把 Release 标成 Latest。
- [x] 预发布 tag 创建 prerelease，不抢占 Latest Release；重复运行或已存在同 tag Release 时可安全重试，不生成重复 Release。
- [x] README 首屏与安装段的下载入口指向 https://github.com/Jacksonhua/devDesk/releases/latest，并说明 Release 提供 Windows x64 安装包与 SHA256SUMS；不再保留“v1.0.0 尚未发布、暂无下载”的旧说明。
- [x] 提供面向维护者的发布步骤/故障恢复说明，覆盖版本字段更新、tag 推送、手动干跑、预发布与失败重试；不修改产品代码、不升版本号、不创建 tag、不 push、不实际发 Release。
- [x] 验证工作流 YAML/表达式与脚本语法、版本校验的成功/失败场景、README 链接；在报告中记录未能本地执行 GitHub 托管的实际构建/发布这一步。

## Blocked by

None - can start immediately.

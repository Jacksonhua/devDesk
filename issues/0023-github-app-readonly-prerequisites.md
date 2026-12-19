---
id: 23
title: GitHub App 最小只读权限与测试仓库前置
milestone: M3
type: HITL
label: ready-for-human
status: done
blocked_by: []
started_at: 2026-12-19T05:27:47.228Z
completed_at: 2026-12-19T05:31:42.249Z
---

# 0023 — GitHub App 最小只读权限与测试仓库前置

## What to build

这是外部配置与权限确认，不是软件实现。由用户在 github.com 准备一个供 DevDesk 使用的 GitHub App，启用 device flow，确定只读 Repo／PR／Issue 所需的最小权限，并提供只安装到专用测试仓库的授权环境。产出供 0024 使用的非秘密配置和已验证权限清单；不能把私钥、client secret 或访问令牌写入仓库或工单。

## Acceptance criteria

- [x] GitHub App 已在 `github.com` 注册并启用 device flow；V1 不准备 OAuth App 宽泛 scope 路径、手填 PAT 或 GitHub Enterprise Server。
- [x] 权限严格限定为读取所选仓库 Repo、PR、Issue 所需的只读集合；逐项记录权限名称、读取对象和 API 验证依据，不授予写权限或多余账户范围。
- [x] 准备的授权／安装仅覆盖用于验证的测试仓库，不用生产敏感仓库作默认测试对象。
- [x] 向实现交付非秘密的 App 标识与配置位置；client secret、私钥、令牌不经工单、文档或普通数据库传递。
- [x] 记录撤销及重新授权的预期操作；确认后续测试可以使用该 App，真实令牌联调交给 0024 与 0035。
- [x] 若实现发现某项只读 API 需要额外权限，先回写说明并让用户确认，不能默默扩大权限。

## Blocked by

None - can start immediately.

## 依据

- [ADR-0018](../DevDesk_Documentation/adr/0018-github-app-device-authorization.md)
- [GitHub 集成规范](../DevDesk_Documentation/architecture/GITHUB_INTEGRATION.md)
- [GitHub：Generate a user access token for a GitHub App](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app)

---
id: 24
title: GitHub device flow、令牌刷新与撤销
milestone: M3
type: AFK
label: ready-for-agent
status: done
blocked_by: [11, 23]
started_at: 2026-12-19T06:33:15.820Z
completed_at: 2026-12-19T06:55:20.648Z
---

# 0024 — GitHub device flow、令牌刷新与撤销

## What to build

仅针对 `github.com` 的单个已连接账号，提供 GitHub App 的 device flow 授权和完整凭据生命周期：显示配对码与状态，获取短时 user access token 与 refresh token，只在操作系统安全凭据存储保存，按需刷新，支持本机撤销／清除并报告可理解的授权失效。它形成用户可见的连接状态和 GitHub Source 的运行基础。

## Acceptance criteria

- [x] 用户从设置发起 device flow，看到一次性配对码、有效期／状态与取消；只有实际成功后才标记已连接，并限制为一个已连接 GitHub 账号。
- [x] 不使用 OAuth App 宽泛 scope、手填 PAT 或第二个账号作为回退；仅请求已验证的最小只读权限，可撤销。
- [x] token／refresh token 只进入操作系统安全凭据库；数据库、配置、日志、UI 不含令牌明文，仅存可引用身份或必要元数据。
- [x] 短时 user token 过期可用刷新流程恢复；刷新／轮换后不留下旧有效凭据；无法刷新时停止同步并显示重新授权，不无限重试。
- [x] 撤销授权／清除本地凭据后停止同步、移除或失效本地凭据并保留历史快照；提示可恢复状态而不泄密。
- [x] 凭据缺失、过期、撤销、权限不足与网络错误的 Sync Result／Source Health 区分正确；限流或普通请求失败不是“授权失效”。
- [x] 用模拟授权服务器／可注入时钟测试配对过期、拒绝、成功、刷新、撤销和脱敏；不依赖真实账号或真实令牌做自动测试。

## Blocked by

- [0011](0011-source-health-sync-freshness.md)
- [0023](0023-github-app-readonly-prerequisites.md)

## 依据

- [ADR-0018](../DevDesk_Documentation/adr/0018-github-app-device-authorization.md), [ADR-0019](../DevDesk_Documentation/adr/0019-source-instance-and-sync-ownership.md)
- [GitHub 集成：授权](../DevDesk_Documentation/architecture/GITHUB_INTEGRATION.md)

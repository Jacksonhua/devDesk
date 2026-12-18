# ADR-0018：GitHub 使用 GitHub App 与 device flow，且只连 github.com 单账号

- **状态：** Accepted
- **日期：** 2026-12-19

## 背景与决策

OAuth App 的 `repo` scope 过于宽泛，手工 PAT 也不是良好的默认桌面体验。V1 仅支持 `github.com` 的单个已连接用户账号，采用 GitHub App 加 device flow。用户只把 App 安装到自己明确选择的仓库，App 权限限定为读取 Repo、PR、Issue 所需的最小只读集合。采用会过期的 user access token 与 refresh token，令牌只存操作系统安全凭据库，不写入普通数据库、配置或日志；不将 OAuth App 宽泛 `repo` scope 或手填 PAT 作为默认路径。

## 后果

刷新令牌与撤销授权是正常流程。具体只读权限集合须按 GitHub API 实际依赖在实现前锁定并测试；V1 不支持 GitHub Enterprise Server。

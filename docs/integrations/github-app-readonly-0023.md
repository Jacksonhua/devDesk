# GitHub App 只读前置记录（0023）

本记录是 0023 的交付物，供 0024 的 device flow 实现与 0035 的人工验收使用。它只记录非秘密配置、最小只读权限及其 API 依据、专用测试仓库和撤销／重新授权操作；不包含私钥、client secret、access token 或 refresh token。真实令牌的获取、刷新、撤销和逐端点调用在 0024／0035 验证。

**确认日期：** 2026-12-19  
**配置确认者：** GitHub App 与测试仓库所有者 Jacksonhua

## 1. 非秘密配置与位置

| 项目 | 值 |
|---|---|
| 平台 | 仅 `github.com`；V1 不支持 GitHub Enterprise Server |
| App 名称 | DevDesk-Jacksonhua |
| App slug | `devdesk-jacksonhua` |
| App ID | `6293993` |
| Client ID | `Iv23liMYJd5Ovjjl3CAg` |
| App 公开页 | <https://github.com/apps/devdesk-jacksonhua> |
| App 设置页（仅所有者维护，不是运行时配置源） | <https://github.com/settings/apps/devdesk-jacksonhua> |
| 专用测试仓库 | <https://github.com/Jacksonhua/devdesk-github-test>（私有） |
| App 安装范围 | **Only select repositories** → 仅 `Jacksonhua/devdesk-github-test` |

**非秘密配置位置：** 本文件。0024 的 device flow 使用 Client ID；App ID、slug 与测试仓库信息仅用于标识和实现／验收交接。以上值都不是凭据，可以进入仓库文档与实现配置；实现时不要复制出不一致的值。

所有者已于 2026-12-19 确认完成下列 GitHub 设置：

- 在 `github.com` 注册 GitHub App，并开启 **Enable Device Flow**。
- 开启 **User-to-server token expiration**，以便 device flow 返回 `expires_in`、`refresh_token` 和 `refresh_token_expires_in`。按 GitHub 当前文档，user access token 有效期为 8 小时，refresh token 为 6 个月；0024 应以实际响应字段为准，不把时长写死为常量。
- `Request user authorization (OAuth) during installation` 关闭；device flow 不需要 callback 或 setup URL。
- Webhook 未启用，不订阅事件；V1 只轮询读取。
- 不准备 OAuth App 的宽泛 `repo` scope、手填 PAT 或 GitHub Enterprise Server 路径。

## 2. 最小只读权限与 API 依据

权限设置由所有者在 GitHub App 的 **Permissions & events → Repository permissions** 中确认。0023 基线的以下三项为 **Read-only**：

| 权限名称 | 级别 | 读取对象／用途 | REST API 依据 |
|---|---|---|---|
| **Metadata** | Read-only | Repo 的稳定身份与基础元数据；确认 user access token 可访问的已安装仓库 | `GET /repos/{owner}/{repo}`；`GET /user/installations/{installation_id}/repositories` |
| **Pull requests** | Read-only | 所选仓库的 Pull Request 列表与详情 | `GET /repos/{owner}/{repo}/pulls`；`GET /repos/{owner}/{repo}/pulls/{pull_number}` |
| **Issues** | Read-only | 所选仓库的 Issue 列表与详情 | `GET /repos/{owner}/{repo}/issues`；`GET /repos/{owner}/{repo}/issues/{issue_number}` |

**API 依据：** GitHub 官方 [Permissions required for GitHub Apps](https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps) 将上述 endpoint 分别列在 Metadata（read）、Pull requests（read）和 Issues（read）下，并标明可使用 user access token（UAT）。权限级别选择见 [Choosing permissions for a GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app)。

未授予写权限或多余范围：

- 0023 基线阶段 Repository permissions 中仅上述三项为 Read-only；**Contents、Actions、Checks、Commit statuses、Administration、Webhooks** 等其余权限全部 No access。代码从不读取文件 patch 源码，只保存 Reviews、评论、Commits、Files 元数据（文件名/状态/增删统计）和 CI 聚合结果。
- 不授予 Organization permissions 或 Account permissions。
- App 只安装在专用测试仓库；user access token 只能访问 App 权限、安装仓库范围和用户本人权限的交集。

**验证状态：** 2026-12-19 本任务核对了官方权限映射并由所有者确认设置；本任务没有签发或使用真实 user access token，也没有调用需要真实 token 的 GitHub API。真实 device flow、refresh、撤销和逐端点最小权限验证属于 0024／0035。若实测发现某项只读 API 需要额外权限，必须先回写说明并让用户确认，不能默默扩大权限。

### 0064 追加的只读权限（需 GitHub App 所有者重新批准）

0064 为 Pull Request / Issue 详情采集评论、Review、Commits、Files 和 CI 状态：

| 权限名称 | 级别 | 读取对象／用途 | REST API 依据 |
|---|---|---|---|
| **Checks** | Read-only | PR head commit 的 Check Runs 汇总与明细 | `GET /repos/{owner}/{repo}/commits/{ref}/check-runs` |
| **Commit statuses** | Read-only | PR head commit 的 commit statuses | `GET /repos/{owner}/{repo}/commits/{ref}/status` |

- Reviews、评论、Commits、Files 分别使用现有 **Pull requests: Read** 与 **Issues: Read** 即可，无需额外权限。
- 这两项只用于 CI 状态；如果 App 还没有授予，深采集会只把 PR 的 `CHECKS` 区域标记为 `github-ci-permission-denied` 并保留旧检查数据，Review/评论/Commits/Files 与 PR 列表仍正常同步。
- 所有者需在 GitHub App 设置中把 **Checks** 与 **Commit statuses** 设为 **Read-only**，然后让已安装该 App 的账号/组织重新批准（可能需要重新授权或更新安装）。在此之前界面会显示「CI 需要授权」及真实原因；不得把缺失 CI 数据显示成失败或通过。
- 本仓库代码不会修改 GitHub App 权限设置；这一步是外部运维动作。

补充观察：公开 App 页 <https://github.com/apps/devdesk-jacksonhua> 在 2026-12-19 可访问，显示 App 名称、所有者与主页。测试仓库为私有，匿名访问返回 404；本任务没有用任何凭据绕过私有可见性，仓库内容与安装设置以上述所有者核对为准。

## 3. 专用测试仓库与安装边界

- 用于验证的仓库是独立的私有仓库 `Jacksonhua/devdesk-github-test`（<https://github.com/Jacksonhua/devdesk-github-test>），不是 DevDesk 项目仓库 `Jacksonhua/devDesk`，也不使用生产敏感仓库作为默认测试对象。
- App 的安装范围仅为 **Only select repositories → `Jacksonhua/devdesk-github-test`**；安装不等于用户授权，0024 仍须通过 device flow 取得该用户的 user access token。
- App 权限与安装范围不是采集范围：Runtime 仍必须由用户明确选择要同步的仓库，不能因 token 可见就自动采集全部仓库。

## 4. 撤销与重新授权

以下为预期操作，供 0024 实现和 0035 验收：

1. **撤销用户授权：** GitHub → **Settings → Integrations → Applications → Authorized GitHub Apps** → DevDesk-Jacksonhua → **Revoke**。撤销会使代表该用户签发的 user access token／refresh token 失效。0024 同时应提供清除本机凭据的入口：清除操作系统安全凭据库中的凭据、停止同步、保留历史快照，并进入可重新授权的状态；遇到撤销或无法刷新时提示重新授权，不无限重试。
2. **移除仓库访问或卸载：** GitHub → **Settings → Integrations → Applications → Installed GitHub Apps** → DevDesk-Jacksonhua → **Configure**。可在 **Repository access** 中把范围改为仅测试仓库，或 **Suspend** 临时阻止访问、**Uninstall** 卸载。撤销用户授权不会自动卸载 App；卸载也不会自动撤销用户授权。要完全停止访问，应同时撤销用户授权并卸载（或收窄仓库范围）。
3. **重新授权：** 确认 App 仍安装且只覆盖测试仓库；在 DevDesk 的 GitHub 设置中重新发起 device flow，显示一次性配对码并打开 <https://github.com/login/device>，由用户在浏览器输入配对码并批准。不得回退到 PAT 或第二个 GitHub 账号；V1 只保留一个已连接账号。
4. **刷新与重新授权边界：** user access token 过期时用 refresh token 刷新。refresh token 轮换后旧 refresh token 和旧 user access token 不再有效（见 [Refreshing user access tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/refreshing-user-access-tokens)）；若 refresh token 失效或过期，重新走完整 device flow。device flow 生成的令牌刷新时不需要 client secret；若使用 client secret，不得把它写入仓库、工单、文档、普通数据库或日志。
5. **权限变更：** 如未来新增权限，安装所有者需要重新批准；0024／0035 在任何扩权前按 0023 的约定回写说明并取得用户确认。
6. **私钥与 client secret：** V1 的 device flow 与刷新不需要私钥；如已生成 client secret，使用 device flow 取得的令牌刷新时也不需要它。0023 未接收、写入或保存任何私钥、client secret 或访问令牌；所有者自行将它们保存在密码管理器或操作系统安全凭据库中，不交付给实现方。如怀疑泄露，应撤销相关授权／令牌，并在 GitHub App 设置中删除并重新生成对应密钥。

官方操作依据：[Reviewing and revoking authorization of GitHub Apps](https://docs.github.com/en/apps/using-github-apps/reviewing-and-revoking-authorization-of-github-apps)、[Reviewing and modifying installed GitHub Apps](https://docs.github.com/en/apps/using-github-apps/reviewing-and-modifying-installed-github-apps)、[Generating a user access token for a GitHub App](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app)。

## 5. 交接给 0024 / 0035

- 0024 的 device flow 请求使用 Client ID（不是 client secret 或 App ID）；授权请求可带 `scope=offline_access`，使本次授权即使 App 未开启令牌过期也返回会过期的 user access token 与 refresh token。设备码默认 15 分钟有效，轮询必须遵守返回的 `interval`，处理 `authorization_pending`、`slow_down`、`expired_token`、`access_denied` 与 `device_flow_disabled`。
- access token、refresh token 及其过期信息只进入操作系统安全凭据存储；数据库、配置、日志、UI 只保存引用或必要元数据，不出现明文令牌。
- 真实令牌联调与逐端点权限验证由 0024／0035 使用上述测试仓库完成；本任务只交付非秘密前置配置与记录。

相关文档：[ADR-0018](../../DevDesk_Documentation/adr/0018-github-app-device-authorization.md)、[GitHub 集成规范](../../DevDesk_Documentation/architecture/GITHUB_INTEGRATION.md)、[工单 0023](../../issues/0023-github-app-readonly-prerequisites.md)。

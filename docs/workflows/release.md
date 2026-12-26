# GitHub 标签发布流程

DevDesk 的 Windows 安装包由 [.github/workflows/release.yml](../../.github/workflows/release.yml) 在 tag push 时构建，并发布到 GitHub Releases。README 的下载入口固定指向 [Latest Release](https://github.com/Jacksonhua/devDesk/releases/latest)。

当前只构建并发布 **Windows x64 的 NSIS 安装包**。不生成 macOS／Linux 安装包，也尚未配置代码签名。

## 维护者发布步骤

1. 确认要发布的提交已合入 `main`，`main` 干净并与 `origin/main` 同步，且计划中的验证已完成。
2. 把以下版本字段更新为同一个 semver，例如 `1.0.0`：
   - `package.json`
   - `apps/desktop/package.json`
   - `apps/desktop/src-tauri/Cargo.toml` 的 `[package].version`
   - `apps/desktop/src-tauri/tauri.conf.json`

   如果 `apps/desktop/src-tauri/Cargo.lock` 随 Cargo 更新了 `devdesk` 的版本，也一并提交。版本可以使用预发布后缀，例如 `1.0.0-rc.1`。
3. 提交版本字段并推送 `main`。
4. 创建并推送 tag；tag 必须是 `v` 加与版本字段完全一致的 semver：

   ```powershell
   git tag -a v1.0.0 -m "DevDesk v1.0.0"
   git push origin v1.0.0
   ```

5. 打开 GitHub **Actions → Release**，等待该 tag 的运行完成。成功后会生成标题为 `DevDesk <tag>` 的 GitHub Release，资产为：
   - `DevDesk_<version>_x64-setup.exe`
   - `SHA256SUMS.txt`
6. 用发布页的下载链接和校验文件做一次核对。稳定版 Release 会成为 Latest Release；带 `-` 的预发布 tag 会标记为 prerelease，不会抢占 Latest Release。

不要在 tag 发布后修改或删除该 tag 再重打同名 tag；需要修正版本时发布一个新版本。工作流不会自动创建、移动或推送 tag。

## 版本校验

`tools/release/release-version.mjs` 会在测试和构建之前检查 tag 与四个版本字段：

- tag 必须是 `v<semver>`，例如 `v1.2.3` 或 `v1.2.3-rc.1`；
- tag 去掉 `v` 后必须与四个 manifest 的版本完全一致；
- 任一 manifest 版本不一致、tag 不符合 semver 或“版本是 `1.0.0` 但 tag 是 `v1.0.0-rc.1`”时，工作流立即失败，不进入构建，也不创建 Release。

## 手动干跑

在 Actions 的 **Release** 页面选择 **Run workflow**，对任意分支手动运行：

- 会执行版本一致性检查、桌面测试、NSIS 构建、安装包校验和资产准备；
- 不会创建 Release 或 tag，只在 workflow artifact 中保留 `DevDesk-<version>-windows-x64`（安装包与校验文件，保留 14 天）。

手动运行使用的是检出分支当前的版本字段，因此它不等价于某个 tag 的发布。

## 失败与重试

- 版本校验、测试、构建或安装包校验失败时，不会创建 Release。
- 失败后可以在 Actions 中 **Re-run failed jobs**。已存在同 tag 的 Release（包括未完成的 draft）时，工作流不会创建第二个：它先以 `--clobber` 重新上传安装包和 `SHA256SUMS.txt`，再发布仍为 draft 的 Release。
- 新建 Release 时通过 `gh release create` 传入资产：CLI 先创建 draft，上传资产后再发布，因此上传完成前不会成为 Latest Release。
- 已存在的 Release 若 prerelease 状态与当前 tag 不一致，或同一 tag 存在多个 Release，工作流会明确失败，需人工处理后再重试。
- 失败运行产生的 draft 不是 Latest Release；修正后重跑即可重新上传并发布。

## 权限与边界

- 工作流默认只有 `contents: read`；仅构建 job 为创建／更新 Release 申请 `contents: write`，使用 GitHub 自动提供的 `GITHUB_TOKEN`，不需要 PAT 或额外 secrets。checkout 不保留凭据。
- 发布使用 GitHub CLI 的 `gh release` 命令和仓库自带版本号、测试、构建与安装包校验脚本；Release assets 只包含实际构建并校验通过的 Windows 安装包和校验文件。
- 代码签名不在此工作流内。安装器未签名，Windows SmartScreen 可能提示未知发布者；发布前请用 `SHA256SUMS.txt` 核对下载文件。
- GitHub 托管的 Windows runner 实际构建／发布无法由本地脚本替代验证；首次发布前应先在 Actions 手动干跑并查看真实日志。

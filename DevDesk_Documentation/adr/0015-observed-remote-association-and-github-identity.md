# ADR-0015：区分本地 remote 证据、ProjectRepo 关联与 GitHubRepo

- **状态：** Accepted
- **日期：** 2026-12-18

## 背景与决策

本地 Git remote URL、用户确认的 Project 与远程仓库关联，以及可同步的远程仓库身份不能混为一谈。ProjectPath 读到的 Git remote URL 是观察证据；ProjectRepo 是用户确认的 Project 与远程仓库关联；GitHubRepo 是以 GitHub 外部 Repository ID 为稳定身份的只读同步对象。GitHub 匹配优先使用外部 ID；SSH、HTTPS 等 URL 规范化只用于提出候选。仓库改名或转移沿同一外部 ID 更新，不生成新关联。V1 不对非 GitHub remote 做远程同步，它们只保留为本地观察到的 remote。

## 后果

URL 变化不得被当成仓库身份变化；同一仓库的多个 URL 形式不得产生重复 GitHubRepo。ProjectRepo 与 GitHubRepo 的关联需显式建模，不能用字符串 URL 充当主键。

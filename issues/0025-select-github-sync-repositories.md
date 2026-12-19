---
id: 25
title: 由用户选择要同步的 GitHub 仓库
milestone: M3
type: AFK
label: ready-for-agent
status: done
blocked_by: [24]
started_at: 2026-12-19T07:01:53.803Z
completed_at: 2026-12-19T07:18:54.363Z
---

# 0025 — 由用户选择要同步的 GitHub 仓库

## What to build

授权连接之后，让用户明确选择希望 DevDesk 采集的 GitHub 仓库；App 只安装／授权到用户选择的仓库。授权可见范围不等于采集范围：不自动把 token 能看见的全部仓库加入同步，也不以扫描后静默扩充清单。

## Acceptance criteria

- [x] 用户可查看可选择的仓库并逐个／批量加入同步范围，选择由明确操作产生；初始集合为空，不因 token 可见就自动导入。
- [x] 只对已安装 App 且被用户选中的仓库建立同步目标；可见但未选中的仓库不进入后续 Repo／PR／Issue 同步计划。
- [x] 可移除某个同步范围，之后不再调度该仓库；移除范围不物理删除已保存历史，再选回来可幂等接续。
- [x] 授权或安装失败、组织审批待定、仓库不可访问时显示真实原因与可恢复动作，不偷偷改用其他凭据。
- [x] 选择／取消与账号连接状态关联明确；不能在已撤销／断开账号后继续后台同步。
- [x] 不在此工单实现 Pull Request、Issue 或 Repo 内容同步，但所选范围应可供 0026–0029 使用；测试覆盖显式选择、空初始集、取消与重选。

## Blocked by

- [0024](0024-github-device-flow-token-lifecycle.md)

## 依据

- [PRD GitHub 与 ADR-0018](../DevDesk_Documentation/product/PRD.md), [GitHub 集成数据范围](../DevDesk_Documentation/architecture/GITHUB_INTEGRATION.md)

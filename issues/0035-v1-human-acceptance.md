---
id: 35
title: V1 候选版人工验收与签署
milestone: M4
type: HITL
label: ready-for-human
status: open
blocked_by: [32, 33, 34]
---

# 0035 — V1 候选版人工验收与签署

## What to build

由用户／产品负责人对已构建的 Windows V1 候选版做真实端到端验收，而不是用实现者自述替代。按 PRD P0–P4、核心场景和已接受 ADR 走实际工作流；决定通过、退回缺陷或有条件通过。人工发现的问题记录为明确缺陷／后续工单，不能关闭后默默宣称全部通过。

## Acceptance criteria

- [ ] 在干净 Windows 环境安装候选版并按基本流程启动；重启数据保留，有可用的备份并验证恢复测试证据。
- [ ] 用户真实完成：扫描确认 Project 与路径关联、纠正／归档、Git 状态、Task 创建／编辑／流转／优先级／截止日期／删除恢复、Project 合并／拆分、查看时间线，从真实数据验证 Overview 与两类 Needs Attention。
- [ ] 至少 Codex、OpenCode、Claude Code 各自按支持范围经真实版本验证，展示来源显式元数据、项目关联、证据状态与可追溯来源；不泄露消息正文、工具输出或摘要。
- [ ] GitHub 使用专用测试仓库完成 GitHub App 连接、只读同步 Repo／PR／Issue、Project 关联、TaskLink；授权刷新与撤销可用，部分失败与限流不覆盖成功数据，不出现写操作入口。
- [ ] 核对只读边界：外部源码／暂存／引用／远端及 GitHub 状态未被改，通知／系统推送／DSH 支持声明／Review／远端 Branch／AI 推断／自动清理等范围外能力未伪装实现。
- [ ] 通过项有真实证据；任何失败项写清环境、步骤、影响与修复归属。只有用户明确签署 V1 验收通过后本工单才是 `done`。
- [ ] 验收记录不得包含真实 Token、私密对话、工具输出或未脱敏日志。

## Blocked by

- [0032](0032-wal-safe-backup-restore.md)
- [0033](0033-cross-source-failure-drills.md)
- [0034](0034-performance-ttl-calibration.md)

## 依据

- [PRD 验收标准与核心场景](../DevDesk_Documentation/product/PRD.md), [V1 完成定义](../DevDesk_Documentation/development/DEVELOPMENT_PLAN.md)
- [README 的已接受决定](../DevDesk_Documentation/README.md)

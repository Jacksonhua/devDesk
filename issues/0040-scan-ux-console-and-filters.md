---
id: 40
title: "扫描体验：隐藏 Git 控制台并优化目录过滤与上限提示"
milestone: M1
type: AFK
label: ready-for-agent
status: done
blocked_by: []
started_at: 2026-12-20T12:50:23.586Z
completed_at: 2026-12-20T13:17:07.971Z
---

# 0040 — 扫描体验：隐藏 Git 控制台并优化目录过滤与上限提示

## What to build

修复本地项目扫描的用户体验，不改变外部只读边界和“扫描只产生候选、用户显式确认 Project”的语义。

1. Windows：所有生产路径启动的 Git 子进程统一使用隐藏控制台窗口标志（CREATE_NO_WINDOW），包括扫描／确认／刷新所用 Git 命令与 Git Source 健康检查；打包态扫描、刷新不应再出现瞬时控制台窗口。
2. 主动过滤：不跟随符号链接／junction／重解析点；对扫描根以下的目录按名称跳过常见无需关注的目录（至少包含 .git、.hg、.svn、node_modules、build、dist、target、.next、.turbo，兼容 Windows 大小写）；已有 .git 标记的工作副本根仍识别为独立候选；扫描根自身不因目录名被跳过。统计被过滤数量与原因，不把每个普通跳过都当作 warning。
3. 扫描覆盖结果结构化：不再用一个 truncated 布尔混淆目录／深度／候选／警告等不同原因；返回具体停止原因、实际值与上限；界面用中文说明命中哪个上限、已访问多少目录、如何缩小范围。警告达到记录上限后继续发现目录，不再据此中止扫描。
4. 界面 warning 按类型用友好中文呈现，内部代码放次要详情。
5. projects.scan_completed 日志记录停止原因、访问目录数、警告与过滤统计，保持现有脱敏规则（不记录绝对路径、remote、Git stderr）。
6. 更新受影响测试与相关文档，保持扫描／确认／刷新对工作树和 .git 字节级只读不变。

## Acceptance criteria

- [x] Windows 生产路径的所有 Git 子进程统一设置隐藏控制台窗口标志（CREATE_NO_WINDOW），覆盖扫描／确认／刷新和 Git Source 健康检查；打包态扫描多个工作副本时无控制台闪窗，原有只读与超时保护不变。
- [x] 扫描遍历不跟随符号链接、junction 或重解析点，并默认跳过扫描根以下名为 .git、.hg、.svn、node_modules、build、dist、target、.next、.turbo 等目录；被过滤目录不成为候选且不会逐条产生 warning 干扰扫描。
- [x] 目录过滤不影响真实工作副本识别：含 .git 目录或 .git 文件的扫描根本身仍可成为候选，已确认路径的可用性观察与只读指纹行为不回归。
- [x] 扫描结果用结构化原因区分目录数、递归深度、候选数、警告数等上限并报告实际计数／上限；警告数达到记录上限后继续发现目录，不再笼统显示为安全上限。
- [x] Projects 页面用清楚中文显示具体停止原因、已访问目录数、候选数与可执行建议，并将内部 warning 代码降为次要详情；前端测试覆盖各停止原因。
- [x] projects.scan_completed 日志包含停止原因、访问目录数、警告与过滤统计，仍不泄露绝对路径、remote 或 Git stderr；相关 Rust／前端聚焦测试、格式化与受影响检查通过。
- [x] 更新相关设计／README 说明，列出默认过滤目录、扫描边界和停止原因语义，并确认扫描仍只产生候选、不自动确认或合并。

## Blocked by

None - can start immediately.

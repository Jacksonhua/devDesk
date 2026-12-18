# ADR-0014：ProjectPath 以规范化的工作副本根为身份，访问状态独立

- **状态：** Accepted
- **日期：** 2026-12-18

## 背景与决策

ProjectPath 不是任意路径字符串：Git 来源是其工作树顶层，每个 linked worktree 各自是一条路径；非 Git 来源取用户确认的项目根。大小写、软链接和 junction 按实际文件系统身份归一。同一 Project 不重复登记同一根；一个目录可由用户显式加入多个 Project，因此唯一性是“Project＋根路径”。AgentSession 的工作目录只有在精确命中，或唯一归属于某个已确认根时才能自动关联；命中多个 Project 或只能依靠共同 Git 仓库推断时只给建议。用户将 Project 标为 ACTIVE／ARCHIVED 只表达意图；路径可访问性是独立观察状态。路径暂时不存在不触发归档或删除，下次成功扫描可恢复可访问状态。归档可恢复且保留数据；移除关联不删除 Session、Task 或 Activity。首个切片不做 Project 级联硬删除。

## 后果

匹配必须处理文件系统真实身份而非只做字符串相等。monorepo 子目录不制造新 ProjectPath，共享仓库的不同 worktree 也不因仓库相同而自动归入同一 Project。

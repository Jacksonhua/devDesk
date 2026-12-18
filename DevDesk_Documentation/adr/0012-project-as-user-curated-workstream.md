# ADR-0012：Project 是用户确认的工作流容器

- **状态：** Accepted
- **日期：** 2026-12-18

## 背景与决策

同一个远程仓库可以被多个 Project 合法使用，多个本地工作副本也可能属于同一个 Project，因此路径或 remote URL 相同不能决定 Project 身份。Project 被定义为用户拥有的工作流／分组容器，不等于本地工作副本、Git 仓库或 GitHub 仓库。自动发现默认对每个发现的本地工作副本或未关联的远程仓库提出一个 Candidate Project；相同 remote 只能产生合并建议，不能静默合并。由用户确认、合并或拆分 Project，并维护其内部关联。Project、ProjectPath、ProjectRepo 等 DevDesk 内部编排属于用户可编辑的元数据；Task 是唯一由用户管理的工作项，这一区分不是外部只读的例外。

## 后果

Project 身份以用户确认为准。合并、拆分时的关联迁移规则由后续 ADR-0013 确定为非破坏性重分组；远程仓库 URL 或外部 ID 只能作为候选匹配证据。

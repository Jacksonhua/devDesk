# ADR-0017：Task 可自由流转，活动事件与变更原子提交，删除为逻辑删除

- **状态：** Accepted
- **日期：** 2026-12-18

## 背景与决策

V1 固定 `BACKLOG`、`TODO`、`IN_PROGRESS`、`REVIEW`、`DONE`、`CANCELLED` 六种 Task 状态；箭头只表示建议看板顺序，不是严格状态机，普通 Task 可以移动到任意状态。进入 `DONE` 写 `completed_at`，离开 `DONE` 清空，`CANCELLED` 不写完成时间。Task 当前状态表是事实源；Task Service 处理创建、状态变更、完成等写入时，与对应内部 `TASK_*` ActivityEvent 在同一数据库事务中原子提交，不由定时扫描 Task 表推导。这类事件的发生时间是 DevDesk 直接确认的用户操作时间，`collected_at` 记录 DevDesk 接收／确认该操作的时间。删除 Task 为可恢复的逻辑删除，默认看板、待办计数和 Needs Attention 排除它，TaskLink 与 Activity 历史保留并随 Task 隐藏。

## 后果

所有 Task 查询必须一致地排除已逻辑删除项，恢复时保留原链接和历史。Task 活动历史不能因物理删除或状态表重建而消失。

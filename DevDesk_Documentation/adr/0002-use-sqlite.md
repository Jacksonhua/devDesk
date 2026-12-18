# ADR-0002：SQLite 作为 V1 唯一数据库

- **状态：** Accepted
- **日期：** 2026-12-18

## 背景与决策

V1 使用 SQLite；MySQL / PostgreSQL 仅预留扩展。无需额外安装数据库服务，符合 Local-first。业务通过 Repository 访问，V1 不做多数据库切换。

-- 0019 — AgentSession status evidence and transition tracking.
-- Additive only: the four standard status values remain constrained by 0015.
-- status_native keeps the provider's explicit mapping basis (for example a Codex
-- task_started/task_complete event) next to the normalized status. status_observed_at
-- is DevDesk's last successful confirmation of that state, distinct from collected_at
-- and from the provider's Source freshness. The cursor/count pair lets a later scan
-- process only newly appended lifecycle observations without replaying history.
ALTER TABLE agent_sessions ADD COLUMN status_native TEXT;
ALTER TABLE agent_sessions ADD COLUMN status_observed_at INTEGER;
ALTER TABLE agent_sessions ADD COLUMN status_cursor TEXT;
ALTER TABLE agent_sessions ADD COLUMN status_processed_count INTEGER
    CHECK (status_processed_count IS NULL OR status_processed_count >= 0);

-- 0018 — AgentSession project association, explicit user decisions and the
-- provider's own project grouping (for Codex: state_5.sqlite project roots).
ALTER TABLE agent_sessions ADD COLUMN working_directory_canonical TEXT;
ALTER TABLE agent_sessions ADD COLUMN project_association_source TEXT
    CHECK (project_association_source IS NULL OR project_association_source IN ('AUTO', 'USER'));
ALTER TABLE agent_sessions ADD COLUMN project_association_updated_at INTEGER;
ALTER TABLE agent_sessions ADD COLUMN source_group_key TEXT;
ALTER TABLE agent_sessions ADD COLUMN source_group_label TEXT;

CREATE INDEX idx_agent_sessions_source_group
    ON agent_sessions(provider_id, source_group_key);

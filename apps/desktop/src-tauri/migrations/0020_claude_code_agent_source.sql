-- 0022 — third verified Agent Provider: Claude Code 2.1.185.
-- Registration is static; runtime health, enabled and sync history stay on its
-- single Source row (`agent_claude_code`). No Claude files or tables are
-- modified or created here; DevDesk only reads the user's JSONL metadata later.
INSERT INTO agent_providers
    (id, provider_key, display_name, adapter_key, created_at, updated_at)
VALUES
    ('claude_code', 'claude_code', 'Claude Code', 'claude_code', 0, 0);

INSERT INTO sources
    (id, source_type, provider_key, display_name, enabled, health, config_json,
     refresh_ttl_ms, created_at, updated_at)
VALUES
    ('agent_claude_code', 'AGENT', 'claude_code', 'Claude Code', 1, 'UNKNOWN', '{}', 300000, 0, 0);

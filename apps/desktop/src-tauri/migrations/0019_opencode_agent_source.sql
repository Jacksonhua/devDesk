-- 0021 — second verified Agent Provider: OpenCode desktop 2.4.1.
-- Registration is static; runtime health, enabled and sync history stay on its
-- single Source row (`agent_opencode`). No OpenCode tables are modified or
-- created here; DevDesk only reads the user's OpenCode database later.
INSERT INTO agent_providers
    (id, provider_key, display_name, adapter_key, created_at, updated_at)
VALUES
    ('opencode', 'opencode', 'OpenCode', 'opencode', 0, 0);

INSERT INTO sources
    (id, source_type, provider_key, display_name, enabled, health, config_json,
     refresh_ttl_ms, created_at, updated_at)
VALUES
    ('agent_opencode', 'AGENT', 'opencode', 'OpenCode', 1, 'UNKNOWN', '{}', 300000, 0, 0);

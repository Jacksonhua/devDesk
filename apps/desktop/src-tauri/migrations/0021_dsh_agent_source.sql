-- 0021 — fourth verified Agent Provider: DeepSeek Harness (DSH) desktop 0.3.0-rc.4.
-- Registration is static; runtime health, enabled and sync history stay on its
-- single Source row (`agent_dsh`). No DSH files or tables are modified or
-- created here; DevDesk only reads the user's session metadata later.
INSERT INTO agent_providers
    (id, provider_key, display_name, adapter_key, created_at, updated_at)
VALUES
    ('dsh', 'dsh', 'DeepSeek Harness', 'dsh', 0, 0);

INSERT INTO sources
    (id, source_type, provider_key, display_name, enabled, health, config_json,
     refresh_ttl_ms, created_at, updated_at)
VALUES
    ('agent_dsh', 'AGENT', 'dsh', 'DeepSeek Harness', 1, 'UNKNOWN', '{}', 300000, 0, 0);

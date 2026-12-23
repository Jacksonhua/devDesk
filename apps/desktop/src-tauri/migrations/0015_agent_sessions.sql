-- 0017 — first verified Agent source. Provider registration is static metadata;
-- runtime enabled/health/sync/freshness stay in the provider's single Source row.
CREATE TABLE agent_providers (
    id TEXT PRIMARY KEY NOT NULL,
    provider_key TEXT NOT NULL UNIQUE CHECK (length(trim(provider_key)) > 0),
    display_name TEXT NOT NULL CHECK (length(trim(display_name)) > 0),
    adapter_key TEXT NOT NULL CHECK (length(trim(adapter_key)) > 0),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

INSERT INTO agent_providers
    (id, provider_key, display_name, adapter_key, created_at, updated_at)
VALUES
    ('codex', 'codex', 'Codex', 'codex', 0, 0);

CREATE TABLE agent_sessions (
    id TEXT PRIMARY KEY NOT NULL,
    provider_id TEXT NOT NULL REFERENCES agent_providers(id) ON DELETE RESTRICT,
    external_session_id TEXT NOT NULL CHECK (length(trim(external_session_id)) > 0),
    project_id TEXT REFERENCES projects(id) ON DELETE RESTRICT,
    title TEXT,
    working_directory TEXT,
    source_reference TEXT,
    status TEXT NOT NULL DEFAULT 'UNKNOWN'
        CHECK (status IN ('ACTIVE', 'COMPLETED', 'FAILED', 'UNKNOWN')),
    started_at INTEGER,
    ended_at INTEGER,
    last_activity_at INTEGER,
    collected_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (provider_id, external_session_id)
);

CREATE INDEX idx_agent_sessions_provider_time
    ON agent_sessions(provider_id, started_at DESC, id);
CREATE INDEX idx_agent_sessions_project
    ON agent_sessions(project_id) WHERE project_id IS NOT NULL;

-- The Codex desktop application and CLI are one read-only collector identity.
-- User-controlled enabled, health, sync history and freshness all live here.
INSERT INTO sources
    (id, source_type, provider_key, display_name, enabled, health, config_json,
     refresh_ttl_ms, created_at, updated_at)
SELECT
    'agent_codex', 'AGENT', 'codex', 'Codex', 1, 'UNKNOWN', '{}', 300000, 0, 0
WHERE NOT EXISTS (SELECT 1 FROM sources WHERE provider_key = 'codex');

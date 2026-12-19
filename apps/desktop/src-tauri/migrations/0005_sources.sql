-- 0011 — unique Source runtime state, sync history and per-run coverage.
--
-- An identity is (source_type, provider_key): provider_key is NULL for singleton
-- sources (Project Scanner, Git, GitHub) and set for each Agent provider. The
-- unique expression index is the final guard that each independent collector
-- identity owns exactly one Source row.
--
-- Health and enabled are deliberately separate columns. Health only permits the
-- six documented values; disabled is configuration, never a health value.
CREATE TABLE sources (
    id TEXT PRIMARY KEY NOT NULL,
    source_type TEXT NOT NULL
        CHECK (source_type IN ('PROJECT_SCANNER', 'GIT', 'AGENT', 'GITHUB')),
    provider_key TEXT,
    display_name TEXT NOT NULL CHECK (length(trim(display_name)) > 0),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    health TEXT NOT NULL DEFAULT 'UNKNOWN'
        CHECK (health IN ('AVAILABLE', 'UNAVAILABLE', 'PERMISSION_DENIED', 'UNSUPPORTED', 'ERROR', 'UNKNOWN')),
    health_reason_code TEXT,
    health_reason_message TEXT,
    health_checked_at INTEGER,
    -- Non-secret, source-specific configuration only. Credentials never belong here.
    config_json TEXT NOT NULL DEFAULT '{}',
    -- Internal fixed freshness threshold. It is not a polling interval or an SLA.
    refresh_ttl_ms INTEGER NOT NULL CHECK (refresh_ttl_ms > 0),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    CHECK (source_type <> 'AGENT' OR (provider_key IS NOT NULL AND length(trim(provider_key)) > 0)),
    CHECK (source_type = 'AGENT' OR provider_key IS NULL)
);

CREATE UNIQUE INDEX idx_sources_identity
    ON sources(source_type, COALESCE(provider_key, ''));
CREATE UNIQUE INDEX idx_sources_provider_key
    ON sources(provider_key) WHERE provider_key IS NOT NULL;

CREATE TABLE source_sync_records (
    id TEXT PRIMARY KEY NOT NULL,
    source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE RESTRICT,
    started_at INTEGER NOT NULL,
    finished_at INTEGER NOT NULL,
    result TEXT NOT NULL
        CHECK (result IN ('SUCCEEDED', 'PARTIAL', 'FAILED', 'CANCELLED')),
    error_code TEXT,
    error_message TEXT,
    CHECK (finished_at >= started_at)
);

CREATE INDEX idx_source_sync_records_time
    ON source_sync_records(source_id, started_at DESC, id);

-- A coverage row is the truth for one sync run and one scope. Only a refreshed
-- scope has confirmed_at; failed/unattempted scopes carry a reason and never
-- overwrite their previous successful confirmation (which remains in older rows).
CREATE TABLE source_sync_coverage (
    id TEXT PRIMARY KEY NOT NULL,
    sync_id TEXT NOT NULL REFERENCES source_sync_records(id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (position >= 0),
    scope_key TEXT NOT NULL,
    scope_label TEXT NOT NULL,
    refreshed INTEGER NOT NULL CHECK (refreshed IN (0, 1)),
    confirmed_at INTEGER,
    reason_code TEXT,
    reason_message TEXT,
    CHECK (
        (refreshed = 1 AND confirmed_at IS NOT NULL)
        OR (refreshed = 0 AND confirmed_at IS NULL)
    ),
    UNIQUE (sync_id, scope_key)
);

CREATE INDEX idx_source_sync_coverage_confirmation
    ON source_sync_coverage(scope_key, confirmed_at DESC);

-- The two collection identities of the first vertical slice. Agent providers
-- and GitHub are added later by their own slices, not by duplicating this state.
INSERT INTO sources
    (id, source_type, provider_key, display_name, enabled, health, config_json,
     refresh_ttl_ms, created_at, updated_at)
VALUES
    ('project_scanner', 'PROJECT_SCANNER', NULL, 'Project Scanner', 1, 'UNKNOWN', '{}', 900000, 0, 0),
    ('git', 'GIT', NULL, 'Git', 1, 'UNKNOWN', '{}', 300000, 0, 0);

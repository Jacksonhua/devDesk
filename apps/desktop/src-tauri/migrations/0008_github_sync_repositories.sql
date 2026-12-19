-- 0025 — explicitly selected GitHub repositories are the only sync targets.
--
-- Rows are created only by an explicit user add action after validating the
-- repository against the current App installation's accessible repositories.
-- Removal is a soft state (removed_at) so history owned by later slices stays
-- resolvable; selecting the same external repository_id again revives this row.
CREATE TABLE github_sync_repositories (
    repository_id TEXT PRIMARY KEY NOT NULL,
    installation_id TEXT NOT NULL,
    owner_login TEXT NOT NULL,
    name TEXT NOT NULL,
    full_name TEXT NOT NULL,
    html_url TEXT NOT NULL,
    private INTEGER NOT NULL CHECK (private IN (0, 1)),
    selected_at INTEGER NOT NULL,
    removed_at INTEGER,
    updated_at INTEGER NOT NULL
);

CREATE INDEX idx_github_sync_repositories_active
    ON github_sync_repositories(full_name) WHERE removed_at IS NULL;

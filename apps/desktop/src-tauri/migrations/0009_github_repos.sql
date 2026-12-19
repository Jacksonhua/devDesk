-- 0026 — read-only GitHub repository snapshots keyed by GitHub's numeric repo id.
--
-- `repository_id` is the decimal TEXT form of the external GitHub Repository
-- ID, never `full_name` or a URL. Renames and transfers update the display
-- identity on this same row. `etag` holds the conditional-request validator for
-- the last successful fetch; `last_synced_at` advances only on a 200 snapshot,
-- while `last_confirmed_at` advances on both 200 and 304 confirmations.
CREATE TABLE github_repos (
    repository_id TEXT PRIMARY KEY NOT NULL,
    installation_id TEXT NOT NULL,
    owner_login TEXT NOT NULL,
    name TEXT NOT NULL,
    full_name TEXT NOT NULL,
    html_url TEXT NOT NULL,
    description TEXT,
    private INTEGER NOT NULL CHECK (private IN (0, 1)),
    fork INTEGER NOT NULL CHECK (fork IN (0, 1)),
    archived INTEGER NOT NULL CHECK (archived IN (0, 1)),
    visibility TEXT NOT NULL,
    default_branch TEXT,
    source_created_at INTEGER,
    source_updated_at INTEGER,
    source_pushed_at INTEGER,
    etag TEXT,
    first_seen_at INTEGER NOT NULL,
    last_synced_at INTEGER NOT NULL,
    last_confirmed_at INTEGER NOT NULL
);

CREATE INDEX idx_github_repos_full_name ON github_repos(lower(full_name));

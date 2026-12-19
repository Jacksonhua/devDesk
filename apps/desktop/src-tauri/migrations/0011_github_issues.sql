-- 0029 — read-only GitHub Issue snapshots and per-page conditional cursors.
--
-- Issues live in their own table, separate from Pull Requests. GitHub's
-- `GET /repos/{owner}/{name}/issues` list endpoint also returns Pull Requests;
-- items carrying a non-null `pull_request` field are filtered out by the Issue
-- API client and never enter this table (`github_pull_requests` stays owned by
-- 0028 and is never written here). An Issue's stable identity is the pair
-- `(repository_id, issue_id)` where `issue_id` is the decimal TEXT form of
-- GitHub's external numeric Issue id. `number` is only unique inside one
-- repository, so the same number in two repositories is two rows.
--
-- `last_confirmed_sync_id` is the id of the most recent Issue-sync Source
-- SyncRecord that covered or confirmed the row; the list view compares it with
-- the latest Issue-scope SyncRecord to compute `refreshedInLatest`. `missing_at`
-- is set only after a completely successful enumeration of a repository no
-- longer returns the Issue; the historical row is kept (never deleted) and the
-- timestamp is cleared if the Issue reappears in a later 200 snapshot.
CREATE TABLE github_issues (
    repository_id TEXT NOT NULL REFERENCES github_repos(repository_id) ON DELETE RESTRICT,
    issue_id TEXT NOT NULL,
    number INTEGER NOT NULL CHECK (number > 0),
    title TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('OPEN','CLOSED')),
    html_url TEXT NOT NULL,
    author_login TEXT,
    source_created_at INTEGER,
    source_updated_at INTEGER,
    closed_at INTEGER,
    first_seen_at INTEGER NOT NULL,
    last_synced_at INTEGER NOT NULL,
    last_confirmed_at INTEGER NOT NULL,
    last_confirmed_sync_id TEXT,
    missing_at INTEGER,
    PRIMARY KEY (repository_id, issue_id),
    UNIQUE (repository_id, number)
);
CREATE INDEX idx_github_issues_order ON github_issues(repository_id, number);
CREATE INDEX idx_github_issues_updated ON github_issues(repository_id, source_updated_at DESC, number DESC);

-- Per-page conditional-request cursor. `etag` is the validator of the last
-- successful 200 page fetch (a 304 may refresh it). `issue_ids` is the JSON
-- array of the Issue ids last returned by a 200 for this page after filtering
-- out Pull Requests; a 304 confirms exactly those members without touching
-- snapshot content or `last_synced_at`. `has_next` mirrors the last 200 page's
-- pagination state so a 304 can keep walking the stored page chain without a
-- body.
CREATE TABLE github_issue_pages (
    repository_id TEXT NOT NULL REFERENCES github_repos(repository_id) ON DELETE RESTRICT,
    page INTEGER NOT NULL CHECK (page >= 1),
    etag TEXT,
    issue_ids TEXT NOT NULL,
    has_next INTEGER NOT NULL CHECK (has_next IN (0,1)),
    last_confirmed_at INTEGER NOT NULL,
    PRIMARY KEY (repository_id, page)
);

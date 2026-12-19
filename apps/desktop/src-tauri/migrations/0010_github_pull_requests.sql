-- 0028 — read-only GitHub Pull Request snapshots and per-page conditional cursors.
--
-- Pull Requests live in their own table (never in an Issue table): the pulls
-- endpoint is the only source, and Issues (0029) are a separate entity. A PR's
-- stable identity is the pair `(repository_id, pull_request_id)` where both are
-- decimal TEXT forms of GitHub's external numeric ids. `number` is only unique
-- inside one repository, so the same number in two repositories is two rows.
--
-- `last_confirmed_sync_id` is the id of the most recent PR-sync Source
-- SyncRecord that covered or confirmed the row; the list view compares it with
-- the latest PR-scope SyncRecord to compute `refreshedInLatest`. `missing_at`
-- is set only after a completely successful enumeration of a repository no
-- longer returns the PR; the historical row is kept (never deleted) and the
-- timestamp is cleared if the PR reappears in a later 200 snapshot.
CREATE TABLE github_pull_requests (
    repository_id TEXT NOT NULL REFERENCES github_repos(repository_id) ON DELETE RESTRICT,
    pull_request_id TEXT NOT NULL,
    number INTEGER NOT NULL CHECK (number > 0),
    title TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('OPEN','CLOSED','MERGED')),
    html_url TEXT NOT NULL,
    author_login TEXT,
    draft INTEGER CHECK (draft IN (0,1)),
    source_created_at INTEGER,
    source_updated_at INTEGER,
    merged_at INTEGER,
    closed_at INTEGER,
    first_seen_at INTEGER NOT NULL,
    last_synced_at INTEGER NOT NULL,
    last_confirmed_at INTEGER NOT NULL,
    last_confirmed_sync_id TEXT,
    missing_at INTEGER,
    PRIMARY KEY (repository_id, pull_request_id),
    UNIQUE (repository_id, number)
);
CREATE INDEX idx_github_pull_requests_order ON github_pull_requests(repository_id, number);
CREATE INDEX idx_github_pull_requests_updated ON github_pull_requests(repository_id, source_updated_at DESC, number DESC);

-- Per-page conditional-request cursor. `etag` is the validator of the last
-- successful 200 page fetch (a 304 may refresh it). `pull_request_ids` is the
-- JSON array of the PR ids last returned by a 200 for this page; a 304 confirms
-- exactly those members without touching snapshot content or `last_synced_at`.
-- `has_next` mirrors the last 200 page's pagination state so a 304 can keep
-- walking the stored page chain without a body.
CREATE TABLE github_pull_request_pages (
    repository_id TEXT NOT NULL REFERENCES github_repos(repository_id) ON DELETE RESTRICT,
    page INTEGER NOT NULL CHECK (page >= 1),
    etag TEXT,
    pull_request_ids TEXT NOT NULL,
    has_next INTEGER NOT NULL CHECK (has_next IN (0,1)),
    last_confirmed_at INTEGER NOT NULL,
    PRIMARY KEY (repository_id, page)
);

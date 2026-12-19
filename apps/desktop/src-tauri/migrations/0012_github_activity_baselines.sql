-- 0030: last completely successful PR enumeration per repository. Used only to prove
-- that a previously absent PR (created_at > baseline) is newly opened after a known
-- baseline. Never advanced by partial/failed/401 syncs. Issues need no baseline: their
-- events come only from transitions of already-known snapshot rows.
CREATE TABLE github_pull_request_baselines (
    repository_id TEXT PRIMARY KEY NOT NULL REFERENCES github_repos(repository_id) ON DELETE RESTRICT,
    completed_at INTEGER NOT NULL
);

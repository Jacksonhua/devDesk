-- 0005 — User-confirmed ProjectRepo associations backed by local Git remote evidence.
--
-- Additive only: no existing table, column or row is modified, and remote evidence that
-- already exists in Git snapshots never becomes an association by itself.
--
-- * A ProjectRepo row has its own UUID identity. `repo_url` is the user-confirmed current
--   locator / display metadata; `normalized_repo_url` is the normalization used only to
--   propose candidates and to dedupe repeated confirmation within one Project. Together
--   with `locator_kind` (which candidate family the user picked: NETWORK/LOCAL/GENERIC)
--   they identify the confirmed candidate; neither is a stable external-repository
--   identity (ADR-0015): URL changes are metadata edits, the same locator may be
--   confirmed independently by several Projects, and a URL never merges Projects.
-- * `provider` is the confirmation source. In this slice it is always 'local' (a locator
--   confirmed from local evidence with no verified external-provider identity yet).
--   `external_repo_id` is reserved for a later explicit GitHubRepo link (0026/0027) and
--   stays NULL here. No GitHubRepo table or remote sync is introduced.
-- * `removed_at` makes unlinking a non-destructive soft state, mirroring ProjectPath:
--   the row (and any future reference to its UUID) stays resolvable, other data is never
--   deleted, and confirming the same locator again revives the row instead of duplicating.
CREATE TABLE project_repos (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
    provider TEXT NOT NULL DEFAULT 'local',
    external_repo_id TEXT,
    locator_kind TEXT NOT NULL CHECK (locator_kind IN ('NETWORK', 'LOCAL', 'GENERIC')),
    repo_url TEXT NOT NULL CHECK (length(trim(repo_url)) > 0),
    normalized_repo_url TEXT NOT NULL CHECK (length(trim(normalized_repo_url)) > 0),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    removed_at INTEGER
);

CREATE INDEX idx_project_repos_active_by_project
    ON project_repos(project_id) WHERE removed_at IS NULL;

-- Dedupe repeated user confirmation of the same candidate identity inside ONE Project
-- only. `locator_kind` is part of the key because the same normalized locator string can
-- legitimately belong to two different candidate families (e.g. a network host literally
-- named "local" and a relative local path). This is not a global repository identity:
-- another Project gets its own row, and soft-removed rows are history that no longer
-- occupy the key.
CREATE UNIQUE INDEX idx_project_repos_active_locator
    ON project_repos(project_id, locator_kind, normalized_repo_url) WHERE removed_at IS NULL;

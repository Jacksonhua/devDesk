-- 0004 — ProjectPath lifecycle metadata. Additive only: every 0002 row becomes a Git
-- association with no removal timestamp, keeping projects, paths and snapshots intact.
--
-- * path_kind records how the root was confirmed: GIT means "Git worktree top-level",
--   NON_GIT means "the explicitly user-confirmed directory itself". A NON_GIT path never
--   carries a Git snapshot in the read model.
-- * removed_at makes association removal a soft state: the (project_id, canonical_path_hash)
--   row, its snapshot and its primary role history remain resolvable for future references
--   and are revived instead of duplicated when the same root is added again.
-- * Archive intent remains on projects.status and availability remains on
--   project_paths.availability_state; neither is derived from the other.
ALTER TABLE project_paths ADD COLUMN path_kind TEXT NOT NULL DEFAULT 'GIT'
    CHECK (path_kind IN ('GIT', 'NON_GIT'));
ALTER TABLE project_paths ADD COLUMN removed_at INTEGER;

CREATE INDEX idx_project_paths_active_by_project
    ON project_paths(project_id) WHERE removed_at IS NULL;

-- At most one primary active association per Project. Historical (removed) rows never
-- hold the primary flag. The service promotes the earliest remaining active path inside
-- the same transaction when the primary association is removed.
CREATE UNIQUE INDEX idx_project_paths_one_primary
    ON project_paths(project_id) WHERE is_primary = 1 AND removed_at IS NULL;

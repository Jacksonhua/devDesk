-- 0010 — durable per-ProjectPath Git commit observation state.
--
-- Additive only: existing ProjectPath, Source and ActivityEvent rows are untouched.
-- Historical Backfill remains bounded by the collector/service constants; these tables only
-- remember what was actually observed so later scans can use reachability instead of a
-- wall-clock --since window to find new commits.
--
-- A cursor exists only after a successful history observation for this ProjectPath. A NULL
-- last_observed_head_oid represents a successfully observed unborn HEAD. generation makes
-- the read-only collection phase an optimistic-concurrency unit against concurrent refreshes.
CREATE TABLE project_path_git_commit_cursors (
    project_path_id TEXT PRIMARY KEY NOT NULL
        REFERENCES project_paths(id) ON DELETE RESTRICT,
    last_observed_head_oid TEXT,
    backfill_completed_at INTEGER NOT NULL,
    last_success_at INTEGER NOT NULL,
    generation INTEGER NOT NULL DEFAULT 1 CHECK (generation >= 1),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    CHECK (
        backfill_completed_at >= 0
        AND last_success_at >= 0
        AND created_at >= 0
        AND updated_at >= 0
    ),
    CHECK (
        last_observed_head_oid IS NULL
        OR (
            length(last_observed_head_oid) IN (40, 64)
            AND last_observed_head_oid NOT GLOB '*[^0-9a-f]*'
        )
    )
);

-- Fixed baseline tips captured by the first successful history observation. They are used
-- only as Git revision exclusions (never imported or walked into events): histories already
-- reachable from local branches at baseline are not later mistaken for newly observed commits.
CREATE TABLE project_path_git_commit_baseline_anchors (
    project_path_id TEXT NOT NULL
        REFERENCES project_paths(id) ON DELETE RESTRICT,
    anchor_oid TEXT NOT NULL CHECK (
        length(anchor_oid) IN (40, 64)
        AND anchor_oid NOT GLOB '*[^0-9a-f]*'
    ),
    PRIMARY KEY (project_path_id, anchor_oid)
);

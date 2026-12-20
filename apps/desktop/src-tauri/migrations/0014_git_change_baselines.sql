-- 0016 — durable per-ProjectPath baseline for observed Git checkout/worktree net changes.
--
-- Additive only. A row is created by the first complete observation of a Git ProjectPath
-- and scoped by (project_id, project_path_id): a ProjectPath row can be moved between
-- Projects by merge/split, so attribution is part of the key. Sequence is monotonic for the
-- lifetime of the row, including across invalidations; event dedupe keys use this sequence,
-- never a permanent (from,to) state pair.
-- baseline_valid = 0 keeps the sequence but marks the comparable state unusable after a
-- chain break; the first later complete observation only re-establishes the state.
CREATE TABLE project_path_git_change_baselines (
    project_id TEXT NOT NULL
        REFERENCES projects(id) ON DELETE RESTRICT,
    project_path_id TEXT NOT NULL
        REFERENCES project_paths(id) ON DELETE RESTRICT,
    baseline_valid INTEGER NOT NULL CHECK (baseline_valid IN (0, 1)),
    checkout_kind TEXT CHECK (checkout_kind IN ('BRANCH', 'DETACHED')),
    checkout_name TEXT,
    worktree_class TEXT CHECK (worktree_class IN ('CLEAN', 'CHANGES', 'CONFLICTED')),
    transition_sequence INTEGER NOT NULL DEFAULT 0 CHECK (transition_sequence >= 0),
    generation INTEGER NOT NULL DEFAULT 1 CHECK (generation >= 1),
    last_success_at INTEGER NOT NULL CHECK (last_success_at >= 0),
    created_at INTEGER NOT NULL CHECK (created_at >= 0),
    updated_at INTEGER NOT NULL CHECK (updated_at >= 0),
    PRIMARY KEY (project_id, project_path_id),
    CHECK (
        (
            baseline_valid = 0
            AND checkout_kind IS NULL
            AND checkout_name IS NULL
            AND worktree_class IS NULL
        )
        OR (
            baseline_valid = 1
            AND worktree_class IS NOT NULL
            AND (
                (checkout_kind = 'BRANCH' AND checkout_name IS NOT NULL
                    AND length(checkout_name) > 0)
                OR (checkout_kind = 'DETACHED' AND checkout_name IS NULL)
            )
        )
    )
);

CREATE INDEX idx_project_path_git_change_baselines_path
    ON project_path_git_change_baselines(project_path_id);

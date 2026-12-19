-- Confirmed Projects, their canonical working copy roots and the minimum Git snapshot
-- needed by the Projects slice. Candidate Projects are never persisted by a scan.
CREATE TABLE projects (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL CHECK (length(trim(name)) > 0),
    description TEXT,
    status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ARCHIVED')),
    merged_into_project_id TEXT REFERENCES projects(id) ON DELETE RESTRICT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE INDEX idx_projects_merged_into ON projects(merged_into_project_id);

CREATE TABLE project_paths (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
    root_path TEXT NOT NULL,
    canonical_path_hash TEXT NOT NULL,
    is_primary INTEGER NOT NULL DEFAULT 1 CHECK (is_primary IN (0, 1)),
    last_scanned_at INTEGER,
    last_verified_at INTEGER,
    availability_state TEXT NOT NULL DEFAULT 'AVAILABLE'
        CHECK (availability_state IN ('AVAILABLE', 'UNAVAILABLE')),
    availability_reason_code TEXT,
    availability_reason_message TEXT,
    created_at INTEGER NOT NULL,
    UNIQUE (project_id, canonical_path_hash)
);

CREATE INDEX idx_project_paths_hash ON project_paths(canonical_path_hash);

-- Snapshot state is deliberately minimal and separate from path identity/availability.
-- A failed read updates availability but never touches this last successful snapshot.
CREATE TABLE project_path_git_snapshots (
    project_path_id TEXT PRIMARY KEY NOT NULL
        REFERENCES project_paths(id) ON DELETE CASCADE,
    observed_at INTEGER NOT NULL,
    head_json TEXT NOT NULL,
    status_json TEXT NOT NULL,
    recent_commit_json TEXT,
    remotes_json TEXT NOT NULL
);

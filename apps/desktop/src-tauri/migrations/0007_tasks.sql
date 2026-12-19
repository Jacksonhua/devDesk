-- 0006 — Personal Task kanban and the internal ActivityEvent log for TASK_* operations.
-- This migration is version 7: version 6 is 0024's 0006_github_auth.sql, merged on main
-- while this task branch was in review; both additive migrations coexist.
--
-- Additive only: no existing table, column or row is modified. The Task row is the source
-- of truth for the current status; the matching TASK_* ActivityEvent is written by the Task
-- service in the same SQLite transaction (ADR-0017). Nothing derives events by scanning the
-- tasks table, and no TaskLink / notification / AgentSession / GitHub tables are created.
CREATE TABLE tasks (
    id TEXT PRIMARY KEY NOT NULL,
    title TEXT NOT NULL CHECK (length(trim(title)) > 0 AND length(trim(title)) <= 200),
    description TEXT CHECK (description IS NULL OR length(description) <= 10000),
    status TEXT NOT NULL DEFAULT 'BACKLOG'
        CHECK (status IN ('BACKLOG', 'TODO', 'IN_PROGRESS', 'REVIEW', 'DONE', 'CANCELLED')),
    -- NULL means "unset" (not LOW). Editing/sorting by priority is out of scope for 0006.
    priority TEXT CHECK (priority IS NULL OR priority IN ('LOW', 'MEDIUM', 'HIGH', 'URGENT')),
    -- Local calendar date TEXT (not a UTC instant); NULL means unset. 0006 never writes it.
    due_date TEXT,
    -- At most one direct Project. Projects are soft-archived and never hard-deleted by the
    -- application, so RESTRICT is only a final integrity guard.
    project_id TEXT REFERENCES projects(id) ON DELETE RESTRICT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    -- DONE writes completed_at; leaving DONE clears it; CANCELLED never carries one.
    completed_at INTEGER,
    -- Reserved for the 0008 soft-delete slice. 0006 never writes it and no endpoint exposes it;
    -- all 0006 reads exclude logically deleted rows defensively.
    deleted_at INTEGER,
    CHECK ((status = 'DONE') = (completed_at IS NOT NULL)),
    CHECK (deleted_at IS NULL OR deleted_at >= 0)
);

CREATE INDEX idx_tasks_status
    ON tasks(status) WHERE deleted_at IS NULL;

CREATE INDEX idx_tasks_project
    ON tasks(project_id) WHERE deleted_at IS NULL;

-- Minimal generic ActivityEvent storage per DATA_MODEL §2.9. 0006 only writes TASK_* events;
-- there is no periodic scan, no Task-derived backfill and no fabricated history.
CREATE TABLE activity_events (
    id TEXT PRIMARY KEY NOT NULL,
    -- Task's Project association at operation time (historical attribution). A later Task
    -- edit never rewrites existing rows. NULL is valid for unassociated Tasks and other sources.
    project_id TEXT REFERENCES projects(id) ON DELETE RESTRICT,
    source_type TEXT NOT NULL
        CHECK (source_type IN ('AGENT', 'GIT', 'GITHUB', 'TASK', 'SYSTEM')),
    source_id TEXT NOT NULL CHECK (length(trim(source_id)) > 0),
    event_type TEXT NOT NULL CHECK (length(trim(event_type)) > 0),
    title TEXT NOT NULL CHECK (length(trim(title)) > 0),
    description TEXT,
    payload_json TEXT,
    -- For DevDesk-confirmed user operations this is the operation time; NULL remains valid
    -- for other sources whose actual occurrence time is unknown.
    occurred_at INTEGER,
    collected_at INTEGER NOT NULL,
    time_source TEXT,
    is_backfilled INTEGER NOT NULL DEFAULT 0 CHECK (is_backfilled IN (0, 1)),
    dedupe_key TEXT
);

-- SQLite unique indexes allow several NULL dedupe keys, matching DATA_MODEL §2.9.
CREATE UNIQUE INDEX idx_activity_events_dedupe_key
    ON activity_events(dedupe_key);

CREATE INDEX idx_activity_events_project_occurred
    ON activity_events(project_id, occurred_at);

CREATE INDEX idx_activity_events_source_occurred
    ON activity_events(source_type, occurred_at);

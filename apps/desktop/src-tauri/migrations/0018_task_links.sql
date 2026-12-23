-- 0020 — Shared TaskLink table. The generic target type is fixed enough for the
-- later GitHub targets, but this slice only creates AgentSession links.
-- tasks are logically deleted, so the FK is a final integrity guard only.
CREATE TABLE task_links (
    id TEXT PRIMARY KEY NOT NULL,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
    target_type TEXT NOT NULL CHECK (target_type IN (
        'AGENT_SESSION', 'GITHUB_PULL_REQUEST', 'GITHUB_ISSUE'
    )),
    target_id TEXT NOT NULL CHECK (length(trim(target_id)) > 0 AND length(target_id) <= 128),
    created_at INTEGER NOT NULL,
    UNIQUE (task_id, target_type, target_id)
);

CREATE INDEX idx_task_links_task ON task_links(task_id);
CREATE INDEX idx_task_links_target ON task_links(target_type, target_id);

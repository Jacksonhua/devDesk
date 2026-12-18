CREATE TABLE persistence_checks (
    id TEXT PRIMARY KEY NOT NULL,
    note TEXT NOT NULL CHECK (length(trim(note)) > 0),
    created_at INTEGER NOT NULL
);

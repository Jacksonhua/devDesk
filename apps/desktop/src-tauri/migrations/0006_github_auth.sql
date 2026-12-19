-- 0024 — single-account GitHub App authorization metadata.
--
-- This table never stores a token. Tokens live only in the operating-system
-- credential store; credential_ref names that single entry. Expiry times are
-- non-secret metadata copied from the OAuth response and used with an injected
-- clock. Only one account (id = 'primary', provider = github.com) is representable.
CREATE TABLE github_connection (
    id TEXT PRIMARY KEY NOT NULL CHECK (id = 'primary'),
    provider TEXT NOT NULL DEFAULT 'github.com' CHECK (provider = 'github.com'),
    credential_ref TEXT NOT NULL CHECK (length(trim(credential_ref)) > 0),
    status TEXT NOT NULL CHECK (status IN ('CONNECTED', 'REAUTH_REQUIRED')),
    connected_at INTEGER NOT NULL,
    access_expires_at INTEGER NOT NULL,
    refresh_expires_at INTEGER NOT NULL,
    last_refreshed_at INTEGER,
    last_error_code TEXT,
    last_error_message TEXT,
    updated_at INTEGER NOT NULL
);

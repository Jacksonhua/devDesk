-- 0063 — optional detail fields from the existing read-only GitHub list responses.
--
-- Issues and Pull Requests were originally synchronized as minimal snapshots.
-- The list endpoints already return labels/assignees/milestone/comments/body
-- for Issues and body/head/base/mergeable/comments for Pull Requests, so these
-- nullable columns can be filled on the next 200 page without changing any
-- permission, endpoint, endpoint scope or sync policy.
--
-- Existing rows keep NULL: unknown is never rewritten as an empty label set,
-- a real zero, a fake mergeable=false or an empty body. `details_synced_at`
-- records the first time the richer fields were actually persisted for a row;
-- the UI uses it to distinguish "not fetched yet" from "GitHub says none".
--
-- Clearing page ETags once forces the next sync to fetch a 200 body instead of
-- confirming a 304 that would never fill these new columns. ETags are a cache
-- validator, not a sync cursor: sync history, confirmations, coverage and the
-- existing schedule/TTL semantics are untouched.

ALTER TABLE github_issues ADD COLUMN body TEXT;
ALTER TABLE github_issues ADD COLUMN labels_json TEXT;
ALTER TABLE github_issues ADD COLUMN assignees_json TEXT;
ALTER TABLE github_issues ADD COLUMN milestone_title TEXT;
ALTER TABLE github_issues ADD COLUMN comments_count INTEGER
    CHECK (comments_count IS NULL OR comments_count >= 0);
ALTER TABLE github_issues ADD COLUMN details_synced_at INTEGER;

ALTER TABLE github_pull_requests ADD COLUMN body TEXT;
ALTER TABLE github_pull_requests ADD COLUMN source_branch TEXT;
ALTER TABLE github_pull_requests ADD COLUMN target_branch TEXT;
ALTER TABLE github_pull_requests ADD COLUMN mergeable INTEGER
    CHECK (mergeable IS NULL OR mergeable IN (0, 1));
ALTER TABLE github_pull_requests ADD COLUMN comments_count INTEGER
    CHECK (comments_count IS NULL OR comments_count >= 0);
ALTER TABLE github_pull_requests ADD COLUMN details_synced_at INTEGER;

UPDATE github_issue_pages SET etag = NULL;
UPDATE github_pull_request_pages SET etag = NULL;

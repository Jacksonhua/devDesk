-- 0064 — per-object GitHub detail cache for Issue comments and Pull Request
-- reviews, discussion, commits, files and CI checks/statuses.
--
-- Detail data is deliberately kept out of the page-sync write path: the base
-- Issue / PR list transaction stays exactly as before, and each detail area
-- records its own result and last error. A failed or permission-denied area
-- keeps its previous `data_json` untouched; the UI shows the old snapshot with
-- the real failure reason instead of deleting history or pretending data is 0.
--
-- `area` is fixed per subject type:
--   ISSUE: COMMENTS
--   PR:    COMMENTS, REVIEWS, REVIEW_COMMENTS, COMMITS, FILES, CHECKS, MERGEABLE
-- `data_json` is a validated normalized JSON document (arrays for list areas);
-- MERGEABLE has no payload here because it updates github_pull_requests.mergeable.
CREATE TABLE github_detail_cache (
    subject_type TEXT NOT NULL CHECK (subject_type IN ('ISSUE', 'PR')),
    repository_id TEXT NOT NULL REFERENCES github_repos(repository_id) ON DELETE RESTRICT,
    subject_id TEXT NOT NULL,
    area TEXT NOT NULL CHECK (area IN (
        'COMMENTS', 'REVIEWS', 'REVIEW_COMMENTS', 'COMMITS', 'FILES', 'CHECKS', 'MERGEABLE'
    )),
    data_json TEXT,
    synced_at INTEGER NOT NULL,
    result TEXT NOT NULL CHECK (result IN ('SUCCEEDED', 'PARTIAL', 'FAILED')),
    error_code TEXT,
    error_message TEXT,
    PRIMARY KEY (subject_type, repository_id, subject_id, area),
    CHECK (
        (subject_type = 'ISSUE' AND area = 'COMMENTS')
        OR (subject_type = 'PR' AND area IN (
            'COMMENTS', 'REVIEWS', 'REVIEW_COMMENTS', 'COMMITS', 'FILES', 'CHECKS', 'MERGEABLE'
        ))
    )
);

CREATE INDEX idx_github_detail_cache_subject
    ON github_detail_cache(subject_type, repository_id, subject_id);

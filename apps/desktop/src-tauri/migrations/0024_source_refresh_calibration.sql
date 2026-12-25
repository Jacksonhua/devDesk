-- 0034: calibrate internal refresh cadence and freshness TTL separately.
--
-- Existing installs already have the provisional TTL in sources.refresh_ttl_ms.
-- This migration adds the previously implicit frontend cadence as a per-Source
-- persisted internal default and applies the measured values. It changes no user
-- content, history, enabled flag, health or confirmation timestamp. Settings
-- never accepts these values from the client.
ALTER TABLE sources
    ADD COLUMN refresh_interval_ms INTEGER NOT NULL DEFAULT 900000
        CHECK (refresh_interval_ms > 0);

-- Scanner and GitHub: directory/API scans can dominate a cycle; 15 minute cadence
-- with a separately chosen 30 minute freshness threshold.
UPDATE sources
SET refresh_ttl_ms = 1800000, refresh_interval_ms = 900000
WHERE id IN ('project_scanner', 'github');

-- Git and Agent metadata reads stay local and cheap; 5 minute cadence with a
-- separately chosen 15 minute freshness threshold. The predicate also covers a
-- future statically registered Agent Source row.
UPDATE sources
SET refresh_ttl_ms = 900000, refresh_interval_ms = 300000
WHERE id = 'git' OR source_type = 'AGENT';

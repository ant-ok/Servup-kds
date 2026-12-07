-- The register says when it showed "Table N ready" to the waiter: support can tell
-- a notice that never reached the register from one nobody looked at.
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS notified_at timestamptz;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS notified_device integer REFERENCES devices ON DELETE SET NULL;

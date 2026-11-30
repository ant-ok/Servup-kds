-- What went wrong, per venue: Poster errors, failed checks, webhook problems.
-- The platform page reads it; rows older than 14 days are cleaned by housekeeping.
CREATE TABLE IF NOT EXISTS sync_log (
  id         bigserial PRIMARY KEY,
  account_id integer REFERENCES accounts ON DELETE CASCADE,
  at         timestamptz NOT NULL DEFAULT now(),
  level      text NOT NULL DEFAULT 'error',   -- error | warn | info
  source     text NOT NULL,                   -- open | full | catalog | transaction 123 | webhook | start
  message    text NOT NULL
);
CREATE INDEX IF NOT EXISTS sync_log_account_at ON sync_log (account_id, at DESC);

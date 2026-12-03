-- One place for every error: the server's own, the sync with Poster, and what the
-- screens, the admin panel, the platform and the register app report from the
-- browser. The same error is one row with a counter; a resolved one reopens when
-- it comes back.
CREATE TABLE IF NOT EXISTS error_log (
  id           bigserial PRIMARY KEY,
  fingerprint  text NOT NULL UNIQUE,
  source       text NOT NULL,              -- server / sync / screen / admin / platform / partner / pickup / pos / site
  account_id   integer REFERENCES accounts ON DELETE CASCADE,
  message      text NOT NULL,
  stack        text,
  context      jsonb,                      -- the last occurrence: page, device, agent, version, request
  count        integer NOT NULL DEFAULT 1,
  first_at     timestamptz NOT NULL DEFAULT now(),
  last_at      timestamptz NOT NULL DEFAULT now(),
  resolved_at  timestamptz
);
CREATE INDEX IF NOT EXISTS error_log_last ON error_log (last_at DESC);

-- Dealers (partners) resell KDS to venues and support them: each venue may
-- belong to one partner, who sees only their own venues in /partner/.
CREATE TABLE IF NOT EXISTS partners (
  id          serial PRIMARY KEY,
  name        text NOT NULL,
  code        text NOT NULL UNIQUE,     -- short slug in the signup link: /?partner=CODE
  password    text NOT NULL,            -- scrypt hash
  contact     text,                     -- phone / email, free text
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS partner_id integer REFERENCES partners ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS accounts_partner ON accounts (partner_id);

-- "Report a problem" from the venue admin panel: text plus a snapshot of the
-- venue's state at that moment, so support does not have to ask.
CREATE TABLE IF NOT EXISTS feedback (
  id          bigserial PRIMARY KEY,
  account_id  integer NOT NULL REFERENCES accounts ON DELETE CASCADE,
  at          timestamptz NOT NULL DEFAULT now(),
  kind        text NOT NULL DEFAULT 'problem',   -- problem / idea
  message     text NOT NULL,
  contact     text,
  snapshot    jsonb,
  status      text NOT NULL DEFAULT 'new',       -- new / done
  note        text
);
CREATE INDEX IF NOT EXISTS feedback_at ON feedback (at DESC);

-- One Poster account can hold several venues ("spots"), each with its own
-- registers. A station may belong to one spot (NULL = every spot); a register
-- remembers which spot it stands in, so "table 5" is looked up in the right place.
CREATE TABLE IF NOT EXISTS spots (
  account_id     integer NOT NULL REFERENCES accounts ON DELETE CASCADE,
  poster_spot_id integer NOT NULL,
  name           text NOT NULL,
  address        text,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, poster_spot_id)
);
ALTER TABLE stations ADD COLUMN IF NOT EXISTS spot_id integer;
ALTER TABLE devices  ADD COLUMN IF NOT EXISTS spot_id integer;
CREATE INDEX IF NOT EXISTS transactions_spot ON transactions (account_id, spot_id);

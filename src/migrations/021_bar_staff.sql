-- Bar with per-person accounting:
-- * the position a person works at today ("Бар 1", "Касса"), chosen at the start
--   of the shift and stamped on what they take and make, for the reports;
-- * own_sale: the person who made the portion also rang it up (no piece rate
--   when the venue pays for its own sales once, through the sale);
-- * a piece rate per Poster category: shows which category the extra pay is for.
ALTER TABLE kds_sessions ADD COLUMN IF NOT EXISTS position text;
ALTER TABLE units ADD COLUMN IF NOT EXISTS position text;
ALTER TABLE units ADD COLUMN IF NOT EXISTS own_sale boolean;
CREATE TABLE IF NOT EXISTS category_rates (
  account_id    integer NOT NULL REFERENCES accounts ON DELETE CASCADE,
  category_name text NOT NULL,
  rate          numeric(12,2) NOT NULL DEFAULT 0,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, category_name)
);

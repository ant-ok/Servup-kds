-- An op is claimed before it runs (result arrives after), and it belongs to one venue.
ALTER TABLE applied_ops ALTER COLUMN result DROP NOT NULL;
ALTER TABLE applied_ops ADD COLUMN IF NOT EXISTS account_id integer;

-- Kitchen flow borrowed from the big KDS vendors: rush orders, courses with
-- "fire", a due time for delivery and takeaway, and the guest number per line.
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS rush     boolean NOT NULL DEFAULT false;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS rush_by  text;        -- who flagged it: register user, screen, or "comment"
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS due_at   timestamptz; -- delivery / pickup time from Poster, when later than the order
-- course: 1 = first course (fired at once), 2+ held until fired. fired_at NULL = held.
ALTER TABLE units ADD COLUMN IF NOT EXISTS course       smallint NOT NULL DEFAULT 1;
ALTER TABLE units ADD COLUMN IF NOT EXISTS fired_at     timestamptz;
ALTER TABLE units ADD COLUMN IF NOT EXISTS guest_number smallint;
UPDATE units SET fired_at = created_at WHERE fired_at IS NULL;
CREATE INDEX IF NOT EXISTS units_held ON units (account_id, transaction_id) WHERE fired_at IS NULL AND status = 'new';

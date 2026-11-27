-- The POS a venue runs on. Poster is the first adapter; others plug in under
-- src/pos/ without touching screens, reports or sync. The devices table loses
-- the in-register app: a screen is the only kind of device now.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS pos_kind text NOT NULL DEFAULT 'poster';
UPDATE devices SET active = false WHERE kind = 'pos';

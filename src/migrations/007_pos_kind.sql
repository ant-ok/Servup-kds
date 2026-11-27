-- The POS a venue runs on. Poster is the first adapter; others plug in under
-- src/pos/ without touching screens, reports or sync.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS pos_kind text NOT NULL DEFAULT 'poster';

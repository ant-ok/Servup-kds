-- Add-ons and the guest's note on a line, kept apart: the screen draws each
-- add-on as its own chip and the note as its own line. `modifiers` stays the
-- joined text the item key, batches and the summary are built on.
ALTER TABLE units ADD COLUMN IF NOT EXISTS addons jsonb;
ALTER TABLE units ADD COLUMN IF NOT EXISTS note text;

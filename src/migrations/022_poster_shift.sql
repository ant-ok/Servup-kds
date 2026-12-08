-- Who signed in to Poster at a paired register is on the KDS shift (setting poster_shift):
-- the register leaves a 'poster' presence until the next business day; every screen
-- of the venue gets its own 'auto' sign-in for that person, no PIN.
ALTER TABLE kds_sessions ADD COLUMN IF NOT EXISTS source text;
CREATE INDEX IF NOT EXISTS kds_sessions_source ON kds_sessions (source) WHERE source IS NOT NULL;

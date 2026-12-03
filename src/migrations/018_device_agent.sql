-- What a screen runs on: the browser or app's user agent, kept on every request.
-- Support answers "which tablet is that?" without asking the venue.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS agent text;

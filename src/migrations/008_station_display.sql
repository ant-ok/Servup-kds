-- How a station's screen behaves. Every venue tunes this itself in the admin:
-- a fry station wants one tap = ready and the oldest order first; a hot kitchen
-- wants take-then-ready and the summary of what to cook always open.
ALTER TABLE stations ADD COLUMN IF NOT EXISTS display jsonb NOT NULL DEFAULT '{}'::jsonb;

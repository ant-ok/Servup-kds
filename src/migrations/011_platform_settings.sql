-- Platform-wide settings entered on /platform/ (the Poster application keys),
-- so the owner never edits .env by hand. Values override the environment.
CREATE TABLE IF NOT EXISTS platform_settings (
  key        text PRIMARY KEY,
  value      text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

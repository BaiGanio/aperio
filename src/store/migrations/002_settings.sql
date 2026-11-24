-- 002_settings.sql - the Settings DB (spec S3.5, decision 1a).
--
-- One row per Tier-1 config key the user saved in the settings dialog. The value
-- is the raw string; src/config/ parses and range-checks it (one parser for env,
-- DB and defaults). No row = the key comes from .env or its default.

CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

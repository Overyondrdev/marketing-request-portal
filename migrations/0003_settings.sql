-- Process settings: choices about how the process works that the owner can change in the portal (People & routing →
-- Process) instead of in code. Keys and defaults are PROCESS_SETTINGS in public/js/shared/workflow.js; a missing row
-- means the default (today's behaviour). Additive only: a new table, nothing else changes.
CREATE TABLE IF NOT EXISTS settings (
  key                 TEXT PRIMARY KEY,
  value               TEXT NOT NULL,                        -- '1' or '0'
  updated_by          TEXT,
  updated_at          TEXT
);

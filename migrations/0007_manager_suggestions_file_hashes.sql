-- Manager suggestions and duplicate-upload checks. Additive only: a new table and new nullable columns; existing rows
-- keep working with NULLs.

-- A requester may suggest a different direct manager; a portal admin approves or declines it (it is not an instant
-- change, because the manager approves their requests). status: pending | approved | declined | withdrawn.
CREATE TABLE IF NOT EXISTS manager_suggestions (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  email               TEXT NOT NULL,       -- who it is for (the requester)
  current_manager     TEXT,                -- their manager when they asked
  suggested_manager   TEXT NOT NULL,
  note                TEXT,
  status              TEXT NOT NULL DEFAULT 'pending',
  created_at          TEXT NOT NULL,
  decided_by          TEXT,
  decided_at          TEXT,
  decision_note       TEXT
);
CREATE INDEX IF NOT EXISTS manager_suggestions_email ON manager_suggestions (email, status);
CREATE INDEX IF NOT EXISTS manager_suggestions_status ON manager_suggestions (status, created_at);

-- Set when an admin approved a manager change: that manager then wins over the people directory's.
ALTER TABLE users ADD COLUMN manager_approved_at TEXT;

-- SHA-256 of each uploaded file (hex), verified by R2 on upload; finds the same file uploaded before.
ALTER TABLE files ADD COLUMN sha256 TEXT;
CREATE INDEX IF NOT EXISTS files_sha256 ON files (sha256);

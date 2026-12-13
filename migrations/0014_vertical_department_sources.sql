-- Vertical and department (owner, 13 Dec 2026). A person's vertical is worked out automatically (Education,
-- Entertainment, Commercial, Special Events, or Inside Team) and kept in users.vertical as before; their department
-- stays their selection (users.department). These columns record who set each value, so a value filled in from the
-- staff directory never replaces one a person, an admin or an import chose (public/js/shared/departments.js).
-- Additive: new nullable columns and a new table.
ALTER TABLE users ADD COLUMN vertical_source TEXT;   -- admin | import | directory
ALTER TABLE users ADD COLUMN department_source TEXT; -- you | admin | import | directory

-- Values stored before sources existed: verticals came from imported org charts, departments from people themselves.
UPDATE users SET vertical_source = 'import' WHERE vertical IS NOT NULL AND vertical_source IS NULL;
UPDATE users SET department_source = 'you' WHERE department IS NOT NULL AND department_source IS NULL;

-- A person may suggest a correction to their vertical (it isn't their choice); an admin approves or declines it, as
-- with manager suggestions. status: pending | approved | declined | withdrawn.
CREATE TABLE IF NOT EXISTS vertical_suggestions (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  email               TEXT NOT NULL,
  current_vertical    TEXT,
  suggested_vertical  TEXT NOT NULL,
  note                TEXT,
  status              TEXT NOT NULL DEFAULT 'pending',
  created_at          TEXT NOT NULL,
  decided_by          TEXT,
  decided_at          TEXT,
  decision_note       TEXT
);
CREATE INDEX IF NOT EXISTS vertical_suggestions_email ON vertical_suggestions (email, status);
CREATE INDEX IF NOT EXISTS vertical_suggestions_status ON vertical_suggestions (status, created_at);

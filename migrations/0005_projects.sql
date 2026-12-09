-- Projects: group related requests (e.g. "Back-to-school 2027": a flyer, a parent email, social posts), and follow-ups
-- ("Ask for an update") in a request's conversation. Additive only: a new table and nullable columns; existing requests
-- have no project and show under "Other requests".
CREATE TABLE IF NOT EXISTS projects (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  ref                 TEXT UNIQUE,                          -- 'PJ-' || (100 + id)
  name                TEXT NOT NULL,
  description         TEXT,                                 -- the shared goal, offered when adding a request
  owner_email         TEXT NOT NULL,                        -- who it belongs to (the requester who made it)
  event_date          TEXT,                                 -- YYYY-MM-DD the project builds up to, optional
  audience            TEXT NOT NULL DEFAULT '[]',           -- JSON: shared audiences, offered when adding a request
  department          TEXT,
  created_by          TEXT NOT NULL,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  archived_at         TEXT
);
CREATE INDEX IF NOT EXISTS projects_owner ON projects (owner_email);
ALTER TABLE requests ADD COLUMN project_id INTEGER REFERENCES projects (id);
CREATE INDEX IF NOT EXISTS requests_project ON requests (project_id);
ALTER TABLE comments ADD COLUMN followup INTEGER;           -- 1: the requester asked for an update ("Ask for an update")

-- Requester profiles, request snapshots, file purposes, project members and notification links. Additive only:
-- new nullable columns and a new table; existing rows keep working with NULLs.

-- Profile details a person filled in or corrected themselves (the people directory, when it has a value, wins).
ALTER TABLE users ADD COLUMN vertical TEXT;                 -- Education | Entertainment | Commercial | Special Events
ALTER TABLE users ADD COLUMN region TEXT;                   -- the region a Sales / Account Relations person covers
ALTER TABLE users ADD COLUMN profile_confirmed_at TEXT;     -- when they confirmed their details (the one-time prompt)

-- Who asked, and from where, as it was when the request was submitted.
ALTER TABLE requests ADD COLUMN requester_name TEXT;
ALTER TABLE requests ADD COLUMN requester_title TEXT;
ALTER TABLE requests ADD COLUMN requester_vertical TEXT;
ALTER TABLE requests ADD COLUMN requester_department TEXT;
ALTER TABLE requests ADD COLUMN requester_region TEXT;
ALTER TABLE requests ADD COLUMN requester_manager TEXT;

-- Why each file was added: reference | use | requirement | other, and a short note.
ALTER TABLE files ADD COLUMN purpose TEXT;
ALTER TABLE files ADD COLUMN purpose_note TEXT;

-- People invited to a project (its owner is projects.owner_email). Members see and add to its requests and comment.
CREATE TABLE IF NOT EXISTS project_members (
  project_id          INTEGER NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  email               TEXT NOT NULL,
  added_by            TEXT NOT NULL,
  created_at          TEXT NOT NULL,
  PRIMARY KEY (project_id, email)
);
CREATE INDEX IF NOT EXISTS project_members_email ON project_members (email);

-- Where a notification leads when it isn't about one request (e.g. a project invitation).
ALTER TABLE notifications ADD COLUMN link TEXT;

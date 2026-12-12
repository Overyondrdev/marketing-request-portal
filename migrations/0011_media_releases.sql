-- Media releases (owner, 11 Dec 2026: "make it mandatory for the requestor to upload the correct media release before we
-- can create any video or photography assets"). README "Media releases". Additive only: new nullable columns and new
-- tables; existing rows keep working with NULLs.

-- Where a request stands (src/lib/releases.ts keeps it up to date; workflow.js RELEASE_STATES):
--   release_state     NULL (not needed) | needed | uploaded | verified | changes | none
--   release_required  1: submitted under the rule, work waits for a verified release; 0: not needed;
--                     NULL: submitted before the rule (in flight: a gentle prompt, never blocking)
ALTER TABLE requests ADD COLUMN release_state TEXT;
ALTER TABLE requests ADD COLUMN release_required INTEGER;
ALTER TABLE requests ADD COLUMN release_templates TEXT;         -- JSON: ids of the templates the requester says apply
ALTER TABLE requests ADD COLUMN release_confirmed_at TEXT;      -- "I confirm these are signed by everyone who appears…"
ALTER TABLE requests ADD COLUMN release_confirmed_by TEXT;
ALTER TABLE requests ADD COLUMN release_none INTEGER;           -- 1: "No identifiable people or private locations"
ALTER TABLE requests ADD COLUMN release_none_reason TEXT;
ALTER TABLE requests ADD COLUMN release_review TEXT;            -- the check: verified | changes (cleared when releases change)
ALTER TABLE requests ADD COLUMN release_review_by TEXT;
ALTER TABLE requests ADD COLUMN release_review_at TEXT;
ALTER TABLE requests ADD COLUMN release_review_note TEXT;

-- Signed releases: personal data, kept apart from the brief's files (never in the duplicate check, the Asset Library
-- match or Yondr Tasks). Stored in R2 under releases/<request id>/; removing one deletes the R2 object.
CREATE TABLE IF NOT EXISTS media_releases (
  id                  TEXT PRIMARY KEY,                     -- random UUID
  request_id          INTEGER NOT NULL REFERENCES requests (id) ON DELETE CASCADE,
  name                TEXT NOT NULL,
  content_type        TEXT,
  size                INTEGER NOT NULL DEFAULT 0,
  r2_key              TEXT NOT NULL,
  sha256              TEXT,
  uploaded_by         TEXT NOT NULL,
  created_at          TEXT NOT NULL,
  deleted_at          TEXT,
  deleted_by          TEXT
);
CREATE INDEX IF NOT EXISTS media_releases_request ON media_releases (request_id);

-- Who opened, downloaded, added, removed or checked a release (never deleted with the file).
CREATE TABLE IF NOT EXISTS release_access (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  release_id          TEXT,
  request_id          INTEGER,
  email               TEXT NOT NULL,
  action              TEXT NOT NULL,                        -- view | download | upload | remove | verified | changes
  created_at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS release_access_request ON release_access (request_id, id);

-- The official release forms, uploaded by owners and admins (People & routing → Media release forms). Never deleted:
-- switched off with `active`. Stored in R2 under release-templates/; served to signed-in staff only.
CREATE TABLE IF NOT EXISTS release_templates (
  id                  TEXT PRIMARY KEY,                     -- random UUID
  title               TEXT NOT NULL,                        -- e.g. Adult release
  note                TEXT,                                 -- when to use it
  file_name           TEXT NOT NULL,
  content_type        TEXT,
  size                INTEGER NOT NULL DEFAULT 0,
  r2_key              TEXT NOT NULL,
  active              INTEGER NOT NULL DEFAULT 1,
  sort                INTEGER NOT NULL DEFAULT 0,
  created_by          TEXT NOT NULL,
  created_at          TEXT NOT NULL,
  updated_by          TEXT,
  updated_at          TEXT
);

-- Requests already in flight that make new photos or video (the rules in catalog.js MEDIA_RELEASE_RULES that older
-- briefs can match): "Media release: needed", as a gentle prompt. release_required stays NULL, so nothing waits.
UPDATE requests SET release_state = 'needed'
 WHERE release_state IS NULL AND status NOT IN ('draft', 'completed', 'cancelled') AND (
   type_id IN ('video', 'photography')
   OR (type_id = 'case_study' AND (
        EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(brief) THEN brief ELSE '{}' END, '$.formats') WHERE value = 'Video')
        OR json_extract(CASE WHEN json_valid(brief) THEN brief ELSE '{}' END, '$.photos_available') = 'No, we need a shoot'))
   OR (type_id = 'event_support' AND
        EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(brief) THEN brief ELSE '{}' END, '$.support_needed') WHERE value = 'Photography'))
 );

-- Final review: the daily veto (owner, 11 Dec 2026: a final reviewer gets an email at the end of each day with the
-- requests managers approved, and can veto them; what isn't vetoed is approved). README "Final review".
-- Additive only: new nullable columns and a new table; existing rows keep working with NULLs (and are unaffected).
--
-- The two new statuses people see are stored as an existing status plus `final_review` (the requests table's CHECK on
-- status can't change without a rebuild; workflow.js virtualStatus / storedStatus):
--   final_review   'review' (with status 'pending_approval': in final review) | 'vetoed' (with status 'rejected')
--                  | 'approved' (the window closed) | 'approved_now' (a final reviewer approved it early); NULL otherwise
ALTER TABLE requests ADD COLUMN final_review TEXT;
ALTER TABLE requests ADD COLUMN final_review_at TEXT;          -- when the manager's approval put it in final review
ALTER TABLE requests ADD COLUMN final_review_by TEXT;          -- who approved it then (the manager, or a lead on their behalf)
ALTER TABLE requests ADD COLUMN final_review_day TEXT;         -- the working day (YYYY-MM-DD, settings' time zone) whose email lists it
ALTER TABLE requests ADD COLUMN final_review_closes_at TEXT;   -- when the veto window closes (ISO, UTC)
ALTER TABLE requests ADD COLUMN final_decided_by TEXT;         -- who vetoed or approved it now ('system' when the window closed)
ALTER TABLE requests ADD COLUMN final_decided_at TEXT;
ALTER TABLE requests ADD COLUMN veto_reason TEXT;              -- the latest veto's reason (shown to the requester and manager)
CREATE INDEX IF NOT EXISTS requests_final_review ON requests (final_review, final_review_closes_at);

-- One daily email per final reviewer per working day (sent once, even if the hourly run repeats).
CREATE TABLE IF NOT EXISTS final_review_digests (
  email               TEXT NOT NULL,
  day                 TEXT NOT NULL,                        -- YYYY-MM-DD in the settings' time zone
  count               INTEGER NOT NULL DEFAULT 0,
  sent_at             TEXT NOT NULL,
  PRIMARY KEY (email, day)
);

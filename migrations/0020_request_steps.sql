-- The marketing task framework (owner, 28 Dec 2026; public/js/shared/flows.js and schedule.js): each approved request's
-- planned steps, who does each and when. Also what the workload counts: a person's booked hours are the hours of their
-- open requests' planned steps, spread over each step's days. Additive only and safe before the new code is live.
CREATE TABLE IF NOT EXISTS request_steps (
  request_id     INTEGER NOT NULL REFERENCES requests(id),
  position       INTEGER NOT NULL,          -- order in the flow, from 0
  step_id        TEXT NOT NULL,             -- the flow's step id (flows.js)
  team           TEXT NOT NULL,             -- P | G | B | Q | X | L
  title          TEXT NOT NULL,
  assignee_email TEXT,                      -- marketing steps: the person planned; requester/outside steps: null
  start_date     TEXT,                      -- YYYY-MM-DD; null for steps after delivery
  due_date       TEXT,
  hours          REAL NOT NULL DEFAULT 0,   -- marketing hands-on hours (what the workload counts)
  after_delivery INTEGER NOT NULL DEFAULT 0,
  planned_at     TEXT NOT NULL,
  PRIMARY KEY (request_id, position)
);
CREATE INDEX IF NOT EXISTS request_steps_assignee ON request_steps(assignee_email, due_date);
-- When the plan was made, what the team could deliver by (the last step before delivery), and whether that was later than
-- the requested date (then the owner and the team's lead were told).
ALTER TABLE requests ADD COLUMN planned_at TEXT;
ALTER TABLE requests ADD COLUMN planned_end TEXT;

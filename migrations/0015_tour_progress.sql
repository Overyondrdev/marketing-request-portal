-- Tour progress (handbook 13 "Tours"): which version of the portal's tour each person has seen, by login
-- (src/api/tour.ts). Additive only and safe before the new code is live (the old code never reads it).
-- users.tour_done_at stays (nothing is dropped); the app no longer uses it.
CREATE TABLE IF NOT EXISTS tour_progress (
  email TEXT NOT NULL,
  tour_id TEXT NOT NULL,
  seen_version INTEGER NOT NULL DEFAULT 0,
  completed_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (email, tour_id)
);

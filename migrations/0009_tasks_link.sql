-- Yondr Tasks (tasks.overyondrdev.com): an approved request becomes a Tasks project (src/lib/tasks.ts; README "Yondr
-- Tasks"). One row per request, made at approval. Additive only: a new table; nothing existing changes.
--   state: pending (to create, retried with back-off until Tasks answers) | created | failed (gave up; shown to leads)
--   link_id: the idempotency key Tasks stores with the project (random, never reused, so a retry never duplicates and a
--            staging reset that reuses request numbers never picks up an old project)
--   tasks_done_at: when Tasks last reported the project complete ("ready to deliver"; cleared if it reopens)
CREATE TABLE IF NOT EXISTS tasks_links (
  request_id     INTEGER PRIMARY KEY REFERENCES requests (id) ON DELETE CASCADE,
  link_id        TEXT NOT NULL UNIQUE,
  state          TEXT NOT NULL DEFAULT 'pending',
  approved_by    TEXT NOT NULL,
  attempts       INTEGER NOT NULL DEFAULT 0,
  next_try_at    TEXT,
  last_error     TEXT,
  project_id     TEXT,
  project_url    TEXT,
  synced_at      TEXT,
  tasks_done_at  TEXT,
  ready_notified_at TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tasks_links_due ON tasks_links (state, next_try_at);

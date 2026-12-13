-- Yondr Tasks, the other way (src/lib/tasks.ts pushTasksState; README "Yondr Tasks"): a request delivered (accepted or
-- marked delivered), cancelled or reopened here tells its Tasks project, so it never reads "Planned · 0 of 13" after
-- delivery. Additive only: two nullable columns; existing rows read as "nothing sent yet" and the next sweep sends them.
--   state_sent: the request state Tasks last confirmed ('delivered' | 'cancelled'; NULL = open, nothing to say)
ALTER TABLE tasks_links ADD COLUMN state_sent TEXT;
ALTER TABLE tasks_links ADD COLUMN state_sent_at TEXT;

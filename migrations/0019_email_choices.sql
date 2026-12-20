-- Each person's email choices (owner, 20 Dec 2026; handbook 06 "Email settings: each person chooses"; README "Emails").
-- Additive only and safe before the new code is live. All nullable: null means "not chosen yet", and the code maps the
-- older columns over (email_mentions = 0 → mentions off; email_summary = 1 at email_summary_hour → everything else daily
-- at that hour), so nothing is lost and nothing is rewritten.
ALTER TABLE users ADD COLUMN email_asks_mode TEXT;      -- now | twice (9:00 and 14:00 Eastern, working days). Never off
ALTER TABLE users ADD COLUMN email_mentions_mode TEXT;  -- now | hourly | daily | weekly | off
ALTER TABLE users ADD COLUMN email_other_mode TEXT;     -- off | daily | weekly
ALTER TABLE users ADD COLUMN roundup_hour INTEGER;      -- 8-18, Eastern (default 9)
ALTER TABLE users ADD COLUMN roundup_day INTEGER;       -- 0-6, Sunday = 0 (default 1, Monday)
ALTER TABLE users ADD COLUMN roundup_workdays INTEGER;  -- 1: only on working days (default)
ALTER TABLE users ADD COLUMN mentions_roundup_sent_at TEXT; -- when the last daily/weekly mention roundup went

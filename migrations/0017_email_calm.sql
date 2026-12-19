-- Calmer email (owner, 19 Dec 2026; README "Emails"). Only direct @mentions and being asked to act are emailed on their
-- own; several close together become one summary; everything else is in the bell and, if the person wants it, a daily
-- summary email. Additive only and safe before the new code is live (the old code never reads these; the defaults are
-- the calm defaults).

-- Each person's choices (Settings → Email and alerts). users.email_updates stays and keeps working: 0 also means "no
-- daily summary".
ALTER TABLE users ADD COLUMN email_mentions INTEGER NOT NULL DEFAULT 1;   -- email me when someone @mentions me
ALTER TABLE users ADD COLUMN email_asks INTEGER NOT NULL DEFAULT 1;       -- email me when I'm asked to act (approve, answer)
ALTER TABLE users ADD COLUMN email_summary INTEGER NOT NULL DEFAULT 0;    -- a daily summary email of everything else
ALTER TABLE users ADD COLUMN email_summary_hour INTEGER NOT NULL DEFAULT 16; -- its local hour (0-23)
ALTER TABLE users ADD COLUMN time_zone TEXT;                              -- IANA zone for that hour (null: the portal's)
ALTER TABLE users ADD COLUMN email_summary_sent_at TEXT;                  -- when the last daily summary went (once a day)
ALTER TABLE users ADD COLUMN alert_mutes TEXT;                            -- JSON array of bell groups turned off (null: all on)

-- Who a comment @mentions (JSON array of emails), worked out when it is posted (src/api/conversation.ts).
ALTER TABLE comments ADD COLUMN mentions TEXT;

-- Emails waiting to go (src/lib/email-queue.ts). Every mention / ask-to-act email waits here for the summary window;
-- the 5-minute cron sends one or two on their own, three or more as one summary. A row is sent once (claim, then
-- sent_at) and kept for retries until it goes; rows older than 3 days that still fail are marked failed_at (logged).
CREATE TABLE IF NOT EXISTS email_queue (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  email       TEXT NOT NULL,          -- the recipient
  kind        TEXT NOT NULL,          -- the notification kind (public/js/shared/alerts.js)
  rule        TEXT NOT NULL,          -- mention | act
  note        TEXT NOT NULL,          -- JSON of the notification (src/lib/notify.ts Note)
  created_at  TEXT NOT NULL,
  claim       TEXT,                   -- the run sending it now
  claimed_at  TEXT,
  attempts    INTEGER NOT NULL DEFAULT 0,
  last_error  TEXT,
  sent_at     TEXT,
  sent_as     TEXT,                   -- single | summary | skipped
  failed_at   TEXT
);
CREATE INDEX IF NOT EXISTS email_queue_waiting ON email_queue (sent_at, failed_at, email, created_at);
CREATE INDEX IF NOT EXISTS email_queue_claim ON email_queue (claim);

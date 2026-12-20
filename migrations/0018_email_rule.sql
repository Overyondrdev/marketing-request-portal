-- The platform's email rule (owner, 20 Dec 2026; handbook 06 "Emails to people"; README "Emails"). Additive only and safe
-- before the new code is live: the code before this never reads these columns.
--   - Asks to act go right away; mentions after 10 minutes; at most one email per item per person per hour. Each queued
--     email now knows its item (a request ref, or the page it links to) and when it may go.
--   - The 10-a-day mention cap counts emails (sent_key), not rows: one email can carry several mentions.
--   - users.email_asks stays but is no longer read: asks can't be switched off.
ALTER TABLE email_queue ADD COLUMN item TEXT;        -- request ref, or the link when it isn't one request
ALTER TABLE email_queue ADD COLUMN send_after TEXT;  -- not before this (the mention wait, or the hour since the last email on this item)
ALTER TABLE email_queue ADD COLUMN sent_key TEXT;    -- the email it went in (Resend idempotency key); also 'capped' rows wait for the daily summary
CREATE INDEX IF NOT EXISTS email_queue_item ON email_queue (email, item, sent_at);
CREATE INDEX IF NOT EXISTS email_queue_due ON email_queue (sent_at, failed_at, send_after);


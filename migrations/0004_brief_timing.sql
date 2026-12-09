-- Time to submit a brief, so we can show whether people get a good brief in under 5 minutes (Reports).
-- Additive only: new nullable columns; existing requests keep NULLs and are left out of the timing figures.
ALTER TABLE requests ADD COLUMN brief_started_at TEXT;        -- when the draft was started (ISO UTC)
ALTER TABLE requests ADD COLUMN first_submitted_at TEXT;      -- the first submission (submitted_at moves on resubmit)
ALTER TABLE requests ADD COLUMN brief_active_seconds INTEGER; -- seconds the brief was on screen and in use (page-counted, capped)
ALTER TABLE requests ADD COLUMN brief_assisted INTEGER;       -- 1: "Describe it" suggestions from Workers AI, 2: without AI

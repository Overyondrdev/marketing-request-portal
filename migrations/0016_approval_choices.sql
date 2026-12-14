-- Approval choices (README "No approval needed", "Second approval", "Final review").
-- "No approval needed" (owner, 14 Dec 2026; README "Approver by vertical"): a per-person flag an admin sets in People &
-- routing. A request from someone marked here goes straight to the marketing queue, like a marketing lead's own request
-- (workflow.js skipsApproval and routeApprover). Additive only and safe before the new code is live (the old code never
-- reads it; everyone starts at 0, which is how the portal worked before).
ALTER TABLE users ADD COLUMN no_approval INTEGER NOT NULL DEFAULT 0;

-- "Approvals go straight to work (no final review)" (owner, 14 Dec 2026): a per-person flag an admin sets in People &
-- routing. A request this person approves skips final review (src/api/requests.ts act()).
ALTER TABLE users ADD COLUMN skip_final_review INTEGER NOT NULL DEFAULT 0;

-- Second approval (owner, 14 Dec 2026; Process → Second approver by vertical): after the first approver approves, the
-- request waits for the second approver, then final review. second_approver_email is set on submit; the first step is
-- kept in first_approver_email (who was asked), first_approved_by (who approved, maybe a lead) and first_approved_at.
-- All nullable: rows from before stay one-step.
ALTER TABLE requests ADD COLUMN second_approver_email TEXT;
ALTER TABLE requests ADD COLUMN first_approver_email TEXT;
ALTER TABLE requests ADD COLUMN first_approved_by TEXT;
ALTER TABLE requests ADD COLUMN first_approved_at TEXT;

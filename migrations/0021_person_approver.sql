-- Who approves one person's requests (owner, 30 Dec 2026): set by admins in People & routing → People. When set, it wins
-- over Approver by vertical and the manager (workflow.js routeApprover, rule 'person'). For people whose manager doesn't
-- approve marketing requests in the system (e.g. the vertical heads: the head of marketing approves them and agrees them
-- with their own managers outside the portal). Additive and nullable: null keeps the usual routing.
ALTER TABLE users ADD COLUMN approver_email TEXT;

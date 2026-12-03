## What changed and why

## How it was checked

- [ ] `npm run check` passes (types, browser JS, formatting, tests, dry-run bundle)
- [ ] Deployed to staging (`npm run deploy:staging`) and `npm run e2e:staging` is green
- [ ] Tried in `npm run dev` as the roles it affects (requester, approver, marketing, lead, admin)
- [ ] Works at 375px wide and with the keyboard
- [ ] New D1 migration (if any) is additive and was applied locally with `npm run migrate:local`

## Notes for reviewers

<!-- Anything risky: permissions, notifications, data changes. Screenshots for UI changes. -->

# Project status

**Phase:** 7 (production and family acceptance) started 2026-12-17. Phases 1 to 6 are live. Onboarding answers from Jeff received 2026-12-17 (see Phase 7 progress). Settings fix, Getting started and 1/3rd Monthly Savings are live.
**Last updated:** 2027-01-01 (cash already paid back to Levi, D-016: built and tested, in review; needs migration `paybacks` applied before the merge)

## Done
- Master Specification saved verbatim as `docs/PRODUCT_REQUIREMENTS.md` (sha256 `8f84f8ea…a3272eec3ba1a273c9f3`).
- Free-tier terms verified for Supabase, Vercel, Claude plan usage and GitHub Actions (see `ARCHITECTURE.md`).
- Architecture proposed (`ARCHITECTURE.md`). Financial model proposed (`FINANCIAL_MODEL.md`).
- Dev environment inspected. Supabase project `gvtvitcckqupzvgztjua` verified read-only (empty, healthy, free plan).

## Phase 1 progress
- Built and tested locally: sign-in, roles, audit, receipt storage, app shell (see `CHANGELOG.md`, `TESTING.md`).
- PR #1 merged 2026-12-16. Migration `foundation` applied to `gvtvitcckqupzvgztjua` (ref verified first). Post-check: every public table has RLS, the receipts bucket is private, there are 2 storage policies, and 1 settings row exists.
- Supabase security advisor (2026-12-16): `whoami` and `renew_parental_access` are callable by signed-in users **by design** (each checks the caller's role itself). `rls_auto_enable` is Supabase's own event-trigger helper (it auto-enables RLS on new tables). It cannot be called through the API, so it is accepted.
- Done 2026-12-16 by Jeff: Supabase sign-ups off, OTP expiry 600 s. Vercel Hobby project created: **https://levis-ledger.vercel.app** (deploys from `main`).
- Done 2026-12-16: Gmail SMTP working (codes from levisledger@gmail.com). Jeff and Valerie are parent members. Codes are 8 digits (Supabase default); the app accepts 6–8.
- Phase 1 gate passed 2026-12-16: Jeff signed in on a real iPhone from the Home Screen app with an emailed code. All 42 automated access-control tests pass in CI.
- Fixes during acceptance: Supabase sends 8-digit codes (app accepts 6–8, PR #2). The Home Screen app now updates itself on reopen (PR #3).
- Still to observe (not blocking): Mac Safari sign-in, and the iPhone staying signed in after several days closed.
- Levi's login: created when Jeff provides Levi's email (dashboard Add user, Auto Confirm, then Claude adds the member row).

## Phase 2 progress
- Migration `money_engine` (`supabase/migrations/20261217000000_money_engine.sql`): all money rules in Postgres, read-only tables plus checked functions. Rules: `FINANCIAL_MODEL.md` (§12 = details chosen in Phase 2, D-009, approved by Jeff 2026-12-17).
- Gate: 153 deterministic accounting tests pass locally and in CI (182 database tests total). Coverage: `TESTING.md`.
- PR #5 merged 2026-12-16 (Jeff approved). Migration `money_engine` applied to `gvtvitcckqupzvgztjua` (ref verified first). Post-check: 21 public tables, all with RLS; 9 categories; 33% rate; no transactions.
- Security advisor (2026-12-16): the new write functions are callable by signed-in users **by design**; each checks the caller's family role first (same as Phase 1's `whoami`). "Leaked password protection" doesn't apply (no passwords; email codes only).
- No screens yet for the money engine; those come in Phase 3 (receipts/manual entry) and Phase 5 (dashboards).
- Late entries into a closed month: handled in Phase 4 (`FINANCIAL_MODEL.md` §14.10).

## Phase 3 progress
- Migration `receipts` (`supabase/migrations/20261218000000_receipts.sql`): receipts, files, readings, store rules, inbox view, capture/read/confirm/duplicate functions. Rules: `FINANCIAL_MODEL.md` §13.
- Screens: Home (add receipt + inbox), receipt review with splitting, entry without a receipt, Activity (correct, void, parent approval), Setup (cards, nicknames, friends, store rules, storage use).
- Tests: 274 database tests, 35 app/API tests, browser run-through. OCR accuracy on generated photos: total right 14 of 18; misses are flagged (`TESTING.md`).
- PR #7 merged 2026-12-16 (Jeff approved). Migration `receipts` applied to `gvtvitcckqupzvgztjua` (ref verified first). Post-check: all 20 new functions and the inbox view are byte-identical to the tested versions; 25 public tables, all with RLS. Security advisor: new functions show the same by-design notice as Phase 2 (each checks the caller's family role).
- Gate still to confirm with real receipts: Jeff or Levi photographs 10 or so real receipts (restaurant, gas, store, a crumpled one) and confirms them.
- Not in Phase 3: email forwarding (Phase 6), AI reading on Jeff's Mac (Phase 6), dashboards (Phase 5), reconciliation (Phase 4).

## Phase 4 progress
- Migration `reconciliation` (`supabase/migrations/20261219000000_reconciliation.sql`): settlements, payments, dual confirmation, carryforward, reversals of settled items, statement check, late entries into closed months. Rules: `FINANCIAL_MODEL.md` §14 (D-010, for Jeff's skim).
- Screen: Reconciliation tab (balances, current settlement, payments, record pay, confirm, history, parents' card statement check).
- Tests: 363 database tests, 37 app/API tests, browser run-through (`TESTING.md`).
- Levi's login created 2026-12-17 (role Levi). He can sign in now.
- PR #9 merged 2026-12-17 (Jeff approved). Migration `reconciliation` applied to `gvtvitcckqupzvgztjua` (ref verified first). Post-check: functions byte-identical to the tested copy; 31 public tables, all with RLS.

## Phase 5 progress
- Migration `reports` (`supabase/migrations/20261220000000_reports.sql`): two read-only functions for charts and the monthly report. Rules: `FINANCIAL_MODEL.md` §15 (D-011, for Jeff's skim).
- Screens: Home dashboards (Levi and parents), Savings tab (budget, month end, funds, savings, investments, savings %), Add tab (income, friend repayments), Charts and reports (five charts, monthly PDF with receipts, CSV/JSON export), install help in Setup.
- Tests: 384 database tests, 56 app/API tests, browser run-through on phone and Mac sizes (`TESTING.md`).
- PR #10 merged 2026-12-17 (Jeff approved). Migration `reports` applied to `gvtvitcckqupzvgztjua` (ref verified first). Post-check: both functions byte-identical to the tested copy, signed-in only (not anonymous); 31 public tables, all with RLS. Security advisor: no new notices (the new functions run with the caller's own permissions).
- Gate still to confirm by the family: Levi does a week of daily use (receipts, budget, a fund) and the family runs one month-end (settlement, monthly PDF) on their own devices.

## Phase 6 progress
- Migration `operations` (`supabase/migrations/20261221000000_operations.sql`, additive): `ops` schema (jobs, heartbeats, alerts, keys, Drive copies, email log), notifications and push subscriptions, reminder and health-check functions, pg_cron schedules. No money rule changes. Choices: D-012.
- Edge Functions `ops` (Apps Script door) and `push` (Web Push); Apps Script `apps-script/Code.js`; restore script `scripts/restore-test.mjs`. How it runs and how to set it up: `OPERATIONS.md`. Backups and recovery: `BACKUP_AND_RECOVERY.md`.
- Screens: Notifications (header), Setup › Notifications and System health (connection key for parents).
- Tests: 463 database tests, 76 app/API tests, including simulated failures and a full restore (`TESTING.md`).
- PR #12 merged 2026-12-17 (Jeff approved). Migration `operations` applied to `gvtvitcckqupzvgztjua` (ref verified first). Post-check: the 39 operations functions are byte-identical to the tested copy, 4 scheduled jobs exist, every public table has RLS, and only the cron key exists so far.
- Edge Functions `ops` and `push` deployed (JWT check off; each checks its own callers). `functions_url` set; health alerts go to Jeff. Smoke test from the database: no key or a wrong key gets "not allowed" (401); the real cron key gets 200.
- Security advisor: the new app functions (notifications, reminders, system health, connection key) are callable by signed-in users **by design**, each checking the caller's role. The server-only `ops_*` functions are not callable from the app.
- Still to do (Jeff): create the connection key in the app and set up the Apps Script in levisledger@gmail.com (`OPERATIONS.md` §3); turn on notifications on each phone.
- Gate still to confirm live: a real forwarded receipt arrives, a real push reaches an iPhone, the first weekly backup lands in Drive.
- Not in Phase 6: the optional Mac AI worker (D-005, D-012), removing archived originals from Supabase (D-006, off).

## Phase 7 progress
- Free-tier terms re-verified 2026-12-17 (`ARCHITECTURE.md`): unchanged, still $0.
- Security review of the live project (2026-12-17): every public table has RLS, no public storage buckets, 3 active members (2 parents, Levi), the security advisor shows only the by-design notices already recorded. `rls_auto_enable` is now also flagged for anonymous users; it is Supabase's event-trigger helper and can't run through the API, so it stays accepted. "Leaked password protection" doesn't apply (email codes only).
- Found and fixed (migration `settings_fix`): four settings switches failed through the app because Supabase blocks updates without a WHERE clause.
- Onboarding screen: Setup › Getting started (starting family and friend balances, investments choice, turning 18). Card type now shown and must be chosen.
- Jeff's onboarding answers (2026-12-17), recorded in `FINANCIAL_MODEL.md` §11: "Physical" = a physical card the parents supplied, "Digital" = a tap-to-pay card on Levi's phone; parents pay both bills and Valerie reconciles what Levi owes (both are Mom and Dad's credit card in the app). Investments count toward the savings target. Age-18 date 2028-05-10. Levi enters his own starting amounts (he has started).
- Applied to the live data 2026-12-17 (no purchases existed yet): the "Physical card" account ("Parents visa") was saved as Levi's debit card and is now Mom and Dad's credit card; age-18 date set to 2028-05-10; investments count. Levi adds "Digital" himself (same type, or the same card if it's on the same bill).
- PR #14 merged and migration `settings_fix` applied 2026-12-17 (Jeff approved). Post-check: all four functions now have the WHERE clause.
- 1/3rd Monthly Savings (D-013): PR #15 merged and migration `monthly_hold` applied 2026-12-17 (Jeff approved). December's $900 budget holds $300.
- Cash purchases Levi pays for the parents: already supported (payment type Levi's cash + "Parents cover"); Levi needs to add a Cash option in Setup.
- Item allocations in the approval queue (D-014, Jeff 2026-12-19): PR #20 merged and migration `line_items` applied 2026-12-19 (Jeff approved via card; ref verified first). Post-check: `post_expense` and `app.clean_line_items` byte-identical to the tested copy; permissions unchanged; every public table has RLS.
- Correct screen keeps saved choices (Jeff 2026-12-19). Confirmed with Jeff: one parent's approval is enough (already how it works; FINANCIAL_MODEL §12.3).
- Today's spending amount (D-015, Jeff 2026-12-19): Home and Savings show "Today you can spend" (even daily pace for the rest of the month, minus today's spending; overspending shown separately). The weekly figure is relabelled "Next 7 days" because it is a rolling 7 days, not Monday to Sunday. PR #22 merged and migration `daily_allowance` applied 2026-12-19 (Jeff approved via card; ref verified first). Post-check: `budget_status` byte-identical to the tested copy, signed-in only, every public table has RLS.
- Still to do: Levi finishes his data, iPhone and Mac check, real transactions, one month-end settlement, restore test from a real weekly backup, sign-off from Jeff and Levi.

## Deferred blockers
- None. (Gmail SMTP was set up 2026-12-16; D-008 resolved.)

## Not needed until later
- Onboarding facts: answered 2026-12-17 (see Phase 7 progress).

## Risks
| Risk | Mitigation |
|---|---|
| Supabase pauses after 7 days idle | Real 15-minute intake and daily jobs keep it active. The watchdog alerts with a restore link |
| 1 GB file storage | Compress photos, warn at 70/85/95%, archive to Drive. Never delete silently |
| Free terms change (Supabase, Vercel, Claude plan use) | Re-verify before Phase 7. AI is optional |
| Gmail app password revoked or expired | Login codes fail visibly. The watchdog alerts Jeff |
| Free OCR accuracy on thermal receipts | Rules, human review, and the optional AI tier |

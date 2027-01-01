# Testing

All tests run against a **disposable local Supabase** (Docker). They never touch the production project.

```bash
npx supabase start -x studio,imgproxy,logflare,vector,supavisor,mailpit
npm run test:db                     # database access-control tests (pgTAP)
eval "$(npx supabase status -o env | grep -E '^(ANON_KEY|SERVICE_ROLE_KEY|API_URL)=')"
LOCAL_SUPABASE_URL=$API_URL LOCAL_SUPABASE_ANON_KEY=$ANON_KEY LOCAL_SUPABASE_SERVICE_KEY=$SERVICE_ROLE_KEY npm test
npm run build
```

GitHub Actions runs the same steps on every pull request (`.github/workflows/ci.yml`).

## Phase 1 gate coverage (spec §29, §30 security)
| Area | Test |
|---|---|
| RLS on every public table | `supabase/tests/001_access_control.test.sql` |
| Anonymous, uninvited and signed-in outsider see nothing | db + `tests/api.test.ts` |
| Public sign-up disabled; unknown email gets no account | `tests/api.test.ts` |
| Invited member signs in with an email code and is recognised | `tests/api.test.ts` |
| Levi cannot change his role, invite members, or edit settings | db |
| Exactly one Levi account | db |
| Receipts: members read, upload only into own folder, nobody can overwrite or delete | db |
| Audit log records member changes and is append-only, even for admin | db |
| Age 18: parental access ends server-side; Levi can renew; parents cannot | db |
| Theme toggle persists; sign-in input validation | `src/lib/*.test.ts` |

Still to verify by hand in Phase 1 acceptance: sign-in on a real iPhone Home Screen app and on Mac Safari, and that the session survives closing the app for several days.

## Phase 2 gate coverage (spec §29, §30): `supabase/tests/002_money_engine.test.sql`, 153 checks
| Area (spec §30) | Covered |
|---|---|
| Basic expenses | All four payment/responsibility combinations, cash, mixed $150 split, Physical and Digital nicknames on one account, idempotent resubmission |
| Restaurants | Spec §16 worked example both ways, equal/percentage/item splits, shared appetizer, proportional tax (taxable items only), tip, discount, manual tip override, penny rounding, exact totals |
| Receivables | Partial, multiple, duplicate and full repayments, overpayment refused, forgiveness becomes a gift expense, refunds, reversal of a purchase and of a repayment, never netted against family balances |
| Employment | $600 / $100 deduction / $500 received / $198 target, duplicate pay period refused, gifts excluded, deduction not an expense, parents can record |
| Savings | 33% half-up rounding, effective-dated change without rewriting history, contributions, withdrawals, transfers, investments toggle, opening balances, gift allocation limit |
| Funds | Spec §11 three-month example, no second budget debit, excess split, release, transfer to fund and savings, closure, excluded from 33% |
| Budget | Weekly on first/last/final-week/future/past days, 75/90/100% warnings, over-budget purchase check, partial month, pending items, fronted friend money, deficit and $0 allowance, month-end choices and limits, carryforward and deficit carry, optional cash balance |
| Approvals / security | Parent approval and batch approval, rejection, re-approval after edit, Levi cannot approve or change coverage, parents cannot change Levi's budget, rate, funds or month end, outsiders see and post nothing, no direct table writes, history cannot be edited or deleted even by the administrator, corrections audited |

Reconciliation and settlement tests (§30 "Reconciliation"): see Phase 4 below.

## Phase 3 gate coverage (spec §29, §30 "Receipt")
| Area | Where |
|---|---|
| Capture, private storage, interrupted upload, wrong owner/path, outsiders | `supabase/tests/003_receipts.test.sql`, `tests/receipts.test.ts` (real Storage API) |
| Exact duplicates (same file), heuristic duplicates (receipt and expense), not-a-duplicate, set aside/restore, attach to an existing expense | db |
| Reading lease, bounded retry, failed readings stay visible, manual retry | db |
| Arithmetic checks, missing fields, fractional cents refused, readings kept unchanged | db + `src/lib/receiptParse.test.ts` |
| Confirming: spec §16 restaurant example with tip added, all-or-nothing, double-submit, approval, correction follows the receipt, rejection shown | db + API |
| App split arithmetic identical to the database | `src/lib/money.test.ts`, `tests/receipts.test.ts` |
| Rules on realistic receipt text (Walmart, Target discount, restaurant, signed slip with tip, gas, OCR mistakes) | `src/lib/receiptParse.test.ts` |
| OCR accuracy on photos | `scripts/ocr-eval.mjs` (manual; see below) |

**OCR evaluation (2026-12-16).** 18 generated receipt images (6 receipts × clean scan, phone photo, faded thermal print in poor light), read with the app's own clean-up, OCR and rules (`python3 scripts/make-receipt-images.py OUT a.txt b.txt…`, then `node scripts/ocr-eval.mjs OUT TRUTH_DIR`):
- Total right: 14 of 18. All 6 scans and all 6 phone photos; 2 of 6 faded prints.
- Fields right (store, date, subtotal, tax, tip, total, card): 101 of 126.
- Wrong with no warning: 1 of 18 (a date misread as another valid date; the photo is shown beside it for review).
- Every faded print that failed was flagged (missing total), not guessed.

**Straightening (2027-01-01).** `TILTED=1` runs the evaluation without it, for comparison.
- Six clean receipts tilted 6 to 11 degrees: totals right 0 of 6 before, 6 of 6 after.
- The original 18 images: totals right 14 of 18 both ways. Two faded prints read better; one gas photo lost its card number.
- Jeff's Potting Bench receipt, tested from his screenshot (not the full-size photo): date, items, subtotal and total right; the 1% county tax lost its decimal point, so the amounts are flagged for a check.

These are mostly generated images; real crumpled thermal receipts will be harder. Real receipt photos are the next accuracy check.

**Browser run-through** (Playwright against the local stack, iPhone-size screen): setup cards and a friend; upload three photos, read on the device in about 3 seconds; confirm Walmart (card matched from its last 4 digits), Five Guys split by item, Olive Garden with an $18 tip split equally; same photo again refused as a duplicate; gas expense typed in, its receipt photographed later, flagged and attached; a PDF receipt read from its text; Jeff approves three selected expenses.


## Phase 4 gate coverage (spec §29, §30 "Reconciliation"): `supabase/tests/004_reconciliation.test.sql`, 89 checks
| Area | Covered |
|---|---|
| Gross/net | Spec §18 $186.42 vs $74.85 = $111.57; gross stored on completion; pending and rejected shown, never settled |
| Partial and carryforward | $100 pay deduction against $120 owed, $20 carried and settled next time; full payment leaves nothing carried |
| Employment deduction | Exact amount, applied once, unapplied deduction blocks confirmation, not usable when parents owe Levi, pay record locked once applied, income stays $600 |
| Dual confirmation | Levi + one parent; both parents alone not enough; a change clears confirmations; stale confirmation refused; outsiders refused |
| No reuse / no double count | Unique settled-obligation key (even for the administrator), completed settlement can't be edited or deleted, balances after two settlements are exactly zero |
| Historic adjustments | Correction of a settled $186.42 to $150: reversal + replacement net to exactly -$36.42; refund after settlement; completed period marked "corrected later", not rewritten |
| Rejected/reassigned | Rejected item excluded; Levi can't void a parent-approved obligation; his correction waits for approval |
| Missing receipts and statement | Parent-card list with receipt status; parent-only checks; tip difference; missing charge added once and matched to a later receipt (no duplicate); corrected charge needs re-check |
| Friends | Friend repayment never reduces what Levi owes parents |
| Late entries | Closed month unchanged by a late receipt or void; the open month takes the effect |

API test `tests/reconciliation.test.ts` runs the same flow over HTTP. **Browser run-through** (Playwright, iPhone-size screen): Jeff starts a settlement, sees the pending item and unapplied deduction flagged, records Levi's $600 pay with $100 kept, applies it, confirms; Levi confirms; history shows $137.56 net, $100 paid, $37.56 carried; balance shows $37.56; Jeff marks a statement match.


## Phase 5 coverage (spec §29 phase 5, §21): `supabase/tests/005_reports.test.sql`, 21 checks
| Area | Covered |
|---|---|
| Month figures | Income (job pay before deduction, gifts apart, deduction shown), Levi's costs, parent-covered, pending, friend loans and repayments, fund set-asides vs funded purchases, refunds |
| No double counting | Every non-rejected allocation line counted exactly once; category totals equal month totals; savings target/actual identical to `savings_progress`; agrees with the budget once rejected items are set aside |
| Savings and investments | Opening balance not a contribution; a transfer moves money without creating any; month-end balances |
| Limits and access | 36-month limit, reversed range refused; parents see the same figures; outsiders and anonymous get nothing |

App tests `src/lib/reports.test.ts`: month arithmetic (year ends, leap years), chart shaping, CSV quoting and formula-injection guard, report contents (parts, totals, missing receipts, balances), PDF-safe text, a real PDF with a receipt page and a missing-file fallback, CSV exports. API test `tests/reports.test.ts`: a new expense appears once; Levi and a parent see identical figures; outsiders/anonymous refused; every exported table readable.

**Browser run-through** (Playwright against the local stack, six months of seeded activity and one photographed receipt): Levi on an iPhone-size screen in light mode sees the dashboard, sets aside $25 into a fund and records a friend's $5 repayment from the screens, opens charts. Jeff on a Mac-size screen in dark mode sees 4 approvals waiting, hovers a chart, downloads the monthly PDF (3 pages, the receipt photo on its own page), the four CSV files and the full JSON export; the Savings tab shows him no edit buttons. No console errors.


## Phase 6 coverage (spec §29 phase 6 gate: simulated failures recover or escalate)
`supabase/tests/006_operations.test.sql` (79 checks): ops schema and server-only functions closed to the app; notification triggers (rejection, correction, one approval note a day, settlement started and "your turn"); parents not told about each expense; reminders (night quiet, weekly once, Levi's chosen day, month end, parents on the 1st, budget 90 % once); daily checks (missing receipt file is critical, repeats bump one alert, alert contact, stale Gmail job and its recovery, overdue backup); job failures (2 quiet, 3 alert, success clears, failed backup check urgent at once); watchdog email once a day; push results (sent, gone device switched off, backoff, give up after 4, no devices); connection key parent-only and audited; email intake rules (family only, email folder only, repeat recognised, duplicate file, daily limit); Drive copy fingerprint refused on mismatch; backup holds the ledger and no secrets.

`tests/operations.test.ts` (16 cases) runs the real `apps-script/Code.js` in Node with stand-ins for Gmail, Drive, Mail and triggers (`tests/appsScriptHarness.ts`) against the real Edge Functions and database: key refused/accepted; forwarded PDF, email-as-PDF (tracker picture, script and link removed), stranger, fake PDF, tiny logo, own mail; same receipt again; network outage then retry with nothing doubled; server failing 3 runs in a row then recovering; weekly backup with every file verified; a corrupted Drive copy refused with an urgent alert; watchdog email once a day; app website down; database unreachable (silent first hour, one email with the restore link, "back to normal"); push key, subscriptions owner-only, undeliverable push retried with backoff; pg_cron reaching the push function with the Vault key; **restore test**: wipe all tables, restore from the Drive backup, put back a deleted receipt file from the Drive copies, every table checksum and balance matches; a non-local database is refused.

`tests/webpush.test.ts` (4): our push encryption decrypts with an independent RFC 8291 implementation; the VAPID signature verifies; standard headers; https only.

**Browser run-through:** Levi (iPhone size) opens a notification link to the Notifications list; Jeff (Mac size) sees System health with an open alert and creates the connection key (shown once). Not testable here: a real push arriving on an iPhone (needs Apple's push service) and the real Google Apps Script; both are checked at go-live.

## Cash already paid back (D-016): `supabase/tests/010_paybacks.test.sql`
Who can record and remove, limits (per purchase and in all), partial and several at once, double tap, cash moved after the cut-off, cleared confirmations, corrections before and after settling, refunds, voids, starting amounts, carried remainders, and the same cash entered as a settlement payment. Two parents recording at the same moment: `tests/reconciliation.test.ts`.

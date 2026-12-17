# Changelog

## Phase 4 (2026-12-17)
- Family settlements: a parent starts one with a cut-off date; gross amounts both ways, net, provisional amounts kept separate, and what blocks confirmation.
- Payments: taken from Levi's pay (linked to the pay record, exact amount, once), cash or another way; partial and multiple payments; unpaid remainder carried forward.
- Levi and one parent confirm; any change clears confirmations; completion locks the settlement and settles each item exactly once.
- Corrections, voids and refunds after a settlement flow into the next one; completed settlements are never rewritten.
- Card statement check for parents: matches, different (e.g. tip), not on statement, missing charges added once and matched to a later receipt.
- Record Levi's pay (before deduction, amount kept for the family) from the Reconciliation screen.
- Late receipts for a closed month now count in the current month. Levi can no longer void a parent-approved obligation on his own.
- 89 new database tests (363 total), 2 API tests, browser run-through.

## Phase 3 (2026-12-16)
- Receipt capture: iPhone camera, photo and PDF upload (several files can be pages of one receipt), and entry without a receipt.
- Captures are kept on the phone first and uploaded with retries, so a dropped connection loses nothing and never duplicates.
- Private storage with exact-duplicate protection (file fingerprint), size and type taken from storage, never from the phone.
- Inbox: waiting to be read, being read, ready to confirm, needs a check, possible duplicate, could not be read, waiting for a parent, rejected, done, set aside. Nothing is ever deleted.
- Free reading on the device: Tesseract OCR (served by the app itself) with lighting clean-up, and PDF text extraction. Rules for stores, dates, items, subtotal, tax, tip, fees, discounts, total, card last 4 and receipt number.
- Arithmetic checks, possible-duplicate detection (including matching a receipt to an expense typed in earlier), store-to-category learning.
- Review screen with the photo beside what was read; tip added on the slip; split by item, equally or by amounts, in any combination.
- Activity list with correct/void, and parent approval (one at a time or selected together). Setup for cards, nicknames, friends, store rules and storage use.
- 92 new database tests (274 total), 11 new API tests with real storage, receipt-rule tests, and a browser run-through of the whole flow.

## Phase 2 (2026-12-16)
- Core financial engine in Postgres: categories and coverage defaults, payment accounts with nicknames, friends, expenses with allocation lines (refunds, corrections, voids), approvals, family and friend balances, income with family deduction, savings goals and investments, effective-dated savings rate, planned spending funds, monthly budget and weekly allowance, month-end choices, optional cash/debit balances.
- Penny-exact split helpers (equal, percentage, receipt with tax/tip/fees/discount).
- 153 new accounting tests (182 database tests in total).

## Phase 1 (complete 2026-12-16)
- Live at https://levis-ledger.vercel.app. Gmail SMTP sends codes from levisledger@gmail.com. Jeff and Valerie are parent members.
- Accept 8-digit codes (#2). The PWA updates itself on reopen (#3).
- React/TypeScript PWA shell: email-code sign-in, five tabs, persistent light/dark toggle, Home Screen icons.
- Database foundation: members and roles, family settings, age-18 rule, append-only audit log, private receipt storage.
- 42 automated tests (29 database, 13 app/API). CI on GitHub Actions.

## Phase 0 (2026-12-16)
- Master Specification saved. Architecture, financial model, backup plan and decision log written and approved.

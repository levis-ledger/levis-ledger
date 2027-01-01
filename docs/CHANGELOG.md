# Changelog

## Phase 7 (2026-12-17, in progress)
- Cash already paid back (D-016, FINANCIAL_MODEL §19): in Reconciliation, parents can record cash given to Levi before the settlement for specific purchases (all or part). It comes off "Parents owe Levi" right away, is settled together with the purchase, and can't be paid twice. Levi is notified and sees the list. The monthly PDF lists it. Migration `paybacks` (additive). New database tests in `010_paybacks.test.sql`.
- Fix: tax lines missed on a real receipt (2027-01-01). A stray mark read after a price no longer hides it, and a tax read without its decimal point ("$378" for $3.78) is used only when it makes the receipt add up to the printed total exactly. When amounts don't add up, the review screen now says how much was not read and whether tax is the likely gap. No database change.
- Fix: date and total missed on a clear but tilted receipt photo (2027-01-01). Two causes: the date rule needed a space after the comma ("December 23,2026" was read but not recognized), and sloping text lines made the reader lose the bottom of the receipt. Photos are now straightened before reading, including slopes that grow down the page; level photos are left as they were. Receipts waiting for a check have a "Read the photo again" button. No database change.
- Correct now opens with what was saved: how it was paid, each part's category, who bears it, friend, fund, amount and notes, plus each part's receipt items (so "By item" shows the earlier choices). It used to open with the defaults, so a parent checking Levi's split saw the wrong choices. Removing a person moves their items back to the first person.
- Approval queue shows item allocations (D-014): parents get their own "Waiting for your approval" box in Activity. Each expense lists its parts with who bears it first, and under each part the receipt items given to it, so parents can check the split before approving. Migration `line_items` (additive: one optional column; `post_expense` also saves the item lists). 12 new database tests (515 total) in `008_line_items.test.sql`.
- Fix: receipt reading never worked on the live site. The site's security header blocked the reader (it started from a blob: address and compiled WebAssembly, both refused), and the resulting error had no message, so the app crashed while recording it and silently went back to "Read it now". The reader now loads straight from the site, the header allows WebAssembly only ('wasm-unsafe-eval', not general eval), any reading error is shown right under the button, and an error that can't be saved is shown instead of hidden. Local tests now serve the app with the live header.
- Fix: receipt reading stalled on iPhone at "Preparing the photo". Photos are now opened with the phone's ordinary image decoder instead of createImageBitmap, and the button shows two more steps ("Cleaning up the photo", "Loading the reader").
- Receipt reading shows its progress on the button ("Getting the photo", "Loading the reader 40%", "Reading 70%"), names the step and any reader error if it stops, and uses smaller images (2000 px) to save iPhone memory. Diagnosing readings that stall on Jeff's iPhone.
- Fix: "Read it now" did nothing when an earlier reading had stalled (for example the app was closed mid-read): the receipt stayed "Being read" for 10 minutes and the button was silently refused. Tapping it now always starts a fresh reading. Every reading step also has a time limit, so a stall ends with "could not be read" and a reason instead of hanging, and Home retries stalled readings after 10 minutes.
- 1/3rd Monthly Savings (D-013, FINANCIAL_MODEL §16): a third of each month's budget is set aside when the budget is entered. Home shows it next to Available; the Savings tab shows it with a Move button (to Available, a planned fund, long-term savings or an investment). Levi decides; no parent approval. A month can't be closed until it's empty. Migration `monthly_hold` (additive).
- 41 new database tests (504 total) in `007_monthly_hold.test.sql`; older rule tests run with the hold off. 1 new API test (84 app/API total).
- Fix: four settings switches failed on the live server ("UPDATE requires a WHERE clause"): Levi's reminder choices, keeping parents' access after 18, which expenses need approval, and whether investments count. Supabase refuses updates without a WHERE clause for app requests; the database tests run without that guard, so they missed it. Migration `settings_fix` adds the clause; nothing else changes.
- Setup › Getting started: starting amounts owed between Levi and his parents (Levi's wait for a parent), starting amounts friends owe, whether investments count toward the savings target (parents set it), and the turning-18 date with Levi's "keep Mom and Dad's access" button.
- Cards: the list shows each card's type, the type must be chosen (it used to default to Levi's debit card), and a nickname can be pointed at a different card.
- 7 new API tests (83 app/API total) covering onboarding and every settings switch through the real API. 463 database tests unchanged.

## Phase 6 (2026-12-17)
- Email receipts: forward to levisledger@gmail.com; a Google Apps Script brings PDFs, pictures, or the email itself into the inbox every 15 minutes. Only family senders; duplicates caught; outages retried.
- Notifications: in-app list with unread count, phone and Mac push (standard Web Push, no paid service), reminders and event messages (D-012), "send me a test", Levi's reminder choices.
- Monitoring: daily health and integrity checks, alerts (warning/critical, no repeats), hourly watchdog emails, Supabase and Google watching each other. Setup › System health shows it all.
- Backups: weekly verified snapshot and receipt copies to Google Drive, monthly export, manifest with checksums, restore script with proof of matching books.
- 79 new database tests (463 total), 20 new app/API tests (76 total), including simulated outages, a corrupted Drive copy, an unreachable database, and a full wipe-and-restore.

## Phase 5 (2026-12-17)
- Home dashboard for Levi: available this month, this week's amount, owed each way, savings toward the target, receipts to process, recent activity. Parents also see what waits for their approval and the current settlement.
- Savings tab: set the monthly budget (including a partial first month), close a month (choose savings or funds; the rest carries), planned funds (create, set aside, release, move, close), savings goals and investments (add, take out, move), change the savings percentage. Parents can view; only Levi changes them.
- Add tab: income (job pay, gift, other) and "a friend paid me back" (or let them off), with who still owes Levi.
- Charts and reports: the five approved charts (3/6/12/24 months, tap for numbers, table view), monthly PDF report with receipts attached, CSV spreadsheets and JSON export (one month or everything).
- Theme also colors the phone status bar; install instructions for iPhone and Mac in Setup; wider layout on Mac.
- 21 new database tests (384 total), 14 new app tests and 3 API tests, browser run-through on iPhone and Mac sizes in light and dark.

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

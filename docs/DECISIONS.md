# Decisions log

Newest first.

## D-016 (2027-01-01, requested by Jeff): Record cash already paid back to Levi
- Jeff: "some situations where parents owe levi some money, we may pay him in cash prior to the reconciliation period. We need a place where the parents can record that we already reimbursed that amount."
- Reconciliation has a "Paid Levi back in cash" box for parents: tick what was paid for, check the amount and date, save. That amount drops out of "Parents owe Levi" and out of the next settlement. Rules: `FINANCIAL_MODEL.md` §19.
- Choices made: tied to specific purchases rather than a loose lump sum, so nobody has to remember later what the cash was for; parents only; Levi is notified and confirms it at settlement; can't exceed what is owed; removable with a reason, never edited.

## D-015 (2026-12-19, requested by Jeff): Today's spending amount on the budget
- Jeff: "Monthly budget should show a per day available balance so Levi can see at a glance how much he has available to spend for the current day."
- Home and the Savings tab now show "Today you can spend": the month's remaining budget at the start of today divided by the days left (today included), minus anything already spent today. If today's spending passes it, the amount over is shown separately, never as a negative allowance. Rules: `FINANCIAL_MODEL.md` §18.
- Jeff also asked what a week is. Answer recorded in §18.7: the weekly figure is a rolling 7 days from today, not Monday to Sunday.
- Display only: no stored data or other rule changes. `budget_status` gains four columns (`daily_allowance`, `spent_today`, `today_left`, `today_over`).

## D-014 (2026-12-19, requested by Jeff): Parents see item allocations when approving
- Jeff: "In the waiting for approval section the parents need to see what items were allocated to whom in order to ensure that the items were allocated to the proper bearer."
- When a receipt is split "By item", each part now keeps the list of receipt items given to it (and "All one" keeps the whole list). Parents see these under each part in a separate "Waiting for your approval" box, with who bears it shown first and the parents' share marked.
- Display only: the items never change an amount, balance, approval or budget rule. Older expenses, manual entries and Equal/Amounts splits have no item list; the box says so and links the receipt. Rules: `FINANCIAL_MODEL.md` §17.

## D-013 (2026-12-17, requested by Jeff): 1/3rd Monthly Savings
- One third of each month's budget is held aside the moment the budget is entered and shown on Home and in the Savings tab as "1/3rd Monthly Savings". Levi moves it, whenever he likes and without parent approval, to Available, a planned fund, long-term savings or an investment (Jeff: "he is responsible enough to manage his own funds"). Rules: `FINANCIAL_MODEL.md` §16.
- Choices made to keep it simple and safe: only the monthly budget is held (not gifts or carryforward); a month can't be closed until the hold is empty; moves into savings or investments count toward the 33% target; nothing moves automatically.

## D-012 (2026-12-17, for Jeff's skim): Phase 6 operations choices
- **Email intake** accepts only emails sent from a family member's login address; the receipt belongs to whoever forwarded it. Each PDF or picture attachment is its own receipt; an email without one is saved as a PDF of the email (pictures, links and scripts stripped first). Limit 60 a day. Emails are labelled, never deleted.
- **Notifications:** Levi weekly (Sunday by default, his choice) if receipts wait, month end (3 days before, his choice), parent corrections, rejections, approvals (one a day), settlement steps, budget at 75/90/100 %. Parents: one approval reminder on the 1st, settlement steps, system problems. No pushes 9 PM–8 AM Eastern. Everything also shows in the app.
- **System alerts** go to every parent's phone until an alert contact is set (planned: Jeff), and by email to ALERT_EMAIL from levisledger@gmail.com.
- **Backups are kept forever** instead of the spec's 8 weekly / 24 monthly, because they're tiny and no-deletion is the standing rule. Revisit at 70 % Drive use.
- **Receipt copies in Drive double as the D-006 archive.** Removing originals from Supabase is still not built and stays off until Jeff approves.
- **Optional Mac AI worker (D-005) is not part of this phase.** Free OCR and manual review cover everything; it can be added later if real receipts need it.
- Connection keys are made in the app by a parent and pasted into the Apps Script by Jeff; no key passes through chat. The pg_cron key lives only in Supabase Vault; the push key pair is created by the server and never leaves it.


## D-011 (2026-12-17, for Jeff's skim): Phase 5 reporting choices
- Charts and the monthly report include items waiting for approval (labelled) and leave out rejected and voided ones (FINANCIAL_MODEL §15).
- The monthly PDF is made on the phone or Mac with the free pdf-lib library (MIT licence), loaded only when a report is made. No server, no paid service. Receipts are included inside the PDF.
- Charts are drawn by the app itself (no chart library); every chart has a "Show as table" view.
- At month end, money Levi doesn't put in savings or a fund carries forward automatically, so nothing disappears.
- Reports open from the header and from the Home screen rather than a sixth tab, to keep the five tabs the spec suggests.
## D-010 (2026-12-17, for Jeff's review): Phase 4 reconciliation rules
Details in `FINANCIAL_MODEL.md` §14. Most important: a settlement settles each obligation exactly once and is never edited; later corrections flow into the next settlement as reversals; any change clears both confirmations; a settlement can't be confirmed while items wait for approval or a pay deduction is unapplied; **Levi can no longer void a parent-approved obligation on his own** (he corrects it and a parent re-approves); late receipts in a closed month count in the current month. Any rule can be changed later.

2026-12-17: Jeff approved all D-009 rules ("all fine").

## D-009 (2026-12-16, approved by Jeff 2026-12-17): Phase 2 detailed money rules
The financial engine settles the details the spec left open (corrections, refunds, who approves, month-end, deficits, partial month, savings counting). They are listed in plain language in `FINANCIAL_MODEL.md` §12. Most important: a parent entering an expense approves it, a deficit always carries into next month, and investments don't count toward the 33% until the family decides at onboarding. Any rule can be changed later.

2026-12-16: Jeff approved the full Phase 0 plan and the financial model as proposed ("OK with the rest of the plan").

## D-008 (2026-12-16): Gmail SMTP deferred
Jeff chose to skip the levisledger@gmail.com 2-Step Verification / app password for now. Phase 1 uses Supabase's built-in test mailer, which only delivers to Supabase org team members and is heavily rate-limited. **Custom SMTP is required before Levi or Valerie can sign in** (Phase 7 onboarding at the latest).

"Proposed" items need Jeff's approval before they are treated as final.

## D-007 (APPROVED by Jeff, 2026-12-16): Login stays light for Levi and Valerie
- No passwords and no authenticator apps for family members. Sign-in is an emailed 8-digit code (Supabase Auth email OTP), invite-only.
- After one sign-in, a device stays signed in (Supabase refresh sessions don't expire by default). A new code is needed only after signing out, on a new device, if a parent or Jeff revokes the session, or at the age-18 transition.
- On iPhone the app is added to the Home Screen. Home Screen web apps keep their sign-in, unlike plain Safari tabs, which can lose stored data after about 7 days unused. Re-verify on a real iPhone in Phase 1.
- The only 2-Step Verification in the whole system is a one-time setup on levisledger@gmail.com by Jeff, so that Gmail can send the codes. Levi and Valerie never see it.
- Optional later: passkeys (Face ID / Touch ID) if code emails prove annoying. Not in scope for Phase 1.

## D-006 (APPROVED by Jeff, 2026-12-16): Archive old receipt originals to Google Drive
Jeff asked for Drive-based archiving of older receipts. Design: `BACKUP_AND_RECOVERY.md` §3. Key safeguards: only completed reconciliation periods are archived, checksums are verified, thumbnails and data stay in Supabase, nothing is ever shared by link, and Supabase originals are removed **only after Jeff approves removal and a second offline copy exists**.

## D-005 (APPROVED by Jeff, 2026-12-16): Receipt AI is optional and runs only on Jeff's Mac
Jeff: AI reading "may be necessary to help decipher things... should not take much usage. Allow." It is still used only for receipts the free OCR and rules can't handle.

Tier-3 AI runs only through a local worker on Jeff's Mac, using `claude -p` (signed in with Jeff's Claude plan) or Codex CLI (ChatGPT sign-in). There are no API keys and no browser automation. As of 2026-12, Anthropic states that `claude -p` signed in with a plan draws from subscription limits. Terms have changed during 2026, so this is re-verified before the worker is enabled in Phase 6. The app is fully usable without it (spec §15).

## D-004 (APPROVED by Jeff, 2026-12-16): Scheduling lives in Supabase pg_cron and Google Apps Script, not Vercel
Vercel Hobby cron runs at most once a day, which is too slow for 15–30 minute Gmail intake. Apps Script (in levisledger@gmail.com) handles Gmail intake, backups to Drive, and the external watchdog. `pg_cron` handles in-database jobs.

## D-003 (APPROVED by Jeff, 2026-12-16): Static React PWA on Vercel Hobby; money logic in Postgres
All financial rules are enforced by Postgres functions, constraints and row-level security. The front end has no authority over money. Cloudflare Pages is the fallback host.

## D-002 (2026-12-16): Repository
Private repository `levis-ledger/levis-ledger`, under a GitHub account separate from Jeff's personal repositories.

## D-001 (APPROVED by Jeff, 2026-12-16): Supabase project is `gvtvitcckqupzvgztjua`
**Amends spec §2 and §34.** Production project: "levis-ledger", ref `gvtvitcckqupzvgztjua`, URL `https://gvtvitcckqupzvgztjua.supabase.co`, org "levis_ledger", West US (us-west-2), free plan. Verify this exact ref before every remote operation.
- The spec's publishable key belongs to the other project and must **not** be used. This project's own publishable key is used instead.
- `znuzneesadxlzxtbyroo` (named in the spec, owned by Levi's Supabase account) is **not used** by this app and must not be modified.
- Ownership: the project can be transferred to Levi's account later with Supabase project transfer (relevant at the age-18 transition).

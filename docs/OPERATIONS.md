# Operations (Phase 6)

How the app runs itself: email receipts, reminders and phone notifications, health checks, alerts and backups.
Spec §14, §22, §23, §24. Decisions: D-012. Everything here is free: Supabase free plan (pg_cron, pg_net, Edge
Functions), Google Apps Script and Drive in levisledger@gmail.com, and the browsers' own push services.

## 1. Moving parts

| Job | Where it runs | How often | What it does |
|---|---|---|---|
| Email intake | Apps Script `intake()` | every 15 min | Forwarded receipts in levisledger@gmail.com become inbox receipts. Also copies a few new receipt files to Drive |
| Watchdog | Apps Script `watchdog()` | hourly | Checks the app website and the database; emails ALERT_EMAIL about open alerts (once a day per alert) and about outages the database can't report itself |
| Weekly backup | Apps Script `backupWeekly()` | Sundays ~3 AM | Full database snapshot to Drive, read back and checksum-verified, plus every receipt file not yet copied, plus a manifest. Retries hourly up to 3 times |
| Monthly export | Apps Script `exportMonthly()` | 1st, ~4 AM | Dated snapshot in `LevisLedger/exports/` |
| Reminders | pg_cron `ledger-reminders` | hourly (:05) | Weekly receipts (Levi's day), month end (N days before), budget 75/90/100 %, parents' monthly approval reminder on the 1st. 9 AM–8 PM Eastern only, never repeated |
| Daily checks | pg_cron `ledger-daily-checks` | 11:15 UTC (~6–7 AM ET) | Storage 70/85/95 %, expenses add up, every receipt file present with its size, settlements add up, Gmail job and backup not stale, push failures |
| Push delivery | pg_cron `ledger-push` → Edge Function `push` | every 10 min | Sends pending notifications to each person's devices (8 AM–9 PM ET). Gone devices are switched off; others retry with backoff (4 tries) |
| Tidy | pg_cron `ledger-tidy` | weekly | Deletes pg_cron run logs older than 14 days and successful job records older than 400 days. Never touches family data |

Event notifications come from database triggers right away (sent on the next push run): parent correction, rejection,
approval (one a day), settlement started / your turn to confirm / completed. Parents are **not** told about each expense.

Every notification is also in the app (header › Notifications). A failed push loses nothing.

## 2. Who watches whom
- Apps Script watches Supabase (hourly): database unreachable or paused → email on the 2nd hour in a row with the restore link, then daily; "back to normal" when it recovers. Daily checks not run for 26 h → email (pg_cron stopped).
- Supabase watches Apps Script (daily): no Gmail run for 2 hours → alert (push to the alert parent, shown in Setup › System health, emailed by the watchdog once it runs again). Backup older than 8 days → alert.
- If both Google and Supabase are down at once, nothing can report it. Jeff would notice the app not loading.

Alert levels: transient failures are retried quietly; 3 failures in a row of a job become a **warning**; integrity
problems, a Drive copy that doesn't match, or a failed backup check are **critical** at once. Routine success is silent.

## 3. Set up the Google Apps Script (Jeff, once, about 10 minutes)
1. In the app: Setup › System health › **Create connection key**. Copy it. Do not paste it into chat or email.
2. Sign in to Google as **levisledger@gmail.com**, open https://script.google.com, **New project**, name it "Levi's Ledger".
3. Replace the editor's contents with `apps-script/Code.js` from the repository. Save.
4. Project Settings (gear) › Script properties › add:
   - `LEDGER_FUNCTIONS_URL` = `https://gvtvitcckqupzvgztjua.supabase.co/functions/v1`
   - `LEDGER_KEY` = the key from step 1
   - `ALERT_EMAIL` = Jeff's email address
5. Back in the editor, choose `setup` in the function menu and press **Run**. Google asks for permission (Gmail, Drive, send email, external requests, triggers). The screen says "Google hasn't verified this app": choose Advanced › Go to Levi's Ledger. This is normal for a private script.
6. A "Google jobs are set up" email arrives. Setup › System health shows "Email receipts last checked" within 15 minutes.

To change anything later, edit the script properties; run `setup` again only if the triggers were removed.

## 4. Email receipts (for the family)
Forward the receipt email to **levisledger@gmail.com** from your own login email address. PDF and picture attachments
each become a receipt; an email with no attachment is saved as a PDF of the email. It appears in the inbox in about 15
minutes, owned by whoever forwarded it. Emails from anyone else are labelled "Not from family" and ignored. Emails are
never deleted; labels under "Levis Ledger/" show what happened. Limit: 60 email receipts a day.

## 5. Phone notifications
Setup › Notifications › **Turn on notifications** on each device. iPhone: only in the Home Screen app, iOS 16.4 or
later. "Send me a test" checks the device. Levi chooses his weekly reminder day and how many days before month end.

## 6. Deploying a change to this phase
1. Migration through the Supabase connector (verify ref `gvtvitcckqupzvgztjua`).
2. Edge Functions `ops` and `push` with JWT verification **off** (they check their own callers). `_shared/` files go with both.
3. Once: `insert into ops.config values ('functions_url', 'https://gvtvitcckqupzvgztjua.supabase.co/functions/v1');` so pg_cron can reach `push`.
4. Optional: `update public.family_settings set ops_alert_member = '<Jeff's user id>';` so only Jeff gets system alerts on his phone.

## 7. Runbook: common alerts
| Alert | What to do |
|---|---|
| Database not answering | Open the Supabase dashboard link in the email; if paused, press Restore. Nothing is lost |
| Email receipts not being picked up | Open the Apps Script in levisledger@gmail.com › Executions; re-run `setup` if triggers are gone; check the key is current |
| "keeps failing" (job) | Same as above; the email shows the last error |
| Receipt file missing or changed | Restore that file from `LevisLedger/receipt-archive/` (see BACKUP_AND_RECOVERY §4). Don't settle until fixed |
| Expenses don't add up / settlements don't add up | Stop settling. Ask Claude to investigate with the audit log |
| Drive copy didn't match | Usually a download glitch; the copy was refused and is retried. If it repeats, check Drive storage |
| Storage 70/85/95 % | Plan the Drive archive removal step (needs Jeff's approval, D-006) |
| Backup overdue | Run `backupWeekly` by hand from the Apps Script editor and read the error |

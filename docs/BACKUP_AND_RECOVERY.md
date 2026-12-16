# Backup, archive and recovery (Phase 0 plan; implemented in Phase 6)

Status: **proposed**. Everything here runs from Google Apps Script in levisledger@gmail.com and Supabase Edge Functions. No new paid services.

## 1. Destinations and capacity
- Google Drive of levisledger@gmail.com: 15 GB **shared with that Gmail inbox and Google Photos**. Folders: `/LevisLedger/backups/`, `/LevisLedger/exports/`, `/LevisLedger/receipt-archive/`.
- Drive usage is checked daily, with warnings at 70/85/95% (same as Supabase).
- Drive folders are **never shared by link**. Only the levisledger account can see them.

## 2. Weekly backup and monthly export (spec §24)
- Weekly: database export (schema and all app data, no secrets), plus *new* receipt files since the last run (incremental), plus a manifest with SHA-256 checksums. The job is verified complete before being marked successful.
- Monthly: a CSV/JSON export (spec §21).
- Retention: keep 8 weekly and 24 monthly database backups. Receipt file copies are never pruned.
- Restore is tested to a disposable environment (Phase 6 gate). Production is never overwritten for a test.

## 3. Receipt archive to Drive (decision D-006)
Goal: keep Supabase's 1 GB for recent evidence and move old originals to Drive without losing anything.

**Which receipts are eligible (all must be true):**
1. Its transaction is in a **completed** reconciliation period (nothing open, disputed or awaiting approval).
2. It is older than 12 months, **or** Supabase storage is above 70% (then oldest-eligible first until below 60%).

**Steps (monthly job, idempotent, safe to re-run):**
1. Copy the original to `/receipt-archive/YYYY/MM/` in Drive.
2. Read it back and compare its SHA-256 with the stored checksum. On a mismatch, stop and alert Jeff.
3. Record the Drive file ID, checksum and archive time on the receipt row, plus an audit entry.
4. Keep a small thumbnail (about 20 KB) and all extracted data in Supabase, so the app still shows the receipt and every number.
5. Only then remove the original from Supabase Storage. **This removal step is OFF until Jeff explicitly approves it** (Jeff's standing rule: no deletion without approval). Until then the job copies and verifies only.

**Viewing an archived receipt:** the app asks a Supabase Edge Function, which calls an Apps Script endpoint (secret token, levisledger account only). That endpoint returns the file to the signed-in family member for that one request. Drive links are never shared or made public.

**Second copy (important):** after removal from Supabase, Drive would hold the only copy of an old original. Weekly backups live in the same Drive, so one account problem (lockout, accidental deletion) could lose both. Mitigation: the monthly job also produces a downloadable archive bundle, and Jeff (or Levi) copies it to a Mac or an external drive a few times a year. The watchdog reminds when that copy is more than 90 days old. Removal from Supabase is enabled only after a second copy exists.

## 4. Recovery runbook
Written in Phase 6 after the first successful restore test. It will cover restoring the database, re-linking receipt files from backup or archive, re-entering secrets, redeploying, and verifying ledger balances against the last backup's checksums.

# Backup, archive and recovery (built in Phase 6)

Status: **built and tested locally** (Phase 6); goes live when the Apps Script is set up (`OPERATIONS.md` §3). Everything here runs from Google Apps Script in levisledger@gmail.com and Supabase Edge Functions. No new paid services.

## 1. Destinations and capacity
- Google Drive of levisledger@gmail.com: 15 GB **shared with that Gmail inbox and Google Photos**. Folders: `/LevisLedger/backups/`, `/LevisLedger/exports/`, `/LevisLedger/receipt-archive/`.
- Drive usage is checked daily, with warnings at 70/85/95% (same as Supabase).
- Drive folders are **never shared by link**. Only the levisledger account can see them.

## 2. Weekly backup and monthly export (spec §24)
- Weekly: database export (schema and all app data, no secrets), plus *new* receipt files since the last run (incremental), plus a manifest with SHA-256 checksums. The job is verified complete before being marked successful.
- Monthly: a CSV/JSON export (spec §21).
- Retention: **everything is kept** for now (D-012). A snapshot is small (well under 1 MB a year of family data), and Jeff's rule is no deletion. Revisit if Drive passes 70 %. Receipt file copies are never pruned.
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

## 2a. As built (Phase 6)
- Snapshot (`ops_backup_snapshot`): every app table, the Drive-copy list and the email-intake log, member emails (no sessions, no passwords), migration versions, row counts, an MD5 per table and the balances (family, friends, funds, savings) at backup time. **Not included:** the Apps Script key and cron key (fingerprints only exist anyway), the push key pair, job history and alerts. Those are recreated.
- Apps Script saves it, reads it back from Drive and compares SHA-256 before reporting success; a mismatch is a critical alert.
- Receipt files: copied incrementally (every 15-minute run copies a few; the weekly run copies the rest), read back from Drive and checked against the fingerprint stored at capture. Path `LevisLedger/receipt-archive/YYYY/MM/<file id>.<ext>`. These copies are the D-006 archive; **removal from Supabase is not built** and stays off.
- Manifest next to each weekly backup: file name, size, SHA-256, row counts, table MD5s, balances, files copied.

## 4. Recovery runbook
Tested end to end on the local stack (`tests/operations.test.ts`, last case): wipe, restore, put back a lost receipt file, and every table checksum and balance matched.
1. **Code and schema:** the repository has every migration. On a new Supabase project apply them in order (`supabase/migrations/`), deploy the Edge Functions (`OPERATIONS.md` §6), set Auth settings (`SECURITY.md`).
2. **People:** the snapshot's `users` list has each member's id and email. The restore recreates them with the same ids, so ownership links stay. Everyone signs in again with an email code.
3. **Data:** download the newest `ledger-backup-*.json` from Drive, then `node scripts/restore-test.mjs <file> --files <folder of receipt-archive> --db <database url> --api <project url> --service-key <key>`. The script refuses anything but a database on this computer, on purpose: for a real disaster restore, a person removes that guard deliberately, after a fresh backup of whatever is there.
4. **Proof:** the script recomputes the snapshot and compares every table's checksum and the balances, and lists any receipt file it could not put back. `ok: true` means the books match the backup exactly.
5. **Reconnect:** create a new Apps Script key in the app and paste it into the script properties; phones turn notifications on again (the push key pair is new).
6. **Production is never overwritten for a test.** Practice restores go to the local stack or a disposable project.

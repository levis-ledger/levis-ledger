# Architecture (Phase 0 proposal)

Status: **proposed**, pending Jeff's approval of the open decisions in `DECISIONS.md`.
Authoritative requirements: `docs/PRODUCT_REQUIREMENTS.md` (Master Specification v2.0).
Free-tier facts verified 2026-12-16 (sources at the bottom). Re-verified 2026-12-17 for Phase 7: Supabase Free still 500 MB database, 1 GB files, 5 GB egress, 500,000 function calls, pause after a week without database activity (restorable for a year), no automatic backups; Vercel Hobby still free with 100 GB transfer and 1,000,000 requests a month, usage pauses rather than bills. Nothing here needs a paid plan.

## 1. Design principles

1. **The database is the accountant.** Every money rule lives in Postgres (constraints, functions, row-level security). The browser and any AI only *propose*; Postgres validates and records. This puts financial correctness in one tested place.
2. **Fewest moving parts.** One database/storage/auth provider (Supabase), one static web host, one Google account for mail and backups, one free scheduler inside Google. No servers to babysit.
3. **Nothing critical depends on AI or Jeff's Mac.** Manual entry and manual review always work.
4. **Fail loud, succeed silent.** Routine success is logged and never notified. Only failures that need a human reach Jeff.

## 2. Components

| Concern | Choice | Why | Free-tier limit that matters |
|---|---|---|---|
| Web app (PWA) | React + TypeScript, built with Vite into static files | Static files are cheap and reliable to host and have no server code to maintain | — |
| Hosting | **Vercel Hobby** (fallback: Cloudflare Pages) | Free HTTPS, deploys from GitHub. A private family app is personal, non-commercial use | 100 GB transfer/mo. Hobby cron is **once a day only**, so it is not used for scheduling |
| Database, auth, file storage, server functions | **Supabase free** (existing dedicated project) | Already provisioned. Provides Postgres, row-level security, invite-only email-code login, private storage, Edge Functions and `pg_cron` | 500 MB database, **1 GB file storage**, 5 GB egress, 500k function calls. **Pauses after 7 days without activity** |
| Login codes and alert email | Supabase Auth custom SMTP through **levisledger@gmail.com** (Gmail app password) | Supabase's built-in mailer is rate-limited and meant only for testing. Gmail SMTP is free | About 500 messages a day. Needs 2-Step Verification on that Gmail account |
| Email receipt intake | **Google Apps Script** in levisledger@gmail.com, on a 15-minute trigger | Free, runs in Google's cloud (not on a home computer), uses Google's own consent screen. Jeff's personal inbox is never touched | Apps Script daily quotas (ample for a family) |
| Scheduler | `pg_cron` inside Supabase for in-database jobs (reminders, integrity checks, quota checks). Apps Script triggers for Gmail, backups and the external watchdog | Both free and both cloud-hosted | — |
| Backups | Apps Script pulls a signed export from an Edge Function and writes it to **Google Drive of levisledger@gmail.com** | Off-Supabase and free. Never stored in GitHub | 15 GB shared Google storage |
| Independent watchdog | Apps Script checks the app's health endpoint and the last-success times of every job, and emails Jeff if anything is stale. Supabase checks the Apps Script heartbeat in return | Two independent clouds watch each other | If both are down at once, nothing can report it (documented) |
| Push notifications | Standard Web Push (VAPID keys held server-side), sent from an Edge Function | Free. Works on iPhone (iOS 16.4+) when the app is added to the Home Screen | — |
| Receipt reading, tier 1 | Tesseract OCR in the browser, plus PDF text extraction (pdf.js) and email text/HTML parsing | Free, private, and runs on Levi's phone | Mediocre on crumpled thermal receipts, which tiers 2 and 3 and human review cover |
| Receipt reading, tier 2 | Deterministic rules: known merchant formats, category mappings, Levi's past corrections, arithmetic checks | Free and predictable | — |
| Receipt reading, tier 3 (optional) | Local worker on Jeff's Mac runs `claude -p` (Claude Code, signed in with Jeff's subscription) or Codex CLI (ChatGPT sign-in) for hard receipts only | Uses existing subscriptions. As of 2026-12, Anthropic says `claude -p` signed in with a plan draws from subscription limits | Subscription limits, and terms may change. **Optional by design** |
| Source control and CI | GitHub `levis-ledger/levis-ledger` (private). GitHub Actions runs tests on each change | Free personal account | Included Actions minutes. Keep the spending limit at $0 |

## 3. How a receipt flows

```
Levi snaps photo ─┐
Upload / PDF ─────┼─► Private storage (original kept) ─► Inbox item "received"
Email forward ────┘        (Apps Script every 15 min)          │
                                                               ▼
                                       Tier 1 OCR + Tier 2 rules (deterministic)
                                                               │
                                       confident? ── no ──► "needs review" ──► (optional) Mac AI worker proposes
                                                               │                         │
                                                              yes                        ▼
                                                               ▼            Postgres validates math/schema
                                         Levi reviews and confirms ◄─────────────────────┘
                                                               │
                                         Postgres posts ledger entries atomically
                                                               │
                                     parent funds involved? ── yes ──► Parent approval queue
```

AI never writes money records. It fills a "proposal" row. Only Levi's or a parent's confirmation, validated by Postgres functions, creates ledger entries.

## 4. Inactivity pausing (biggest free-tier risk)

Supabase pauses free projects after 7 days without activity. Mitigation:
- The Gmail intake job queries the project every 15 minutes as part of its real work. The daily integrity and health jobs do the same. This is genuine operational use, not artificial traffic.
- If the project does pause anyway, the watchdog emails Jeff with the one-click restore link. No data is lost while paused.
- This is documented in `OPERATIONS.md` (Phase 6). Re-verify Supabase's definition of "activity" before Phase 7.

## 5. Storage budget (1 GB) and Google Drive archive

- Phone photos are downsized and compressed in the browser (target about 250 KB, legibility checked) before upload.
- About 1 GB ÷ 250 KB is roughly 4,000 receipts. At about 50 receipts a month, that is around 6 years before the archive is needed. It is built in Phase 6 so it is ready, but expect it to stay idle for years.
- Warnings at 70, 85 and 95 percent.
- Older originals move to Google Drive (levisledger@gmail.com). Full design is in `BACKUP_AND_RECOVERY.md` §3 (decision D-006).

## 5a. Receipt reading as built (Phase 3)
- Tier 1 runs in the browser: the photo is cleaned up (lighting flattened, contrast stretched; `src/lib/imagePrep.ts`), then read by Tesseract (`public/ocr/`, copied from npm at build time, about 7 MB downloaded once per device). Text PDFs are read with pdf.js; scanned PDFs are rendered and OCR'd.
- Tier 2 rules: `src/lib/receiptParse.ts` (pure, unit-tested) plus store rules in `merchant_rules`.
- Reading happens while the app is open, one receipt at a time, with a 10-minute claim so two devices don't read the same receipt. Results go to `save_extraction`, which re-checks the arithmetic in Postgres.

## 5b. Operations as built (Phase 6)
See `OPERATIONS.md`. Apps Script talks only to the `ops` Edge Function with a connection key; pg_cron runs reminders and health checks inside Postgres and calls the `push` Edge Function through pg_net with a key kept in Vault. Web Push is implemented directly on WebCrypto (`supabase/functions/_shared/webpush.ts`), so there are no libraries to download at run time.

## 6. Development and testing environment

| Where | What is available | Use |
|---|---|---|
| Cloud dev container (Claude Code) | Node 22, Python 3.13, PostgreSQL 16 server binaries, Supabase CLI 3.6 (via npx). Docker CLI is present but no daemon is running | Unit tests, SQL tests against a local Postgres, builds |
| Jeff's MacBook (Apple Silicon) | Supabase CLI config, Node/npm, Bun, Deno, Codex, Ollama | Optional tier-3 AI worker. Not required for development |
| Supabase connector | Reaches the Levi's Ledger organization only | Migrations and read-only checks, with the project ref verified before every call |

Production runs Postgres 17 and the container has 16. The financial SQL will avoid version-specific features, and every migration is also tested on a disposable Supabase branch or local stack before production.

## Sources (verified 2026-12-16)
- Supabase pricing and free limits: https://supabase.com/pricing
- Supabase pausing: https://supabase.com/docs/guides/platform/free-project-pausing
- Vercel Hobby plan: https://vercel.com/docs/plans/hobby
- Vercel cron limits (Hobby is daily only): https://vercel.com/docs/cron-jobs/usage-and-pricing
- Claude plan usage with `claude -p`: https://support.claude.com/en/articles/15036540-use-the-claude-plan-usage-limits
- GitHub Actions billing: https://docs.github.com/en/billing/concepts/product-billing/github-actions

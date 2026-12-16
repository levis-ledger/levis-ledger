# Decisions log

Newest first. "Proposed" items need Jeff's approval before they are treated as final.

## D-005 (proposed, 2026-12-16): Receipt AI is optional and runs only on Jeff's Mac
Tier-3 AI runs only through a local worker on Jeff's Mac, using `claude -p` (signed in with Jeff's Claude plan) or Codex CLI (ChatGPT sign-in). There are no API keys and no browser automation. As of 2026-12, Anthropic states that `claude -p` signed in with a plan draws from subscription limits. Terms have changed during 2026, so this is re-verified before the worker is enabled in Phase 6. The app is fully usable without it (spec §15).

## D-004 (proposed, 2026-12-16): Scheduling lives in Supabase pg_cron and Google Apps Script, not Vercel
Vercel Hobby cron runs at most once a day, which is too slow for 15–30 minute Gmail intake. Apps Script (in levisledger@gmail.com) handles Gmail intake, backups to Drive, and the external watchdog. `pg_cron` handles in-database jobs.

## D-003 (proposed, 2026-12-16): Static React PWA on Vercel Hobby; money logic in Postgres
All financial rules are enforced by Postgres functions, constraints and row-level security. The front end has no authority over money. Cloudflare Pages is the fallback host.

## D-002 (2026-12-16): Repository
Private repository `levis-ledger/levis-ledger`, under a GitHub account separate from Jeff's personal repositories.

## D-001 (NEEDS JEFF, 2026-12-16): Which Supabase project
**Conflict.** Spec §2 and §34 name project ref `znuzneesadxlzxtbyroo` ("verify only" that ref). In the project thread, Jeff pointed to `gvtvitcckqupzvgztjua` as "the one I can access easily".
- `znuzneesadxlzxtbyroo`: named in the spec, in East US, owned by Levi's own Supabase account. Claude's Supabase connection cannot currently reach it.
- `gvtvitcckqupzvgztjua`: "levis-ledger" in org "levis_ledger", in West US. Reachable and verified empty and healthy (read-only, 2026-12-16).
No remote change is made to either project until Jeff confirms. Whichever is chosen, this entry and spec §2 values are treated as amended by this log. The spec file itself is kept verbatim.

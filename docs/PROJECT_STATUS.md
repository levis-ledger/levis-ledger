# Project status

**Phase:** 1 (foundation) in progress. Phase 0 complete and approved 2026-12-16.
**Last updated:** 2026-12-16

## Done
- Master Specification saved verbatim as `docs/PRODUCT_REQUIREMENTS.md` (sha256 `8f84f8ea…a3272eec3ba1a273c9f3`).
- Free-tier terms verified for Supabase, Vercel, Claude plan usage and GitHub Actions (see `ARCHITECTURE.md`).
- Architecture proposed (`ARCHITECTURE.md`). Financial model proposed (`FINANCIAL_MODEL.md`).
- Dev environment inspected. Supabase project `gvtvitcckqupzvgztjua` verified read-only (empty, healthy, free plan).

## Phase 1 progress
- Built and tested locally: sign-in, roles, audit, receipt storage, app shell (see `CHANGELOG.md`, `TESTING.md`).
- Next: merge, apply the migration to `gvtvitcckqupzvgztjua`, Jeff sets the dashboard auth settings, deploy to Vercel, test on a real iPhone.

## Deferred blockers
- Custom SMTP (levisledger@gmail.com app password, D-008): required before Levi or Valerie can sign in.

## Not needed until later
- Vercel Hobby account (Phase 1 end or Phase 5): sign up with the levis-ledger GitHub account.
- Apps Script consent in levisledger@gmail.com (Phase 6).
- Onboarding facts: login emails, card nickname mapping, age-18 date, opening balances (Phase 7, see `FINANCIAL_MODEL.md` §11).

## Risks
| Risk | Mitigation |
|---|---|
| Supabase pauses after 7 days idle | Real 15-minute intake and daily jobs keep it active. The watchdog alerts with a restore link |
| 1 GB file storage | Compress photos, warn at 70/85/95%, archive to Drive. Never delete silently |
| Free terms change (Supabase, Vercel, Claude plan use) | Re-verify before Phase 7. AI is optional |
| Gmail app password revoked or expired | Login codes fail visibly. The watchdog alerts Jeff |
| Free OCR accuracy on thermal receipts | Rules, human review, and the optional AI tier |

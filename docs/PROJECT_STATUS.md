# Project status

**Phase:** 0 (architecture and environment). Assessment complete; awaiting Jeff's decisions.
**Last updated:** 2026-12-16

## Done
- Master Specification saved verbatim as `docs/PRODUCT_REQUIREMENTS.md` (sha256 `8f84f8ea…a3272eec3ba1a273c9f3`).
- Free-tier terms verified for Supabase, Vercel, Claude plan usage and GitHub Actions (see `ARCHITECTURE.md`).
- Architecture proposed (`ARCHITECTURE.md`). Financial model proposed (`FINANCIAL_MODEL.md`).
- Dev environment inspected. Supabase project `gvtvitcckqupzvgztjua` verified read-only (empty, healthy, free plan).

## Blocking Phase 1
1. D-001: confirm which Supabase project (see `DECISIONS.md`).
2. Approve the architecture (D-003 to D-005) and the financial model.
3. levisledger@gmail.com: turn on 2-Step Verification and create a Gmail app password. Jeff enters it into Supabase Auth SMTP settings himself (never in chat).

## Not needed until later
- Vercel Hobby account (Phase 1 end or Phase 5): sign up with the levis-ledger GitHub account.
- Apps Script consent in levisledger@gmail.com (Phase 6).
- Mac AI worker decision (Phase 6).
- Onboarding facts: login emails, card nickname mapping, age-18 date, opening balances (Phase 7, see `FINANCIAL_MODEL.md` §11).

## Risks
| Risk | Mitigation |
|---|---|
| Supabase pauses after 7 days idle | Real 15-minute intake and daily jobs keep it active. The watchdog alerts with a restore link |
| 1 GB file storage | Compress photos, warn at 70/85/95%, archive to Drive. Never delete silently |
| Free terms change (Supabase, Vercel, Claude plan use) | Re-verify before Phase 7. AI is optional |
| Gmail app password revoked or expired | Login codes fail visibly. The watchdog alerts Jeff |
| Free OCR accuracy on thermal receipts | Rules, human review, and the optional AI tier |

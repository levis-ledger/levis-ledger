# Phase 0 findings (in progress)

Date: 2026-12-16. All checks read-only; nothing in existing systems was changed.

## Specification
- Not yet received. To be saved in `docs/spec/` unchanged once uploaded.

## Hosting / database
- Supabase: a new account was created under Levi's email for this app. It is separate from Jeff's account.
- Reason: Jeff's Supabase org is on the free plan and already has its 2 allowed active projects (Open_Brain, valerie-meal-planner).
- Free Supabase projects pause after about 7 days without activity. The design must keep the project active or tolerate pauses.
- Chosen project: `levis-ledger`, ID `gvtvitcckqupzvgztjua`, org `levis_ledger`, region us-west-2, free plan, Postgres 17. Verified empty and healthy (read-only check, 2026-12-16).
- A second, unused project (`znuzneesadxlzxtbyroo`) exists in another org. It is not used by this app.

## Source control
- GitHub: `levis-ledger/levis-ledger` (private). Separate from Jeff's personal repositories.

## Development machine
- Jeff's MacBook (macOS, Apple Silicon) already has Supabase tooling, Node, Bun, Deno and Codex installed.

## Open items
- Upload the Master Specification.
- Zero-cost architecture review against the spec.

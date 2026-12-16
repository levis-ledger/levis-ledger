# Levi's Ledger

A ledger and budget app for Levi.

## Where things live

- `docs/PRODUCT_REQUIREMENTS.md`: the **Master Specification**, verbatim. It is authoritative. Amendments go in `docs/DECISIONS.md`.
- `docs/PROJECT_STATUS.md`: the current phase, blockers and risks. Start here.
- `docs/ARCHITECTURE.md`: system design and verified free-tier limits.
- `docs/FINANCIAL_MODEL.md`: every money rule and formula, with worked checks.
- `docs/DECISIONS.md`: decision log.
- `CLAUDE.md` / `AGENTS.md`: rules for AI agents working here.

## Ground rules

- Zero added cost: free tiers only, no paid API usage.
- Do not touch unrelated infrastructure (Open Brain, Project Goose, valerie-meal-planner).
- Financial accuracy first: money is stored as integer cents, never floating point.
- Build incrementally, test thoroughly, document every change.

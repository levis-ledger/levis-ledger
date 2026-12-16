# Levi's Ledger

A ledger and budget app for Levi.

## Where things live

- `docs/spec/` holds the **Levi's Ledger Master Specification**. It is the authoritative requirements document. If code and spec disagree, the spec wins until it is formally changed.
- `docs/phase-0-findings.md` records the Phase 0 environment and infrastructure assessment.

## Ground rules

- Zero added cost: free tiers only, no paid API usage.
- Do not touch unrelated infrastructure (Open Brain, Project Goose, valerie-meal-planner).
- Financial accuracy first: money is stored as integer cents, never floating point.
- Build incrementally, test thoroughly, document every change.

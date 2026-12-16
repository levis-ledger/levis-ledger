# Instructions for AI agents (Claude Code, Codex)

1. `docs/PRODUCT_REQUIREMENTS.md` is authoritative. Read it before working. `docs/DECISIONS.md` records approved amendments.
2. Check `docs/PROJECT_STATUS.md` for the current phase and blockers. Update it at the end of every work session.
3. Money is integer cents. Financial rules live in Postgres and follow `docs/FINANCIAL_MODEL.md`. Change that document *before* changing rules, and get human review.
4. Before any remote Supabase operation, confirm the target project ref matches D-001 in `docs/DECISIONS.md`. Never touch other Supabase projects, Open Brain, Project Goose, or unrelated systems.
5. Zero added cost: no paid APIs, upgrades or overages. No secrets in chat, git, or client code. Use `.env` (gitignored) and server secret stores.
6. No destructive migration without explicit approval and a verified backup.
7. Owner (Jeff) is not technical: report in plain language.

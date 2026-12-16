# Changelog

## Phase 2 (2026-12-16)
- Core financial engine in Postgres: categories and coverage defaults, payment accounts with nicknames, friends, expenses with allocation lines (refunds, corrections, voids), approvals, family and friend balances, income with family deduction, savings goals and investments, effective-dated savings rate, planned spending funds, monthly budget and weekly allowance, month-end choices, optional cash/debit balances.
- Penny-exact split helpers (equal, percentage, receipt with tax/tip/fees/discount).
- 153 new accounting tests (182 database tests in total).

## Phase 1 (complete 2026-12-16)
- Live at https://levis-ledger.vercel.app. Gmail SMTP sends codes from levisledger@gmail.com. Jeff and Valerie are parent members.
- Accept 8-digit codes (#2). The PWA updates itself on reopen (#3).
- React/TypeScript PWA shell: email-code sign-in, five tabs, persistent light/dark toggle, Home Screen icons.
- Database foundation: members and roles, family settings, age-18 rule, append-only audit log, private receipt storage.
- 42 automated tests (29 database, 13 app/API). CI on GitHub Actions.

## Phase 0 (2026-12-16)
- Master Specification saved. Architecture, financial model, backup plan and decision log written and approved.

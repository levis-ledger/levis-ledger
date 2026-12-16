# Levi's Ledger — Master Product Requirements, Architecture and Implementation Specification

**Version:** 2.0 (consolidated implementation edition)  
**Date:** December 16, 2026  
**Owner / technical administrator:** Jeff Bynum  
**Primary user:** Levi Bynum, age 16  
**Parent users:** Jeff and Valerie, separate accounts  
**Development:** Claude Code; maintainable by Claude or ChatGPT  
**Additional recurring cost:** $0  
**Status:** Planning complete; begin Phase 0.  
**Goal:** Independent mobile-first financial application with autonomous operations and exception-based intervention.

## 1. Instructions to Claude Code

Read this entire document before implementation. Treat it as the authoritative consolidation of eight approved planning stages and subsequent infrastructure decisions. Do not ask the family to repeat requirements. Act as architect, developer, financial systems engineer, security engineer and QA lead. Verify current documentation, free-tier terms, quotas and supported integrations before choosing services. Present architecture, financial model, prerequisites and material risks; build in phases with tests and acceptance gates. Keep documentation current. Prioritize correctness, privacy, simplicity, reliability and minimal maintenance.

Non-negotiable: no paid APIs, additional recurring charges, automatic paid overages or upgrades; no bank/card/investment connections; no personal email inbox access; no public registration or public financial data; no autonomous money movement; no AI-authoritative calculations or approvals; no unsupported automation of consumer AI interfaces; no shared AI credentials; no secrets in chat, source control or client code; no modifications to Open Brain, Project Goose or unrelated systems. If a requirement cannot operate safely and reliably for free, document it and propose a fallback rather than silently removing it or incurring charges. Levi must not need Jeff's devices or accounts or any paid AI subscription.

## 2. Existing infrastructure

| Item | Value |
|---|---|
| Supabase project display name | `levi'ledger` |
| Project reference | `znuzneesadxlzxtbyroo` |
| Project URL | `https://znuzneesadxlzxtbyroo.supabase.co` |
| Publishable API key | `sb_publishable_xFi-s11giM_9r_3o9lW44w_H-f-ECDG` |
| Dedicated Gmail | `levisledger@gmail.com` |
| Suggested private repository and local directory | `levis-ledger` |

Use the existing dedicated Supabase project, not a new production project. Verify the exact project reference before each remote migration or administrative operation. Do not rename it without approval. The publishable key is client-safe only with correct RLS; it is not administrative authorization. Jeff supplies database password, server secrets, administrative tokens and Gmail authorization securely when needed, never via chat. Use environment variables, server secret stores, gitignore and a committed `.env.example` with placeholders. Never expose service-role credentials to browsers. Keep a private independent repository with migrations, tests, lockfiles, documentation and deployment configuration. Jeff completes interactive authorization. Do not connect personal mailboxes.

## 3. Product purpose

Levi gets home late and struggles to organize receipts and expenses. He wants to track spending, avoid overspending, track obligations in both directions, save, budget for purchases, understand available money, retain receipts, split shared meals and simplify monthly family reconciliation. Parents cover much of his spending, but he uses both debit and parent-paid credit cards. He primarily pays for gifts and other people's meals himself. This is a ledger and budgeting system, not a bank, payment processor, advisor or educational app. No unsolicited financial education, advice, gamification or motivational content. Minimize daily interactions: photograph now, review later.

## 4. Identity, devices and appearance

Application name: **Levi's Ledger**. Mobile-first responsive PWA for iPhone and Mac, independent HTTPS URL, home-screen icon/manifest, standalone mode where supported, camera capture, PDF/image uploads, push notifications. No App Store submission or paid Apple developer account. Evaluate Vercel Hobby or suitable free hosting; verify eligibility, scheduling and quotas. User-selectable persistent light/dark toggle. Clean accessible layout, large touch targets, meaningful labels and contrast; never rely solely on color. Recover from interrupted sessions; never claim saving succeeded before confirmation.

## 5. Authentication, roles and audit

Invite-only Supabase Auth, email one-time login codes, no public signup. Separate accounts for Levi, Jeff and Valerie. Expiring single-use codes, rate limits, secure sessions, trusted-device persistence, logout/revocation and recovery. Verify reliable free SMTP/email delivery (evaluate dedicated Gmail); default Supabase mail may be restricted. Obtain actual login emails securely at onboarding; receipt mailbox is not necessarily a login. If OTP cannot work reliably for free, propose alternatives for approval.

Levi controls budget, savings percentage, savings goals, funds; records and edits receipts, transactions, income, repayments, allocations, friends, optional balances; submits expenses, reviews corrections, confirms settlements and exports records. He cannot approve on behalf of parents or change parental coverage rules.

Jeff and Valerie have equal parental application permissions and full visibility of financial activity, including receipts, income, expenses, savings, investments, goals, funds, friends, balances and history. They review/approve/reject expenses, request or directly make corrections, control parental coverage, record income/payment, reconcile statements, confirm settlements and produce reports. Jeff's infrastructure administrator privileges are separate. Parents cannot independently alter Levi's budget or savings goals.

Approval scope configurable: initially every expense involving parental funds or parent-paid credit card requires approval; exclusively personal transactions without reimbursement are visible but not subject to approval. Either parent can approve individual expenses or batch approve after review. Support rejection, clarification, correction and reapproval after material edits; rejected expense stays in ledger until responsibility resolved. Both sides can correct with immutable audit history (actor, timestamp, old/new values, reason, related transaction/settlement, approval changes).

At age 18, enforce expiry of parental access server-side unless Levi explicitly renews it. Obtain transition date securely at onboarding; notify in advance; revoke or recheck existing sessions and storage access. Preserve history and independent Levi access; allow renewal, modification, discontinuation and documented technical ownership transfer. Explain that infrastructure administrators may retain technical access unless ownership is transferred; do not equate application revocation with eliminating administrator access.

## 6. Financial architecture

Use deterministic integer cents, constraints, atomic transactions, idempotency, unique keys and tested ledger-derived balances. Separate transaction amount, payment source, expense category, financial responsibility, receivables/payables, settlement, reserves and actual cash movement. Support multiple items/parties per receipt, refunds, reversals, returns, discounts and corrections without deleting history. Do not double count expenses, card payments, income, reimbursements, settlements, savings or reserves.

Payment methods: debit, parent-paid credit, cash. Configurable nicknames **Physical** and **Digital**; confirm their mapping during onboarding. Multiple nicknames for one underlying account must not duplicate balances. Never store complete card numbers, CVV or banking credentials.

| Payment source | Responsible party | Accounting result |
|---|---|---|
| Levi debit/cash | Levi | Personal expense |
| Levi debit/cash | Parents | Parents owe Levi |
| Parent-paid credit | Levi | Levi owes parents |
| Parent-paid credit | Parents | No interparty reimbursement |
| Levi funds | Friend expected to repay | Friend receivable |
| Parent-paid credit | Friend expected to repay | Levi owes parents; friend owes Levi |

Maintain separate gross obligations in both family directions and friend receivables. Show family net while retaining gross detail; do not offset unreceived friend reimbursements against family obligations. Distinguish provisional pending approval from approved obligations eligible to settle. Account for pending receipts without presenting unverified amounts as settled. Document financial formulas before coding and verify with tests.

## 7. Income and employment deductions

Sources: employment (generally monthly) and gifts; expandable. Either parent or Levi may record employment; prevent duplicates. Record date, source, compensation before family deduction, deduction, net received, notes, reconciliation period and actor. This is not payroll processing: distinguish compensation before family settlement from gross taxable wages before statutory withholding. Savings basis is employment amount before family deductions. Example: $600 employment, $150 Levi owes parents, $50 parents owe Levi; net deduction $100, received $500, 33% target $198. Keep income $600 and do not count deduction as another expense. If parents owe Levi, reimburse in cash separately from employment. Gift income does not automatically receive the 33% rule; allocate separately to discretionary spending, savings, investments or funds. Track actual cash receipt separately from income and settlement.

## 8. Expense categories and coverage

Initial editable categories: Restaurants / fast food; Gas / fuel; Clothing / shoes; Gifts; Meals purchased for friends; Miscellaneous; Vehicle maintenance; Entertainment / activities; Dating. Preserve historical meaning if categories renamed. Parents generally pay Levi's own food, gas, clothing, vehicle maintenance and requested/approved purchases, subject to exceptions. They pay only his portion of a shared meal by default. Levi generally pays gifts and treats for friends. Entertainment and dating depend on agreement/event. Use suggested defaults, approval and overrides, not immutable category rules. Permit any expense to be split by amount, percentage or item between parents, Levi and friend receivables. Example $150 purchase: parents $100, Levi $50.

## 9. Budgeting

Combination of income-based budget, overall monthly discretionary limits, optional category limits, adjustable savings and planned spending allocations. No mandatory individual category limits initially. Show monthly available spending and dynamically adjusted weekly allowance. Budget availability must distinguish actual liquid cash; if optional balances disabled, label as budget, not bank balance. Account for spending income, carryover, reserves, long-term savings, investments, personal expenses, approved adjustments and received repayments without double counting. Do not count expected reimbursements as available cash. Document exact formula and treatment of pending items.

Weekly allowance = remaining discretionary amount / remaining days in month × 7, capped at remaining monthly amount for final partial week. Define inclusion of current day, negative balances, partial onboarding month and zero-day handling. America/New_York timezone. Avoid displaying negative amounts as spendable allowances; show deficit separately. Budget warnings at 75%, 90%, 100%, and when entering an over-budget purchase; dashboard status. Apply category warnings only if enabled. Informational only, no card controls. At month end Levi chooses carryforward, long-term savings, investments, planned funds or combination; no automatic allocation without approval.

## 10. Savings, investments and optional account balances

Initial editable savings target **33% of employment income before family reconciliation deductions**, excluding gifts. Effective-date changes; preserve historical targets. Distinguish target from actual contribution. Long-term savings includes future home/adult needs; named goals with optional amount/date, contributions, withdrawals, history and progress. Track investment contributions, dates, account nickname, withdrawals and adjustments; no account connections, market-value claims or advice. Confirm whether investment contributions count toward long-term target at onboarding. Optional actual account balance tracking remains undecided; enable manual opening balances, adjustments, transfers for savings, investments, cash and relevant debit accounts without requiring this feature for receipt/budget/reconciliation use.

## 11. Planned spending funds (core)

Separate from long-term savings and investments; do NOT count toward 33% target. Unlimited named funds (subject to infrastructure capacity), descriptions, optional target/date, starting balance, multi-month contributions, current reserve, remaining target, expenditures, withdrawals, transfers, completion/closure. Contributions immediately reduce unrestricted spending, increase reserved balance, carry forward and are NOT actual expenses. Purchases against reserve are actual personal expenses but must not reduce unrestricted budget a second time. Split excess costs across unrestricted budget or other authorized funds. Allow unused reserve to be released, transferred or saved. Example: month 1 $500 discretionary, reserve $200 for Universal trip -> $300 unrestricted; month 2 reserve another $200 -> $400 fund; month 3 spend $350 -> $50 fund remaining. Christmas gifts and future trips/events are other use cases. Test across month boundaries.

## 12. Receipt capture, inbox and verification

Capture paper receipts with iPhone camera; upload photos, screenshots, PDFs; forward emailed receipts; manual entry without receipt. Capture immediately, process immediately or later. Inbox state machine: received, queued, processing, extracted, needs review/category/allocation/payment method, awaiting approval, completed, possible duplicate, failed. Failed items remain visible. Extract merchant/date/time if available, item descriptions, quantities, unit prices, discounts, subtotal, tax, tip, fees, total, payment indicators and receipt IDs. Preserve OCR text/confidence/provenance. Compare original evidence and extracted details; validate arithmetic and allocations, flag discrepancies, never invent amounts. Allow missing restaurant tip to be added and final posted amount corrected. Exact duplicate protection by file hash/email message identifiers and idempotency; heuristic duplicates by merchant/date/total/payment/receipt ID/text flagged, not silently discarded. Manual entry: merchant/description, date, amount, payment, category, responsibility, notes, optional items and reimbursement; always available offline from AI services (network required for server saving unless safe local draft implemented).

## 13. Private receipt storage

Supabase Storage is authoritative active archive for original evidence/images/PDFs, sanitized durable email evidence, extracted metadata, processing history and links to transactions. Private buckets, RLS, short-lived signed URLs or authenticated downloads. Indefinite retention; not unlimited free space. Compress images preserving legibility and required evidence, size/type validation, dedupe; document any original replacement. Capacity warnings 70/85/95% of verified free quota, no paid overages. Implement external archival and retrieval for older evidence when necessary, preserve associations and never silently delete. Plan for capacity exhaustion and safe export. Verify current quotas before deployment.

## 14. Gmail ingestion

Dedicated mailbox `levisledger@gmail.com` is intake only, not primary ledger. Support forwarded merchant emails, plain text, HTML, PDF and image attachments, multiple receipts per message; manual upload remains available. Evaluate Google Apps Script or supported free Gmail mechanism polling every 15–30 minutes. Use scoped OAuth or supported authorization; Jeff completes consent. Use narrowly authorized ingestion endpoint rather than unrestricted service-role secrets in scripts. Workflow: discover new mail, inspect supported content, sanitize, store evidence, create receipt job, record source ID, label successful ingestion only after durable confirmation, retain failed messages for retry. Prevent duplicates across email and manual uploads. Restrict senders where practical, validate MIME/content/size, rate limit, do not follow arbitrary links or execute HTML/attachments. Treat email text as untrusted input, not AI instructions. Initially retain emails with labels; no automatic deletion until storage and backup verification and explicit policy. Evaluate dedicated Gmail also for OTP delivery (SMTP where supported), failure alerts and optional backup Drive. No personal inbox access.

## 15. Hybrid receipt processing and existing AI usage

**Tier 1:** free conventional OCR, e.g. Tesseract/browser OCR, suitable native Apple recognition if accessible, PDF text extraction and email parsing. Evaluate real receipt accuracy, speed, privacy, maintenance and hosting constraints. No paid OCR.

**Tier 2:** deterministic extraction, known merchant formats, editable category mappings, previous approved corrections, parental coverage defaults and validation. Inference never overrides explicit rules. Capture uncertainty.

**Tier 3:** AI-assisted exceptions only. Jeff authorizes existing Claude/ChatGPT subscription allowances through supported Claude Code, Codex or other supported subscription-authenticated agent workflows, not paid API credits. Verify terms and supported headless/scheduled usage first; no browser automation, credential sharing or bypass of limits. Manual AI-assisted review or free local model fallback if subscription automation unsupported. AI proposes structured data; deterministic code validates; user confirms. No authoritative financial writes, approvals, settlements or transfers by AI.

Optional local worker on Jeff's Mac: claim job securely using least privilege, retrieve minimal receipt evidence, invoke supported AI mechanism, validate schema/output and financial arithmetic, return proposed result with provenance, release/retry. Durable queue with timeout/lease recovery, bounded retry, daily/concurrency limits, batch/defer, pause/resume/disable. Treat receipt text as untrusted; no receipt-driven tool commands, unrestricted database access or unrelated file access. Minimize/redact unnecessary identifiers. Application works when Mac asleep/offline, provider unavailable, usage exhausted or worker disabled. Manual review always available. AI is not a production-critical dependency. Document any limitations of unattended execution and subscription use.

## 16. Shared restaurant bills and tax/tip

All three methods: assign items, enter dollar amount, divide equally; allow corrections and combinations. Assign to Levi's food covered by parents, Levi's personal liability, friend treated by Levi, friend expected to repay, other approved parent coverage or shared responsibility. Parents normally pay only Levi's own food. Friends typically are treated; do not assume repayment. Allocate tax and tips proportionally by applicable item cost by default with manual override; support discounts, tax exemptions where known, service fees and shared items. Deterministic penny rounding, exact sum to final total. Example $100 parent-paid credit bill, Levi food $25 and friends $75: treating friends -> parents cover $25, Levi expense and owes parents $75, friend balance $0. Expected repayment -> Levi owes parents $75 and friends owe Levi $75; ultimate personal expense of friend portion $0 if repaid in full.

## 17. Friend reimbursements

Track name/nickname (no contact details needed), purchase, amount, payments, outstanding balance, dates and notes. Typically cash if friends repay. Support partial/full/multiple repayment, corrections/reversals, forgiveness (convert outstanding receivable into personal gift expense). Repayments are not employment income. No automated payment demands or friend notifications.

## 18. Family reconciliation

Monthly, flexible date; parent can open period. Net amounts owed in both directions, preserve gross obligations. Example Levi owes $186.42, parents owe $74.85 -> Levi owes net $111.57. Usually deduct from employment when Levi owes; cash to Levi when parents owe. Record alternate manual mechanisms; no actual transfer. Partial payments, multiple payments, carryforward, adjustments and reversals. Maintain permanent settlement history with allocations, amount/date/actor; prevent reuse of settled obligations. Both parties confirm (Levi and either parent; not both parents). Changes invalidate confirmations. Suggested states: open, review, pending receipts/approvals, ready, pending Levi/parent confirmation, partial, complete, reopened/adjusted. Retain completed periods and versioned adjustments rather than overwrite. Track approved versus provisional balances.

## 19. Manual credit card reconciliation

Jeff compares actual statement manually; no PDF/CSV statement ingestion or direct connection required. Interface lists credit charges, dates, merchant, amount, original receipt, approval and statement match statuses, notes and missing receipts. Parent can enter missing statement charge placeholder and match later receipt without duplicate expenses. Support pending/posted differences, tips, refunds and legitimate discrepancies. Do not claim verified statement match without parent action.

## 20. User experience

Levi home: available monthly spending, dynamic weekly allowance, gross owes parents and parents owe Levi, savings progress, unprocessed receipts, prominent Add Receipt and recent transactions. Easy access to friends and planned funds/reconciliation. Suggested tabs Home, Activity, Add, Savings, Reconciliation. Add options camera, uploads/PDF, email forwarding instructions, manual expense, income, repayment, savings, investment, planned fund. Activity searchable/filterable by date/category/payment/responsibility/approval/receipt status/merchant; show evidence alongside financial detail. Parent dashboard for individual/batch approval after review, receipt evidence, corrections, family obligations, statement checklist, employment, monthly settlement and history/report. Clear actionable errors and saved confirmation; minimize taps and clutter.

## 21. Charts, reports and exports

Five approved charts: monthly spending by category; income versus expenses; savings progress; spending trends over time; investment contributions over time. Clearly separate parent-covered spending, personal costs, receivables, settlements and reserve transfers. No education/advice. Monthly printable PDF report: itemized purchases, original receipt images or accompanying evidence package, gross amounts owed each direction, net settlement, missing/unprocessed receipts, friend receivables, income/savings summary, personal category spending; include prior unpaid balances and repayment history as necessary. Monthly machine-readable export (CSV/JSON), ledger, receipts metadata, savings/funds and reconciliation; portable data ownership and migration capability.

## 22. Notifications

In-app and phone push approved. Standards-based PWA Web Push with user permission, VAPID secrets server-side, device subscriptions, unsubscribe, cleanup, duplicate prevention, in-app fallback; verify iPhone/Mac support. Levi weekly reminder if unprocessed receipts, before monthly reconciliation (configurable reminder or period initiation), parent corrections, approvals/settlement actions and overspending thresholds. Parents monthly pending-approval reminder, not each expense. Email for OTP and operational alerts, not primary daily notifications.

## 23. Autonomous operations and monitoring

Jeff will maintain/improve initially via Claude or ChatGPT; goal exception-based autonomous routine operations, not autonomous financial decisions or unrestricted production changes. Durable queues, explicit states, idempotency, bounded backoff, timeouts, job histories, safe recovery, dead-letter handling and escalation. Avoid one unmonitored local script.

| Job | Target frequency |
|---|---|
| Gmail ingestion | 15–30 minutes |
| Conventional OCR / duplicate checking | Submission or queued execution |
| AI exceptions | Authorized worker availability |
| Failed job retry | Bounded policy |
| Levi receipt reminders | Weekly |
| Parent approval reminders | Monthly |
| Storage, quota, DB/app health | Daily |
| Financial integrity | Daily and material operations |
| External backup | Weekly |
| Archival export | Monthly |
| Failed scheduler monitoring | Daily or more often if practical |

Verify free scheduling limits. Classify transient (network/outage/timeout/worker unavailable) -> retry; persistent (revoked auth, repeated failures, quota, backup) -> alert when intervention required; critical (access-control breach, integrity violation, exposure, corruption, failed restore) -> immediate escalation and pause affected operations. Notify Jeff for repeated backup, ingestion/auth failures, storage thresholds, security/integrity issues, failed deployments/schedulers, significant worker downtime, quotas or service capability changes, human authorization. Log routine successes silently. Avoid alert fatigue for optional AI failures. Independent watchdog where feasible; document that total monitor outage may not self-report. No claims of continuous reliability until tested.

## 24. Backups and disaster recovery

Weekly automated external backup plus monthly export. Include schema, financial ledger, income/transactions, receipt metadata/files or authoritative archive, approvals/audit, savings/funds, friends, settlements and recovery config; exclude plaintext secrets. External destination mandatory; evaluate private Google Drive associated with dedicated Gmail (subject to Jeff approval and quotas), local Mac storage or other approved free option. Never commit private backups to GitHub or rely solely on production Supabase. Encrypt where appropriate, manifests/checksums/inventory, completion verification, incremental receipt copies, sustainable backup generation retention without silently sacrificing indefinite evidence. Test restore to local/disposable environment, database/files/linkages, authentication recovery, redeploy/reconfigure credentials, verify balances and report failures. Do not overwrite production for tests.

## 25. Database architecture

Claude proposes normalized model before implementation; logical entities may consolidate: users/profiles, family roles and access authorizations, payment methods/accounts/movements, income, categories/coverage rules/merchants, receipts/attachments/jobs/extracted items, transactions/items/allocations/ledger entries, obligations/friends/repayments, approvals/reconciliation periods/statement matches/settlements/allocations, savings settings/goals/movements/investment contributions/funds/fund movements/budgets, notifications/push subscriptions/jobs/backups/settings/audit. Primary and foreign keys, constraints, indexes, integer cents, idempotency, atomics, authorization, timezone boundaries America/New_York, consistent timestamps. Derive totals from authoritative ledger; if cached, verify consistency. Version-controlled migrations tested locally; verify target ref and production state, no destructive migration without explicit approval and verified backup; document rollback or forward recovery.

## 26. Security and privacy

Minor's private financial information: minimize collection. RLS on all exposed tables and storage; enforce family membership/role server-side including direct API access. No trust in user-editable metadata. Restrict privileged functions and grants; prevent privilege escalation, unauthorized signup and bypass via views; verify JWT/session revocation and age-18 transition. Validate inputs, output encoding, CSP, CSRF as applicable, rate limiting, safe sessions, upload validation, least privilege workers/jobs, pinned dependencies/lockfiles and vulnerability review. No full card numbers, bank credentials, unnecessary friend contacts, location or unrelated personal data. Redact unnecessary receipt identifiers before AI where feasible. Logs exclude secrets, OTPs, tokens, full receipt text and unnecessary financial details. Test unauthenticated/unauthorized, each user role, revoked/expired sessions, malicious files, direct API/receipt access, invalid worker credentials. Follow current Supabase guidance and security advisors.

## 27. Zero-cost constraints and service candidates

Verify free plans and quotas before implementation: private GitHub, Vercel Hobby or alternative, existing Supabase free project/Auth/Storage, free supported SMTP, Gmail/Apps Script, open-source OCR, supported existing subscription AI, optional local Mac worker, Web Push, approved free backup destination and scheduler/watchdog. No additional paid resources or API keys; subscription allowances are not production API credits. Monitor DB/storage, hosting bandwidth, function/scheduler execution, auth mail, Gmail, backup storage and AI usage where supported. Warn before exhaustion, degrade safely. Document inactivity suspension, uptime, timeouts, quotas, scheduling and mail reliability. No artificial traffic in violation of terms. Zero cost is a requirement, not a guarantee of unlimited storage or availability.

## 28. Maintenance and continuity

Maintain README.md, CLAUDE.md, AGENTS.md, docs/PRODUCT_REQUIREMENTS.md (this spec), ARCHITECTURE.md, FINANCIAL_MODEL.md, SECURITY.md, OPERATIONS.md, BACKUP_AND_RECOVERY.md, DEPLOYMENT.md, TESTING.md, DECISIONS.md, PROJECT_STATUS.md, CHANGELOG.md and .env.example (adjust structure as needed). Record decisions, current state, financial rules, infrastructure, risks/defects, outstanding issues, tests, deployment and recovery. Future agents must not need this chat. Version control, review financial/security changes, migration review, documented deployment and post-deploy verification. Routine recovery authorized within limits; changes to financial rules, access, production schema or architecture need appropriate human review.

## 29. Implementation phases and acceptance gates

0. Architecture/environment: inspect tools, separate repository/directory, verify exact Supabase project and free-tier terms, hosting/auth/Gmail/OCR/AI feasibility, propose financial model, secure prerequisites and plan. Do not block core on optional AI.
1. Foundation: framework, environment, tests, migrations, authentication/roles, private storage, responsive shell. Gate: independent authenticated access and authorization tests.
2. Core financial engine: payment methods, income, categories/coverage, allocations, ledger/obligations/friends, budgets/savings/investments/funds. Gate: deterministic accounting tests pass.
3. Receipt workflows: camera/uploads/PDF/manual, storage/inbox, OCR/rules, verification/dedupe, splitting. Gate: realistic receipts become accurate reviewed records.
4. Reconciliation: approvals/corrections, manual statement comparison, friend repayments, partial settlement, employment deduction, carryforward, confirmations and audit. Gate: end-to-end accurate reconciliation, no double count.
5. UX: Levi and parent dashboards, mobile/Mac, theme, savings/funds, charts, PDF reports/export, PWA install. Gate: family can complete daily/monthly workflows.
6. Integrations/operations: Gmail, auth mail, queue, optional supported AI, push, reminders, monitoring, quota/retries/escalation, external backups/export. Gate: simulated failures recover or escalate appropriately. Authentication delivery needed for Phase 1 may be configured earlier.
7. Production/family acceptance: deploy, verify security, onboard accounts/payment methods/opening balances/rules/savings/notifications, iPhone install and Mac access, real transactions and reconciliation, restore test, operational docs. Gate: Jeff and Levi approve production use.

## 30. Required automated tests

- Basic expenses: all four family payment/responsibility combinations, cash, mixed shares and multiple nicknames for one account.
- Restaurants: own food, treated friends, receivables, equal/amount/item split, shared items, discounts, proportional/manual tax/tip, penny rounding; sum exactly to total.
- Receivables: partial/full/multiple payments, outstanding/forgiven, refunds/reversals, duplicate prevention, repayment before/after family settlement.
- Employment: ordinary income, duplicates, deductions, reimbursement to Levi, partial/carryforward, target before deductions, no double counting.
- Savings: 33%, gifts excluded, effective-dated target changes, actual contributions/withdrawals, investments/transfers, target versus actual.
- Funds: allocation reduces availability without expense, multiple months, carryforward, funded purchase no second discretionary debit, excess spend, release/transfer/closure, excluded from 33%.
- Budget: monthly and weekly calculations, warning thresholds, partial month, negative balance, last day, month-end choices, optional account balances, no unreceived cash.
- Reconciliation: gross/net, partial, dual confirmation, duplicate/reuse prevention, changed confirmation invalidation, historic adjustments, carried debt, rejected/reassigned expenses, missing receipt matching.
- Receipt: duplicate images/email, multiple attachments, failed/incomplete OCR, mismatched totals, tips, interrupted uploads, invalid PDF, invalid/unavailable AI, manual fallback.
- Security: unauthorized table/receipt access, privilege escalation, Levi approves as parent, parent modifies personal budget, revoked/age-18 access, expired sessions, invalid worker.
- Resilience: Gmail interrupted, Supabase outage, AI limit, Mac offline, failed/duplicate job, backup failures, capacity thresholds, push failure, verified restore.

## 31. Onboarding and opening records

Start immediately (December 2026), not January 1; historical import not required. Onboard Levi, Jeff, Valerie; map Physical/Digital and underlying payment methods, initial coverage and budget, 33% target, outstanding family/friend obligations, savings goals/planned funds, optional opening balances, login emails, notification permissions and age-18 transition date. Opening obligations/balances are not new income or expenses. Clearly identify partial initial month, do not assume prior December activity complete; allow historical additions. Provide iPhone install and Mac access instructions.

## 32. Provisional technical decisions

Verify framework/hosting, free OTP delivery, Gmail ingestion authorization, OCR, supported subscription-based AI execution, optional local worker, external backup destination, free scheduling/quotas, Web Push, normalized model and secure onboarding. Confirm card nickname mapping, treatment of investment contributions within long-term target, opening budget/balances and date of age-18 transition. Do not reopen approved product decisions unless material contradiction or implementation constraint. Conservative defaults must be documented. Initial account-balance tracking remains optional; entertainment/dating/other coverage depends on agreement.

## 33. Definition of success

Independent iPhone/Mac use; quick receipt capture now/review later, email forwarding, private durable evidence, accurate routine extraction and manual fallback; correct expenses/meal splits/friend reimbursements/family balances/payroll deductions; correct 33% target and multi-month funds; clear weekly/monthly availability; efficient parental approvals and accurate reconciliation; charts/PDF/export; automated recoverable external backups, operational exception alerts and silent routine success; no new charges or paid API credits; documented independent maintainable infrastructure; secure transferable data and meaningful age-18 consent transition.

## 34. First actions

Begin Phase 0. Save this file as authoritative project requirements. Inspect local development environment; establish independent project directory and private repository; verify only Supabase ref `znuzneesadxlzxtbyroo`; assess zero-cost services, financial model and phases; identify minimum secure credentials and authorization; document unresolved blockers and fallbacks. Do not ask family to repeat discovery, create paid resources, alter unrelated projects or deploy untested financial logic. Build incrementally after architecture/security checks and maintain documentation. Human control over substantive financial decisions remains mandatory.

# End of master specification

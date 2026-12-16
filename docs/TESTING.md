# Testing

All tests run against a **disposable local Supabase** (Docker). They never touch the production project.

```bash
npx supabase start -x studio,imgproxy,edge-runtime,logflare,vector,supavisor,mailpit
npm run test:db                     # database access-control tests (pgTAP)
eval "$(npx supabase status -o env | grep -E '^(ANON_KEY|SERVICE_ROLE_KEY|API_URL)=')"
LOCAL_SUPABASE_URL=$API_URL LOCAL_SUPABASE_ANON_KEY=$ANON_KEY LOCAL_SUPABASE_SERVICE_KEY=$SERVICE_ROLE_KEY npm test
npm run build
```

GitHub Actions runs the same steps on every pull request (`.github/workflows/ci.yml`).

## Phase 1 gate coverage (spec §29, §30 security)
| Area | Test |
|---|---|
| RLS on every public table | `supabase/tests/001_access_control.test.sql` |
| Anonymous, uninvited and signed-in outsider see nothing | db + `tests/api.test.ts` |
| Public sign-up disabled; unknown email gets no account | `tests/api.test.ts` |
| Invited member signs in with an email code and is recognised | `tests/api.test.ts` |
| Levi cannot change his role, invite members, or edit settings | db |
| Exactly one Levi account | db |
| Receipts: members read, upload only into own folder, nobody can overwrite or delete | db |
| Audit log records member changes and is append-only, even for admin | db |
| Age 18: parental access ends server-side; Levi can renew; parents cannot | db |
| Theme toggle persists; sign-in input validation | `src/lib/*.test.ts` |

Still to verify by hand in Phase 1 acceptance: sign-in on a real iPhone Home Screen app and on Mac Safari, and that the session survives closing the app for several days.

## Phase 2 gate coverage (spec §29, §30): `supabase/tests/002_money_engine.test.sql`, 153 checks
| Area (spec §30) | Covered |
|---|---|
| Basic expenses | All four payment/responsibility combinations, cash, mixed $150 split, Physical and Digital nicknames on one account, idempotent resubmission |
| Restaurants | Spec §16 worked example both ways, equal/percentage/item splits, shared appetizer, proportional tax (taxable items only), tip, discount, manual tip override, penny rounding, exact totals |
| Receivables | Partial, multiple, duplicate and full repayments, overpayment refused, forgiveness becomes a gift expense, refunds, reversal of a purchase and of a repayment, never netted against family balances |
| Employment | $600 / $100 deduction / $500 received / $198 target, duplicate pay period refused, gifts excluded, deduction not an expense, parents can record |
| Savings | 33% half-up rounding, effective-dated change without rewriting history, contributions, withdrawals, transfers, investments toggle, opening balances, gift allocation limit |
| Funds | Spec §11 three-month example, no second budget debit, excess split, release, transfer to fund and savings, closure, excluded from 33% |
| Budget | Weekly on first/last/final-week/future/past days, 75/90/100% warnings, over-budget purchase check, partial month, pending items, fronted friend money, deficit and $0 allowance, month-end choices and limits, carryforward and deficit carry, optional cash balance |
| Approvals / security | Parent approval and batch approval, rejection, re-approval after edit, Levi cannot approve or change coverage, parents cannot change Levi's budget, rate, funds or month end, outsiders see and post nothing, no direct table writes, history cannot be edited or deleted even by the administrator, corrections audited |

Reconciliation and settlement tests (§30 "Reconciliation") arrive with Phase 4; receipt tests with Phase 3.

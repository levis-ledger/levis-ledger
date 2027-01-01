# Financial model (Phase 0 proposal)

Status: **approved by Jeff 2026-12-16; implemented in Phase 2** (`supabase/migrations/20261217000000_money_engine.sql`). §12 lists the detailed rules chosen during implementation (D-009). Formulas are written here before any code (spec §6, §9). Each rule below gets automated tests (spec §30) in Phase 2. Section references point to `PRODUCT_REQUIREMENTS.md`.

## 1. Conventions
- All money is **integer cents** (`bigint`). No floating point anywhere in money paths.
- Dates are calendar days in **America/New_York**. Timestamps are stored in UTC.
- History is never edited in place. Corrections are new rows (reversal plus replacement) with an audit record of who, when, old value, new value and reason.
- **Rounding:** percentages round half-up to the cent. Splits use the *largest-remainder* method (ties go to the earlier line) so parts always sum exactly to the total.

## 2. Parties
`LEVI`, `PARENTS` (one financial party; Jeff or Valerie act for it), and `FRIEND:<name>` (one per friend, no contact details).

## 3. A purchase
A transaction has a `total`, a `payment_source` and a date. Payment sources are `LEVI_DEBIT`, `LEVI_CASH` or `PARENT_CREDIT`, and several nicknames (for example "Physical" and "Digital") may point at one underlying source. The total is split into **allocation lines** (by item, amount, percentage or equal share, §8 and §16). **The lines must sum exactly to the total.** Each line has a *bearer*:

| Bearer | Meaning |
|---|---|
| `LEVI` | Levi's own cost |
| `PARENTS` | Covered by parents (needs approval while approval scope applies, §5) |
| `FRIEND_TREATED` | Levi treats a friend. Levi's cost, category usually "Meals for friends" or "Gifts" |
| `FRIEND_REPAY:<friend>` | Friend expected to repay Levi |

**Payer** = `LEVI` for debit/cash, `PARENTS` for parent credit.

Obligations created per line (this matches the table in spec §6):

| Payer | Bearer | Ledger effect |
|---|---|---|
| LEVI | LEVI / FRIEND_TREATED | Levi personal expense. No obligation |
| LEVI | PARENTS | Parents owe Levi the line amount |
| PARENTS | LEVI / FRIEND_TREATED | Levi owes parents the line amount, plus Levi personal expense |
| PARENTS | PARENTS | Parent-covered expense. No obligation |
| LEVI | FRIEND_REPAY:f | f owes Levi |
| PARENTS | FRIEND_REPAY:f | Levi owes parents **and** f owes Levi |

Tax, tip, fees and discounts are spread across lines in proportion to item cost by default, with manual override. Largest-remainder rounding applies (§16).

**Worked check (§16):** $100 bill on parent credit, Levi's food $25, friends $75.
- Friends treated: parents bear $25. Levi owes parents $75, and Levi's personal expense is $75. Friend balance is $0.
- Friends repay: Levi owes parents $75 and friends owe Levi $75. Levi's personal expense is $0 once the friends repay.

## 4. Approval state
Every obligation involving `PARENTS` is **provisional** until a parent approves it. Only **approved** obligations can be settled. Provisional amounts are shown, but separately (§6, §18). A material edit after approval sends the item back to provisional.

## 5. Balances (all derived from ledger entries, never typed in)
- `levi_owes_parents_gross` = Σ approved, unsettled Levi→Parents
- `parents_owe_levi_gross` = Σ approved, unsettled Parents→Levi
- `family_net` = difference of the two, with direction shown. Gross figures are always displayed too.
- `friend_receivable[f]` = Σ amounts f owes − repayments − forgiven. **Never netted against family balances.**
- Forgiving a friend balance turns the outstanding amount into a Levi personal expense (category "Gifts" or "Meals for friends").

**Worked check (§18):** Levi owes $186.42 and parents owe $74.85, so Levi owes a net $111.57.

## 6. Income, deduction and savings target (§7, §10)
- Employment income is recorded at **compensation before family deduction** (`gross_comp`). The family deduction is a *settlement payment*, not an expense and not negative income.
- `savings_target = round_half_up(gross_comp × rate)`, where `rate` is the effective-dated target (initially 33%). Gifts are excluded unless Levi allocates them.
- **Worked check:** $600 employment. Levi owes $150 and parents owe $50, so the net deduction is $100. Received $500. Target is $198. Income stays $600.
- When parents owe the net, it is paid in cash separately and recorded as a settlement, not income.

## 7. Monthly budget and weekly allowance (§9)
For month M:

```
unrestricted_available(M) =
    discretionary_budget(M)              -- set by Levi
  + carryforward_in(M)                   -- only what Levi chose at last month-end
  − fund_contributions(M)                -- §8, moves money to reserves, not an expense
  − levi_unrestricted_spend(M)           -- Levi-borne lines NOT charged to a fund
  − friend_repay_outstanding_created(M)  -- cash Levi fronted for friends
  + friend_repayments_received(M)        -- restores availability when actually received
```

- Expected reimbursements never count as available (§9).
- Parent-covered lines never touch Levi's budget.
- Provisional items count against the budget immediately (conservative), labelled "pending".

```
days_left  = days from today through the last day of M, inclusive (today counts; always ≥ 1)
weekly     = if unrestricted_available ≤ 0 then 0
             else min(unrestricted_available, floor(unrestricted_available × 7 / days_left))
deficit    = max(0, −unrestricted_available), shown separately and never as an allowance
```

- Warnings at 75%, 90% and 100% of the discretionary budget used, and when entering a purchase that would exceed it. Warnings are informational only.
- **Partial onboarding month (December 2026):** the budget is prorated by days remaining from the onboarding date unless Levi sets an explicit amount. The month is clearly labelled partial.

## 8. Planned spending funds (§11)
- A contribution moves an amount from unrestricted to the fund's reserve. It is **not an expense** and does **not** count toward the savings target.
- A purchase charged to a fund is a real personal expense, but it reduces the **fund**, not unrestricted availability again. Any amount over the fund balance goes to unrestricted or another fund, as Levi chooses.
- Release, transfer and closure move reserve back to unrestricted, to savings or to another fund.
- **Worked check:** $500 budget, reserve $200, so $300 unrestricted. Next month reserve another $200, so the fund holds $400. Spend $350 from it, leaving $50.

## 9. Savings, investments and balances (§10)
Long-term savings, investments and optional account balances are separate ledgers of movements (contribution, withdrawal, adjustment, transfer). Progress is target versus actual. Opening balances are recorded as *opening entries*, never as income or expense (§31).

## 10. Settlement (§18)
A reconciliation period selects approved, unsettled obligations. A settlement payment (employment deduction, cash or other recorded method) is allocated against specific obligations, which prevents reuse. It needs confirmation from Levi **and one** parent. Any change after confirmation clears both confirmations. Partial settlement leaves the remainder carried forward. Completed periods are never overwritten. Adjustments are new versioned entries.

## 11. Items to confirm at onboarding (spec §31–32; not blocking Phase 1)
1. Which underlying payment method "Physical" and "Digital" each map to.
2. Whether investment contributions count toward the long-term savings target.
3. Levi's age-18 transition date.
4. December opening amounts: discretionary budget, outstanding family and friend balances, existing funds and goals, optional account balances.

Answered by Jeff 2026-12-17: (1) "Physical" is a physical card the parents supplied and "Digital" is a tap-to-pay card on Levi's phone; the parents pay both bills and Valerie reconciles what Levi owes, so both are *parent credit* in the app. (2) Yes, investment contributions count toward the long-term savings target. (3) Age-18 date: 2028-05-10. (4) Levi enters the opening amounts himself in Setup › Getting started; family amounts he enters wait for a parent's approval.

## 12. Implementation rules chosen in Phase 2 (D-009, approved by Jeff 2026-12-17)
The spec left these details open. Each was settled conservatively; any of them can be changed later.

1. **Corrections.** A record is never edited. A correction voids the original and posts a replacement that links back to it, with a required reason. An edit to an approved expense goes back to *pending*.
2. **Refunds** are negative transactions. Every effect (owed amounts, friend balances, budget, funds) reverses automatically.
3. **Who must approve.** An expense needs parent approval when the parent card paid for it or any part is parent-covered (setting `approval_scope`, which parents can widen to "all expenses"). Purely personal Levi-paid expenses need none. **A parent who enters an expense approves it by doing so.** Opening family balances entered by a parent count as approved; entered by Levi, they wait for a parent.
4. **Rejected** expenses stay in the ledger and create no approved obligation until corrected or voided. Only a *pending* expense can be rejected; an approved one is corrected instead.
5. **Friend amounts on a parent-card purchase** follow that purchase's approval (shown as pending until approved). A repayment or forgiveness can never exceed what the friend owes.
6. **Employment:** one record per pay period (duplicates refused). The family deduction can't exceed compensation. Gifts have no deduction.
7. **Savings rate** is stored in basis points (3300 = 33%), applies to all records until changed, and a change can only start today or later, so past targets never move.
8. **Savings "actual"** = contributions − withdrawals + transfers into savings (from a fund, for example) in the period. Opening balances and adjustments are not contributions. Investments count only once the family turns that option on (onboarding item §11.2).
9. **Gifts and other income** can be split between spending (a budget adjustment), savings, investments and funds, never more than the gift itself.
10. **Budget arithmetic** (extends §7):
    `spendable = discretionary + carryforward_in + adjustments − fund reserve (net of releases) − savings taken from the budget − carryforward_out`
    `used = Levi-cost lines not charged to a fund + money fronted for friends − friend repayments received`
    `available = spendable − used`. Warnings compare *used* with *spendable*. Pending **and rejected** Levi-cost items count (conservative).
11. **Partial month:** `discretionary = round_half_up(monthly × days from start date to month end inclusive ÷ days in month)`.
12. **Weekly allowance:** for a future month, all its days count; for a past month there is none.
13. **Month end:** Levi closes a month from its last day on. He chooses carryforward, savings and fund amounts that together can't exceed what is left. Anything not chosen is not carried. **A deficit always carries forward** so overspending is never forgotten. Months close in order; a closed month's budget can't be changed.
14. **Funds** can never go negative: a purchase larger than the fund is split into a fund line and an unrestricted line. A fund can be closed only when empty.
15. **Optional account balances** are tracked only for Levi's own debit and cash accounts (opening + entries + income received − purchases).
16. **Late entries (closed in Phase 4, see §14.10):** a receipt entered late into an already-closed month is recorded correctly in the ledger and family balances, but its effect on that month's budget is not yet moved into the next month. Reconciliation (Phase 4) will handle late items.
17. Settlement of family obligations: see §14.

## 13. Receipts (Phase 3, spec §12, §15, §16)
1. **A receipt is evidence, not money.** Capturing or reading a receipt changes no balance. Only a person confirming it (`post_receipt`) creates an expense, through the same `post_expense` rules as everything else, in one atomic step.
2. **Never invent amounts.** Every number the rules propose comes from the receipt text. When the text has several candidates (two "Total" lines), the one consistent with the receipt's own arithmetic is chosen. Anything missing stays empty and is flagged.
3. **Checks** (same in the database and the app): store, date and total present; date not in the future; items add up to the subtotal; subtotal + tax + tip + fees − discount = total. A failed check marks the receipt "needs a check"; it never blocks a person from confirming what they see.
4. **Tip added on the slip and corrected totals.** The posted amount is the receipt total plus any tip Levi adds, or a corrected total. The original reading is kept unchanged as evidence and the note records the difference.
5. **Splitting** (§3, §16): "By item" spreads tax over taxable items and tip, fees and discount over all items, in proportion to item cost (largest-remainder, exact to the cent). If the amount charged differs from the receipt, the per-person amounts are scaled to the charge exactly. "Equal" and "Amounts" use the same exact rules. Methods can be combined (switching to Amounts keeps the numbers).
6. **Duplicates.** The same file can never be stored twice (fingerprint of the original file). A receipt with the same total and the same receipt number, or the same total, store and date (±1 day) as another receipt (or ±3 days as an expense already entered) is flagged "possible duplicate", never discarded. A person chooses: not a duplicate, set aside, or attach the receipt to the existing expense (no second expense).
7. **One receipt, one expense.** A receipt becomes at most one expense, and an expense has at most one receipt. A corrected expense keeps its receipt (the link follows the correction).
8. **Learning (tier 2).** Confirming a receipt remembers store → category from the largest part. A rule a person sets is never overwritten by learning.

## 14. Reconciliation (Phase 4, spec §7, §17, §18, §19; D-010)
Implemented in `supabase/migrations/20261219000000_reconciliation.sql`, tested in `supabase/tests/004_reconciliation.test.sql`.

1. **Obligations.** Every approved "Levi owes parents" or "parents owe Levi" amount is one obligation: an expense line, an opening balance or adjustment, an unpaid remainder carried from a settlement, or a reversal (below). `family_obligations` lists them all, settled or not.
2. **A settlement** is opened by a parent with a cut-off date. It covers every approved, unsettled obligation dated on or before the cut-off, plus every unsettled carryforward and reversal. Items after the cut-off wait for the next one. One settlement is open at a time; a parent can cancel an open one (nothing is settled).
3. **Gross and net.** Both gross totals are shown and stored; the net is their difference, with its direction. Pending (provisional) amounts are shown separately and are never settled. Rejected items are listed but never settled.
4. **Payments** record money actually handed over: taken from Levi's pay (employment deduction), cash, or another way (a note is required). A payment follows the net direction and cannot exceed what is still owed. Several and partial payments are allowed.
5. **Employment deduction.** The deduction stays on the pay record (compensation before deduction stays the income; the savings target uses it). Applying it to a settlement is a payment that must equal the recorded deduction exactly, and each pay record's deduction can be applied once. A deduction can only pay what Levi owes; when parents owe Levi, they pay him in cash. A settlement cannot be confirmed while a deduction dated on or before its cut-off is not applied, so money withheld from Levi is never forgotten. A pay record whose deduction is applied cannot be voided.
6. **Dual confirmation.** Levi and one parent each confirm a fingerprint of exactly what they saw (every item and payment). Any change produces a new fingerprint, so earlier confirmations stop counting. Both parents confirming is not enough without Levi. Confirmation is refused while items up to the cut-off wait for approval, while a deduction is unapplied, or while payments no longer match.
7. **Completion** happens in the same step as the second matching confirmation. Every covered obligation is copied into `settlement_items`, whose obligation key is unique, so **an obligation can never be settled twice**. Net minus paid is carried forward as a new obligation in the net direction ("partial"); otherwise "complete". A completed or cancelled settlement can never be changed, even by the administrator.
8. **Corrections after settlement.** If a settled expense or balance entry is later voided or corrected, a **reversal** (the settled amount with the opposite sign) appears and is settled by the next settlement, together with the replacement. The next settlement therefore settles exactly the difference. The completed settlement is never rewritten; it shows "corrected later". Refunds after settlement are ordinary negative lines.
9. **Levi's voids.** Levi can no longer void, on his own, an expense or balance entry a parent approved that carries a family obligation. He corrects it (the correction goes back to a parent) or asks a parent. Before this, a void by Levi lowered what he owed with no parent involved.
10. **Late entries into a closed month** (closes §12.16). Each purchase and friend repayment counts in its own month, unless that month was already closed when it was entered (or voided); then it counts in the first month that was still open. Closed months never change after closing, and a late receipt reduces the current month instead of disappearing. Events in the same instant as the close count in their own month.
11. **Friend repayments** are never netted against family balances. A friend repaying Levi for a meal on the parent card does not reduce what Levi owes his parents (§5).
12. **Card statement check** (spec §19). Parent-card purchases and refunds are listed with date, store, amount, receipt, approval and check status. Only a parent marks each one: matches, different (statement amount and a note, e.g. a tip), or not on the statement yet. A corrected charge must be checked again. A statement charge with no expense is added by a parent as an expense (approved and matched in one step); Levi's receipt is later attached to it, so no second expense is created. No statement files or bank connections are used.

## 15. Dashboards, charts and reports (Phase 5, spec §20, §21; D-011)
Implemented in `supabase/migrations/20261220000000_reports.sql` (read-only), tested in `supabase/tests/005_reports.test.sql`.

1. **Nothing new is calculated in the app.** Dashboards use `budget_status`, `family_balances`, `savings_progress`, `savings_balances`, `fund_balances` and `friend_balances`. Charts and the monthly report use two read-only functions, `report_months` and `report_categories`, built on the same `ledger_effects` view as everything else.
2. **Month** = the purchase, income or movement date (New York calendar). This differs from the budget only for late entries into a closed month (§14.10), which the budget counts in the first open month. Charts show when it happened; the budget shows when it was counted.
3. **Included:** active records, including items still waiting for a parent's approval (shown separately as "pending"). **Excluded:** rejected and voided records. (The budget keeps rejected items until they are resolved; charts leave them out, so a test checks the two agree once rejected items are set aside.)
4. **Kept apart, never added together:** Levi's own costs (Levi's share and treating friends, including friend debts he forgave), parent-covered spending, money fronted for friends (a receivable, not spending), friend repayments, reserve transfers into planned funds (not spending), and purchases paid from a fund (spending, counted once, in the month of purchase).
5. **Income** = job pay before the family deduction plus gifts and other income; the deduction is shown on its own. **Income versus expenses** compares income with Levi's own costs only.
6. **Savings progress** = running totals of the 33% target and of contributions counted toward it, identical to `savings_progress` month by month. **Investment contributions** = contributions minus withdrawals and transfers out, per month; opening balances are not contributions.
7. **Category spending** sums to the month's totals exactly; refunds lower their category.
8. **Monthly report** (PDF, made on the device): summary, any settlement whose cut-off falls in the month (gross both ways, net, payments, carried amount), balances as of the moment the report is made (including earlier unpaid amounts and not-yet-approved amounts, labelled), every purchase with its parts, purchases without a receipt, unfinished receipts, friend receivables, income, savings/fund/investment movements, spending by category, and every receipt image or PDF page for the month's purchases.
9. **Export:** JSON copies every table a family member can read, as stored (amounts in integer cents), either one month or everything. CSV files (purchases by line, income, savings and funds, settlements) use dollars with two decimals; text that a spreadsheet would run as a formula is prefixed with an apostrophe.
10. **Month end.** When Levi closes a month, whatever he doesn't put into savings or a fund carries to the next month (nothing is left unassigned). A deficit always carries.

## 16. 1/3rd Monthly Savings (Phase 7, requested by Jeff 2026-12-17; D-013)
Jeff asked that one third of each month's budget be set aside as soon as the budget is entered, so Levi doesn't spend it by accident. Levi then decides where it goes. Jeff's words: "he is responsible enough to manage his own funds", so no parent approval is needed for any move.

1. **The hold.** `hold = round_half_up(discretionary ÷ 3)`, where *discretionary* is the month's budget after any partial-month proration (§12.11). Only the monthly budget is held; carryforward, gifts and other adjustments are not.
2. **Budget arithmetic** (extends §12.10): `spendable = … − hold_remaining`, where `hold_remaining = hold − released to Available − moved to funds − moved to savings or investments` (active moves of that month only). So with a $900 budget, Available starts at $600 and the hold shows $300.
3. **Moves** (Levi only, any amount up to what's left in the hold, any number of times):
   - **To Available:** the amount becomes spendable this month.
   - **To a planned fund, long-term savings or an investment:** recorded as an ordinary contribution from the budget, marked as coming from the hold. A move into savings or investments counts toward the savings target like any other contribution (§12.8, investments count per §11).
   A move is dated today, or the month's last day for a past month that is still open, or its first day for a future month.
4. **Corrections.** A release to Available can be voided with a reason; a move into a fund or savings is voided like any other movement. Either way the amount returns to the hold.
5. **Month end.** A month can't be closed while anything is left in the hold: Levi first moves it (Available, a fund, savings or investments). Nothing is moved automatically.
6. **Which months.** Every month whose budget is set from now on, plus any month that was open when this started (December 2026). Closed months are unchanged. A parent can't turn it off in the app yet; that would be a small change if wanted.
7. **Not a bank balance.** Like the rest of the budget, the hold is a plan for money, not a separate account.

## 17. Item allocations (Phase 7, requested by Jeff 2026-12-19; D-014)
- `allocation_lines.items` (optional) records the receipt items given to a line: description (up to 120 characters), price in cents, quantity. `post_expense` stores it; malformed entries are dropped and lists are capped at 200 items.
- It is a record for the parents' approval check only. No rule reads it: amounts, approvals, balances, budgets, settlements and reports come from `amount_cents` and `bearer` exactly as before. A line's amount includes its share of tax, tip, fees and discount, so it can differ from the sum of its item prices.
- Like every allocation line, it can't be edited after saving; a mistake is fixed with a correction.

## 18. Today's spending amount (Phase 7, requested by Jeff 2026-12-19; D-015)
Jeff asked that the monthly budget show a per-day amount so Levi can see at a glance what he can spend today.

1. **Spent today** = the same items that make up *used* (§12.10: Levi-cost lines not charged to a fund, plus money fronted for friends, minus friend repayments received), counting only active items dated today that belong to this month's budget.
2. **Start of today** = `available + spent_today`, that is, what was available before anything dated today.
3. **Daily amount** = `if start_of_today ≤ 0 then 0 else floor(start_of_today ÷ days_left)`, with `days_left` as in §7 (today counts). It is fixed for the whole day: spending today does not lower it, so it is an even pace for the rest of the month.
4. **Left today** = `max(0, daily − spent_today)`. **Over today** = `max(0, spent_today − daily)`, shown separately and never as a spendable amount (same rule as the weekly allowance).
5. A future month shows its full-month daily amount (nothing spent yet). A past month has none (null).
6. Tomorrow's amount is recalculated from what is then left, so overspending today lowers every later day a little, and underspending raises them.
7. **What "this week" means:** the weekly allowance (§7) is a rolling 7 days from today, not a calendar week. It is `available × 7 ÷ days_left`, capped at what is left.
8. Like everything in the budget, it counts only what has been entered. A purchase entered tomorrow but dated today changes today's figures after the fact.


## 19. Cash already paid back (Phase 7, requested by Jeff 2027-01-01; D-016)
Parents sometimes hand Levi cash for something they owe him before the settlement. Recording it stops the same amount being paid twice.

1. **What it is.** A payback lowers *parents owe Levi* by the cash handed over. It is not income, not spending, and doesn't touch Levi's budget or savings target.
2. **Who.** Only a parent records or removes one. Levi sees it, is notified, and it is part of what he confirms at settlement.
3. **What it pays for.** A parent chooses one or more amounts still owed: an approved purchase, a starting amount, or the remainder of an earlier settlement. If less cash was given than the total chosen, it fills the oldest first and the rest stays owed.
4. **Limits.** Never more than is still owed on what was chosen, and never more than parents owe Levi in all (a refund can make that smaller). Items waiting for approval can't be paid back until approved. Cash the other way (Levi paying parents early) is not covered.
5. **Gross, not net.** A payback pays what *parents* owe. If Levi also owes his parents, that amount is unchanged and stays due in full at the settlement.
6. **Settlement.** A payback counts on the date of the purchase it paid for (`entry_date`), so a settlement includes both or neither, whatever day the cash moved (`paid_on`). It is settled once, like any obligation. Recording or removing one while a settlement is open clears both confirmations. It is refused if the payments already recorded on the open settlement would then be too much, because that is usually the same cash entered twice.
7. **Corrections.** If the purchase is later corrected, the payback follows the corrected purchase and only the difference is owed. If the purchase is voided or lowered below what was paid, the extra lowers what parents owe Levi elsewhere, or becomes an amount Levi owes back through the net. If a correction moves the purchase to a date after an open settlement's cut-off, the payback still counts in that settlement and the purchase in the next; the two together remain exact.
8. **Mistakes.** A payback is never edited. A parent removes it with a reason and records it again; the history is kept.

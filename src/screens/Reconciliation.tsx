// Family reconciliation (spec §18), employment deduction (§7) and the parents' card statement check (§19).
// The database does every calculation and enforces every rule (FINANCIAL_MODEL §14); this screen shows the numbers
// and sends what a person decides.
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  loadPaybacks, loadPayments, loadPeriods, loadUnappliedPay, rpc, today,
  type Balances, type Expense, type Payback, type PaybackOption, type PayRecord, type Period, type Refs, type SettlementLine, type SettlementPayment,
  type SettlementSummary, type StatementCharge,
} from '../lib/api'
import { centsToInput, formatCents, parseCents } from '../lib/money'
import { ExpenseForm } from './ExpenseForm'
import { Paybacks } from './Paybacks'

const STATE: Record<string, string> = {
  pending_approvals: 'Waiting for parent approvals', needs_attention: 'Needs attention', ready: 'Ready to confirm',
  pending_parent: 'Levi confirmed; waiting for a parent', pending_levi: 'A parent confirmed; waiting for Levi',
  complete: 'Complete', partial: 'Partly paid; the rest carried forward', cancelled: 'Cancelled',
}
const METHOD: Record<string, string> = { employment_deduction: 'Taken from pay', cash: 'Cash', other: 'Other' }
const KIND: Record<string, string> = { line: '', entry: 'Balance entry', carryforward: 'Carried forward', reversal: 'Correction to an earlier settlement' }
const owes = (d: string) => (d === 'levi_owes_parents' ? 'Levi owes parents' : d === 'parents_owe_levi' ? 'Parents owe Levi' : 'Even')

export function Reconciliation({ refs, isParent, onChanged }: { refs: Refs; isParent: boolean; onChanged: () => void }) {
  const [bal, setBal] = useState<Balances | null>(null)
  const [sum, setSum] = useState<SettlementSummary | null | undefined>(undefined)
  const [lines, setLines] = useState<SettlementLine[]>([])
  const [payments, setPayments] = useState<SettlementPayment[]>([])
  const [periods, setPeriods] = useState<Period[]>([])
  const [pay, setPay] = useState<PayRecord[]>([])
  const [paybacks, setPaybacks] = useState<Payback[]>([])
  const [owed, setOwed] = useState<PaybackOption[]>([])
  const [msg, setMsg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const [b, s, p, u, pb, o] = await Promise.all([rpc.balances(), rpc.settlementSummary(null), loadPeriods(), loadUnappliedPay(), loadPaybacks(), rpc.paybackOptions()])
      setBal(b); setSum(s); setPeriods(p); setPay(u); setPaybacks(pb); setOwed(o)
      if (s) {
        const [l, py] = await Promise.all([rpc.settlementLines(s.period_id), loadPayments(s.period_id)])
        setLines(l); setPayments(py)
      } else { setLines([]); setPayments([]) }
    } catch (e) { setError((e as Error).message) }
  }, [])
  useEffect(() => { void load() }, [load])

  /** Returns whether it worked, so a form knows when to close. */
  async function run(fn: () => Promise<unknown>, done: string | ((r: unknown) => string)): Promise<boolean> {
    setError(null); setMsg(null); setBusy(true)
    try { const r = await fn(); setMsg(typeof done === 'string' ? done : done(r)); await load(); onChanged(); return true }
    catch (e) { setError((e as Error).message); return false }
    finally { setBusy(false) }
  }

  return (
    <section className="recon">
      {msg && <p role="status" className="ok">{msg}</p>}
      {error && <p role="alert" className="error">{error}</p>}
      {bal && <BalanceCard bal={bal} paidBack={-paybacks.reduce((a, p) => a + p.amount_cents, 0)} />}
      {bal && <Paybacks paybacks={paybacks} options={owed} bal={bal} isParent={isParent} busy={busy} run={run} />}
      {sum === undefined && <p>Loading…</p>}
      {sum === null && <NoOpen isParent={isParent} busy={busy} onOpen={(d, l) => run(() => rpc.openSettlement(d, l), 'Settlement started.')} />}
      {sum && <OpenSettlement sum={sum} lines={lines} payments={payments} pay={pay} isParent={isParent} busy={busy} run={run} />}
      <RecordPay run={run} busy={busy} suggested={sum && sum.net_direction === 'levi_owes_parents' ? sum.remaining_cents : 0} />
      <History periods={periods.filter((p) => p.status !== 'open')} />
      {isParent && <StatementCheck refs={refs} run={run} busy={busy} />}
    </section>
  )
}

function BalanceCard({ bal, paidBack }: { bal: Balances; paidBack: number }) {
  const pending = bal.levi_owes_parents_pending + bal.parents_owe_levi_pending
  return (
    <div className="group card">
      <h3>Family balance (not yet settled)</h3>
      <dl className="nums">
        <dt>Levi owes parents</dt><dd>{formatCents(bal.levi_owes_parents_approved)}</dd>
        <dt>Parents owe Levi</dt><dd>{formatCents(bal.parents_owe_levi_approved)}</dd>
        <dt><strong>Net</strong></dt><dd><strong>{bal.net_direction === 'even' ? 'Even' : `${owes(bal.net_direction)} ${formatCents(bal.net_cents)}`}</strong></dd>
      </dl>
      {paidBack > 0 && <p className="hint">{formatCents(paidBack)} already paid back to Levi in cash is taken off what parents owe.</p>}
      {pending !== 0 && (
        <p className="hint">Not counted yet (waiting for a parent's approval): Levi owes {formatCents(bal.levi_owes_parents_pending)},
          parents owe {formatCents(bal.parents_owe_levi_pending)}.</p>
      )}
    </div>
  )
}

function NoOpen({ isParent, busy, onOpen }: { isParent: boolean; busy: boolean; onOpen: (date: string, label: string | null) => void }) {
  const [date, setDate] = useState(today())
  const [label, setLabel] = useState('')
  if (!isParent) return <p className="hint">No settlement is open. A parent starts one when it's time to square up.</p>
  return (
    <form className="group card" onSubmit={(e) => { e.preventDefault(); onOpen(date, label.trim() || null) }}>
      <h3>Start a settlement</h3>
      <p className="hint">Everything approved up to the cut-off date is included. Later items wait for the next one.</p>
      <div className="row">
        <label>Cut-off date<input type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} required /></label>
        <label>Name (optional)<input value={label} placeholder="e.g. December" onChange={(e) => setLabel(e.target.value)} /></label>
      </div>
      <button disabled={busy}>Start settlement</button>
    </form>
  )
}

export type Run = (fn: () => Promise<unknown>, done: string | ((r: unknown) => string)) => Promise<boolean>

function OpenSettlement({ sum, lines, payments, pay, isParent, busy, run }: {
  sum: SettlementSummary; lines: SettlementLine[]; payments: SettlementPayment[]; pay: PayRecord[]
  isParent: boolean; busy: boolean; run: Run
}) {
  const leviLines = lines.filter((l) => l.direction === 'levi_owes_parents')
  const parentLines = lines.filter((l) => l.direction === 'parents_owe_levi')
  const iConfirmed = isParent ? sum.parent_confirmed_by != null : sum.levi_confirmed
  const blockers: string[] = []
  if (sum.pending_count > 0) blockers.push(`${sum.pending_count} item(s) up to the cut-off still need a parent's approval (see Activity).`)
  if (sum.unapplied_deduction_cents > 0) blockers.push(`${formatCents(sum.unapplied_deduction_cents)} was taken from Levi's pay but isn't applied yet. Add it as a payment below.`)
  if (!sum.payments_ok) blockers.push('The payments no longer match what is owed. Remove and re-enter them.')
  const carry = sum.net_cents - sum.paid_cents

  return (
    <div className="group card">
      <h3>{sum.label} <span className={`badge st-${sum.state}`}>{STATE[sum.state] ?? sum.state}</span></h3>
      <p className="hint">Includes approved items up to {sum.cutoff_date}, plus anything carried or corrected from earlier settlements.</p>
      <dl className="nums">
        <dt>Levi owes parents</dt><dd>{formatCents(sum.levi_owes_cents)}</dd>
        <dt>Parents owe Levi</dt><dd>{formatCents(sum.parents_owe_cents)}</dd>
        <dt><strong>Net</strong></dt><dd><strong>{sum.net_direction === 'even' ? 'Even' : `${owes(sum.net_direction)} ${formatCents(sum.net_cents)}`}</strong></dd>
        <dt>Paid so far</dt><dd>{formatCents(sum.paid_cents)}</dd>
        <dt>Still owed</dt><dd>{formatCents(sum.remaining_cents)}</dd>
      </dl>
      {(sum.pending_levi_owes_cents !== 0 || sum.pending_parents_owe_cents !== 0) && (
        <p className="hint">Waiting for approval (not included): Levi owes {formatCents(sum.pending_levi_owes_cents)}, parents owe {formatCents(sum.pending_parents_owe_cents)}.</p>
      )}
      {sum.rejected_count > 0 && <p className="hint">{sum.rejected_count} rejected item(s) are not included until corrected.</p>}
      {sum.unprocessed_receipts > 0 && <p className="hint">{sum.unprocessed_receipts} receipt(s) in the inbox are not confirmed yet. They can wait for the next settlement.</p>}
      {blockers.length > 0 && <ul className="issues">{blockers.map((b) => <li key={b}>{b}</li>)}</ul>}

      <LineList title={`Levi owes parents (${leviLines.length})`} lines={leviLines} />
      <LineList title={`Parents owe Levi (${parentLines.length})`} lines={parentLines} />

      <h4>Payments</h4>
      {payments.length === 0 && <p className="hint">None yet.</p>}
      <ul className="plain">
        {payments.map((p) => (
          <li key={p.id}>{p.paid_on} · {METHOD[p.method]} · {formatCents(p.amount_cents)}{p.note ? ` · ${p.note}` : ''}
            <button className="link" disabled={busy} onClick={() => { const r = prompt('Why remove this payment?'); if (r) void run(() => rpc.voidPayment(p.id, r), 'Payment removed.') }}>Remove</button>
          </li>
        ))}
      </ul>
      {sum.net_direction !== 'even' && sum.remaining_cents > 0 && <AddPayment key={pay.map((p) => p.id).join() + sum.remaining_cents} sum={sum} pay={pay} busy={busy} run={run} />}

      <h4>Confirm</h4>
      <p>
        {sum.net_direction === 'even' ? 'Nothing is owed either way.' : <>{owes(sum.net_direction)} {formatCents(sum.net_cents)}, paid {formatCents(sum.paid_cents)}.</>}
        {carry > 0 && <> {formatCents(carry)} carries to the next settlement.</>}
      </p>
      <p className="hint">Levi: {sum.levi_confirmed ? 'confirmed' : 'not yet'} · Parent: {sum.parent_confirmed_by ? `confirmed (${sum.parent_confirmed_by})` : 'not yet'}.
        Any change clears both confirmations.</p>
      <div className="actions">
        <button disabled={busy || iConfirmed || blockers.length > 0}
          onClick={() => run(() => rpc.confirmSettlement(sum.period_id, sum.fingerprint),
                             (r) => r === 'complete' || r === 'partial' ? 'Settlement complete.' : 'Confirmed. Waiting for the other side.')}>
          {iConfirmed ? 'You confirmed this' : 'Confirm this settlement'}
        </button>
        {isParent && <button className="secondary" disabled={busy}
          onClick={() => { const r = prompt('Why cancel this settlement? Nothing is settled.'); if (r) void run(() => rpc.cancelSettlement(sum.period_id, r), 'Settlement cancelled.') }}>Cancel settlement</button>}
      </div>
    </div>
  )
}

/** Its description already says "Paid back in cash"; the generic "Balance entry" label would only confuse. */
const isPayback = (l: SettlementLine) => l.kind === 'entry' && l.amount_cents < 0 && !!l.description?.startsWith('Paid back in cash')

function LineList({ title, lines }: { title: string; lines: SettlementLine[] }) {
  if (lines.length === 0) return null
  return (
    <details className="read">
      <summary>{title}: {formatCents(lines.reduce((a, l) => a + l.amount_cents, 0))}</summary>
      <ul className="plain">
        {lines.map((l) => (
          <li key={l.obligation_key}>
            {l.effect_date} · {l.description ?? ''} · <strong>{formatCents(l.amount_cents)}</strong>
            {KIND[l.kind] && !isPayback(l) ? ` · ${KIND[l.kind]}` : ''}{l.has_receipt === false ? ' · no receipt' : ''}
          </li>
        ))}
      </ul>
    </details>
  )
}

function AddPayment({ sum, pay, busy, run }: { sum: SettlementSummary; pay: PayRecord[]; busy: boolean; run: Run }) {
  const canDeduct = sum.net_direction === 'levi_owes_parents'
  const [method, setMethod] = useState(canDeduct && pay.length ? 'employment_deduction' : 'cash')
  const [incomeId, setIncomeId] = useState(pay[0]?.id ?? '')
  const [amount, setAmount] = useState(centsToInput(sum.remaining_cents))
  const [date, setDate] = useState(today())
  const [note, setNote] = useState('')
  const inc = pay.find((p) => p.id === incomeId)
  const cents = method === 'employment_deduction' ? inc?.family_deduction_cents ?? null : parseCents(amount)
  return (
    <form className="pay" onSubmit={(e) => {
      e.preventDefault()
      if (cents == null || cents <= 0) return
      void run(() => rpc.recordPayment({ period_id: sum.period_id, method, amount_cents: cents, paid_on: method === 'employment_deduction' && inc ? inc.income_date : date,
                                         income_id: method === 'employment_deduction' ? incomeId : null, note: note.trim() || null }), 'Payment recorded.')
    }}>
      <div className="row">
        <label>How
          <select value={method} onChange={(e) => setMethod(e.target.value)}>
            {canDeduct && <option value="employment_deduction">Taken from Levi's pay</option>}
            <option value="cash">{canDeduct ? 'Cash from Levi' : 'Cash to Levi'}</option>
            <option value="other">Other (say how)</option>
          </select>
        </label>
        {method === 'employment_deduction' ? (
          <label>Pay record
            <select value={incomeId} onChange={(e) => setIncomeId(e.target.value)} required>
              <option value="">Choose…</option>
              {pay.map((p) => <option key={p.id} value={p.id}>{p.pay_period ?? p.income_date}: {formatCents(p.family_deduction_cents)} deducted</option>)}
            </select>
          </label>
        ) : (
          <>
            <label>Amount<input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required /></label>
            <label>Date<input type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} required /></label>
          </>
        )}
      </div>
      {method === 'employment_deduction' && pay.length === 0 && <p className="hint">Record Levi's pay below first, with the amount deducted.</p>}
      {method === 'other' && <label>How was it paid?<input value={note} onChange={(e) => setNote(e.target.value)} required /></label>}
      <button disabled={busy || cents == null || cents <= 0}>Record payment</button>
    </form>
  )
}

function RecordPay({ run, busy, suggested }: { run: Run; busy: boolean; suggested: number }) {
  const [open, setOpen] = useState(false)
  const [period, setPeriod] = useState('')
  const [date, setDate] = useState(today())
  const [gross, setGross] = useState('')
  const [ded, setDed] = useState('')
  const g = parseCents(gross), d = ded.trim() ? parseCents(ded) : 0
  if (!open) return <button className="secondary" onClick={() => { setDed(suggested > 0 ? centsToInput(suggested) : ''); setOpen(true) }}>Record Levi's pay</button>
  return (
    <form className="group card" onSubmit={(e) => {
      e.preventDefault()
      if (g == null || d == null) return
      void run(() => rpc.recordPay({ income_date: date, pay_period: period.trim(), gross_cents: g, family_deduction_cents: d }), 'Pay recorded.')
        .then(() => setOpen(false))
    }}>
      <h3>Record Levi's pay</h3>
      <p className="hint">Enter pay before any family deduction. The 33% savings target is based on this amount. A deduction is a payment toward what Levi owes, not an expense.</p>
      <div className="row">
        <label>Pay period<input value={period} placeholder="e.g. Dec 2026" onChange={(e) => setPeriod(e.target.value)} required /></label>
        <label>Pay date<input type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} required /></label>
        <label>Pay before deduction<input inputMode="decimal" value={gross} onChange={(e) => setGross(e.target.value)} required /></label>
        <label>Kept for family<input inputMode="decimal" value={ded} placeholder="0.00" onChange={(e) => setDed(e.target.value)} /></label>
      </div>
      {g != null && d != null && <p>Levi receives {formatCents(g - d)}.</p>}
      <div className="actions">
        <button disabled={busy || g == null || g <= 0 || d == null || d < 0 || d > g}>Save pay</button>
        <button type="button" className="link" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </form>
  )
}

function History({ periods }: { periods: Period[] }) {
  const [open, setOpen] = useState<number | null>(null)
  const [lines, setLines] = useState<SettlementLine[]>([])
  const [sum, setSum] = useState<SettlementSummary | null>(null)
  useEffect(() => {
    if (open == null) return
    void Promise.all([rpc.settlementLines(open), rpc.settlementSummary(open)]).then(([l, s]) => { setLines(l); setSum(s) })
  }, [open])
  if (periods.length === 0) return null
  return (
    <div className="group">
      <h3>Past settlements</h3>
      <ul className="txns">
        {periods.map((p) => (
          <li key={p.id}>
            <div className="top">
              <strong>{p.label}</strong>
              <span>{p.status === 'cancelled' ? 'Cancelled' : p.net_direction === 'even' ? 'Even' : `${owes(p.net_direction ?? '')} ${formatCents(p.net_cents ?? 0)}`}</span>
            </div>
            {p.status === 'completed' && <div className="sub">Paid {formatCents(p.paid_cents ?? 0)}{(p.carried_cents ?? 0) > 0 ? ` · ${formatCents(p.carried_cents!)} carried forward` : ''} · completed {p.completed_at?.slice(0, 10)}</div>}
            {p.status === 'cancelled' && <div className="sub">{p.cancel_reason}</div>}
            {p.status === 'completed' && <button className="link" onClick={() => setOpen(open === p.id ? null : p.id)}>{open === p.id ? 'Hide items' : 'Show items'}</button>}
            {open === p.id && sum && (
              <>
                {sum.adjusted_later && <p className="hint">Something here was corrected later; the correction is in a later settlement.</p>}
                <p className="hint">Confirmed by Levi and {sum.parent_confirmed_by ?? 'a parent'}.</p>
                <LineList title="Levi owed parents" lines={lines.filter((l) => l.direction === 'levi_owes_parents')} />
                <LineList title="Parents owed Levi" lines={lines.filter((l) => l.direction === 'parents_owe_levi')} />
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

const RESULT: Record<string, string> = { matched: 'Matches', different: 'Different', not_on_statement: 'Not on statement yet', cleared: 'Unchecked' }

function StatementCheck({ refs, run, busy }: { refs: Refs; run: Run; busy: boolean }) {
  const now = today()
  const [from, setFrom] = useState(now.slice(0, 8) + '01')
  const [to, setTo] = useState(now)
  const [rows, setRows] = useState<StatementCharge[] | null>(null)
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const cardRefs = useMemo(() => ({ ...refs, methods: refs.methods.filter((m) => m.kind === 'parent_credit') }), [refs])

  const load = useCallback(async () => {
    try { setRows(await rpc.statementCharges(from, to)); setError(null) } catch (e) { setError((e as Error).message) }
  }, [from, to])
  useEffect(() => { void load() }, [load])
  const act = (fn: () => Promise<unknown>, done: string) => run(fn, done).then(load)

  const unchecked = rows?.filter((r) => !r.check_result || r.check_result === 'cleared').length ?? 0
  const missing = rows?.filter((r) => !r.receipt_id).length ?? 0
  return (
    <div className="group card">
      <h3>Card statement check</h3>
      <p className="hint">Compare these with your card statement. Nothing is marked as matching until you mark it.</p>
      <div className="row">
        <label>From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label>To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
      </div>
      {error && <p role="alert" className="error">{error}</p>}
      {rows && <p className="hint">{rows.length} charge(s) · {unchecked} not checked · {missing} without a receipt</p>}
      <ul className="txns">
        {rows?.map((r) => (
          <li key={r.transaction_id}>
            <div className="top"><strong>{r.merchant}</strong><span>{r.txn_date}</span><span className="a">{formatCents(r.total_cents)}</span></div>
            <div className="sub">{r.method_nickname} · {r.receipt_id ? 'receipt on file' : 'no receipt'}{r.approval === 'pending' ? ' · waiting for approval' : ''}
              {r.check_result && r.check_result !== 'cleared' ? ` · ${RESULT[r.check_result]}` : ''}
              {r.difference_cents ? ` (statement ${formatCents(r.statement_amount_cents!)}, ${r.difference_cents > 0 ? '+' : ''}${formatCents(r.difference_cents)})` : ''}
              {r.check_note ? ` · ${r.check_note}` : ''}{r.needs_recheck ? ' · changed since checked; check again' : ''}</div>
            <div className="actions">
              <button className="link" disabled={busy} onClick={() => act(() => rpc.checkCharge(r.transaction_id, 'matched', null, r.total_cents, null), 'Marked as matching.')}>Matches</button>
              <button className="link" disabled={busy} onClick={() => {
                const amt = prompt('Amount on the statement?', centsToInput(r.total_cents)); const c = amt ? parseCents(amt) : null
                const note = c != null ? prompt('What is different? (for example "tip added")') : null
                if (c != null && note) void act(() => rpc.checkCharge(r.transaction_id, 'different', null, c, note), 'Difference recorded. Correct the expense if Levi should be charged the statement amount.')
              }}>Different amount</button>
              <button className="link" disabled={busy} onClick={() => act(() => rpc.checkCharge(r.transaction_id, 'not_on_statement', null, null, null), 'Marked as not on the statement yet.')}>Not on statement</button>
            </div>
          </li>
        ))}
      </ul>
      {!adding && <button className="secondary" onClick={() => setAdding(true)} disabled={cardRefs.methods.length === 0}>Add a charge that's missing here</button>}
      {adding && (
        <>
          <h4>Charge on the statement with no expense yet</h4>
          <p className="hint">It's saved as approved and matched. When Levi's receipt turns up, attach it to this expense; no second expense is created.</p>
          <ExpenseForm refs={cardRefs} isParent submitLabel="Add charge" start={{}}
            onSubmit={async (e: Expense) => { await rpc.addStatementCharge(e); setAdding(false); await act(async () => {}, 'Charge added.') }} />
          <button className="link" onClick={() => setAdding(false)}>Cancel</button>
        </>
      )}
    </div>
  )
}

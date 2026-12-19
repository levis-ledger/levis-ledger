// Savings tab (spec §9, §10, §11, §20): monthly budget and month end, planned spending funds, long-term savings,
// investments and the savings target. Levi decides all of these; parents can see them but not change them (spec §5).
// The database enforces every rule and does every calculation (FINANCIAL_MODEL §7–9).
import { useCallback, useEffect, useState } from 'react'
import { ApiError, today } from '../lib/api'
import { centsToInput, formatCents, parseCents } from '../lib/money'
import { addMonths, monthEnd, monthLabel, reports, thisMonth, type BudgetStatus, type FundBalance, type PotBalance, type SavingsProgress } from '../lib/reports'
import { supabase } from '../lib/supabase'
import { Progress } from './Dashboard'

async function call(fn: string, args: object): Promise<unknown> {
  const r = await supabase.rpc(fn, args)
  if (r.error) throw new ApiError(r.error.message)
  return r.data
}
function amount(s: string, what = 'amount'): number {
  const c = parseCents(s)
  if (c == null || c <= 0) throw new Error(`Enter the ${what} in dollars, for example 25 or 25.50.`)
  return c
}

type Run = (fn: () => Promise<unknown>, done: string) => Promise<void>

export function Savings({ isParent, onChanged }: { isParent: boolean; onChanged: () => void }) {
  const [month, setMonth] = useState(thisMonth())
  const [budget, setBudget] = useState<BudgetStatus | null>(null)
  const [prev, setPrev] = useState<BudgetStatus | null>(null)
  const [funds, setFunds] = useState<FundBalance[]>([])
  const [pots, setPots] = useState<PotBalance[]>([])
  const [progress, setProgress] = useState<SavingsProgress | null>(null)
  const [rate, setRate] = useState<{ effective_from: string; rate_bp: number }[]>([])
  const [msg, setMsg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const y = today().slice(0, 4)
      const [b, p, f, s, g, r] = await Promise.all([reports.budget(month), reports.budget(addMonths(month, -1)), reports.funds(), reports.pots(),
        reports.savingsProgress(`${y}-01-01`, `${y}-12-31`),
        supabase.from('savings_target_rates').select('effective_from,rate_bp').order('effective_from', { ascending: false })])
      if (r.error) throw new Error(r.error.message)
      setBudget(b); setPrev(p); setFunds(f); setPots(s); setProgress(g); setRate(r.data)
    } catch (e) { setError((e as Error).message) }
  }, [month])
  useEffect(() => { void load() }, [load])

  const run: Run = async (fn, done) => {
    setError(null); setMsg(null); setBusy(true)
    try { await fn(); setMsg(done); await load(); onChanged() } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  const canEdit = !isParent
  const openFunds = funds.filter((f) => f.status === 'open')
  const savingsPots = pots.filter((p) => p.kind === 'savings')
  const investPots = pots.filter((p) => p.kind === 'investment')
  const current = rate.find((r) => r.effective_from <= today())

  return (
    <section className="savings">
      {isParent && <p className="hint">Levi sets his budget, savings and funds. You can see them here.</p>}
      {msg && <p role="status" className="ok">{msg}</p>}
      {error && <p role="alert" className="error">{error}</p>}

      <h3>Monthly budget</h3>
      <div className="seg" role="group" aria-label="Month">
        {[addMonths(thisMonth(), -1), thisMonth(), addMonths(thisMonth(), 1)].map((m) => (
          <button key={m} aria-pressed={m === month} onClick={() => setMonth(m)}>{monthLabel(m)}</button>
        ))}
      </div>
      {budget && <BudgetCard b={budget} />}
      {budget && budget.held_savings > 0 && <HoldCard b={budget} canEdit={canEdit} funds={openFunds} pots={pots} run={run} busy={busy} />}
      {canEdit && budget && !budget.closed && <SetBudget month={month} b={budget} run={run} busy={busy} />}
      {canEdit && <MonthEnd b={prev && !prev.closed && prev.budget_set ? prev : budget && !budget.closed && budget.days_left <= 1 && budget.budget_set ? budget : null}
                            funds={openFunds} pots={pots.filter((p) => p.kind === 'savings')} run={run} busy={busy} />}

      <h3>Planned spending funds</h3>
      <p className="hint">Money set aside from your budget for something planned. It is not spending and not savings until you use or move it.</p>
      {openFunds.length === 0 && <p className="hint">No funds yet.</p>}
      <ul className="plain cards">{openFunds.map((f) => (
        <li key={f.fund_id} className="card">
          <div className="top"><strong>{f.name}</strong><span className="num">{formatCents(f.balance)}</span></div>
          {f.target_cents != null && <><Progress value={f.contributed} max={f.target_cents} label={`${f.name} toward its target`} />
            <span className="hint">Put in {formatCents(f.contributed)} of {formatCents(f.target_cents)} · spent {formatCents(f.spent)}</span></>}
          {f.target_cents == null && <span className="hint">Put in {formatCents(f.contributed)} · spent {formatCents(f.spent)}</span>}
          {canEdit && <FundActions f={f} funds={openFunds} pots={savingsPots} run={run} busy={busy} />}
        </li>))}</ul>
      {canEdit && <NewFund run={run} busy={busy} />}
      {funds.some((f) => f.status === 'closed') && <p className="hint">Closed: {funds.filter((f) => f.status === 'closed').map((f) => f.name).join(', ')}</p>}

      <h3>Long-term savings</h3>
      {progress && current && (
        <div className="card">
          <div className="top"><strong>Target this year</strong><span className="num">{formatCents(progress.actual_cents)} of {formatCents(progress.target_cents)}</span></div>
          <Progress value={progress.actual_cents} max={progress.target_cents} label="Savings toward this year's target" />
          <span className="hint">Target is {current.rate_bp / 100}% of job pay before family deductions; gifts are not included.</span>
          {canEdit && <SetRate run={run} busy={busy} current={current.rate_bp} />}
        </div>
      )}
      <Pots pots={savingsPots} all={pots} kind="savings" canEdit={canEdit} run={run} busy={busy} />

      <h3>Investments</h3>
      <p className="hint">Contributions you record yourself. The app never connects to an account or shows market value.</p>
      <Pots pots={investPots} all={pots} kind="investment" canEdit={canEdit} run={run} busy={busy} />
    </section>
  )
}

function BudgetCard({ b }: { b: BudgetStatus }) {
  if (!b.budget_set) return <p className="hint">No budget set for {monthLabel(b.month)}.</p>
  return (
    <div className="card">
      <dl className="nums">
        <dt>Monthly budget{b.is_partial ? ' (partial month)' : ''}</dt><dd>{formatCents(b.discretionary)}</dd>
        {b.hold_remaining !== 0 && <><dt>In 1/3rd Monthly Savings</dt><dd>-{formatCents(b.hold_remaining)}</dd></>}
        {b.carryforward_in !== 0 && <><dt>Carried from last month</dt><dd>{formatCents(b.carryforward_in)}</dd></>}
        {b.adjustments !== 0 && <><dt>Adjustments</dt><dd>{formatCents(b.adjustments)}</dd></>}
        {b.reserved_to_funds !== 0 && <><dt>Set aside in funds</dt><dd>-{formatCents(b.reserved_to_funds)}</dd></>}
        {b.saved_from_budget !== 0 && <><dt>Moved to savings</dt><dd>-{formatCents(b.saved_from_budget)}</dd></>}
        {b.carryforward_out !== 0 && <><dt>Carried to next month</dt><dd>-{formatCents(b.carryforward_out)}</dd></>}
        <dt><strong>Spendable</strong></dt><dd><strong>{formatCents(b.spendable)}</strong></dd>
        <dt>Your spending</dt><dd>-{formatCents(b.spent)}</dd>
        {b.fronted_for_friends !== 0 && <><dt>Paid for friends (they owe you)</dt><dd>-{formatCents(b.fronted_for_friends)}</dd></>}
        {b.friend_repayments !== 0 && <><dt>Friends paid back</dt><dd>+{formatCents(b.friend_repayments)}</dd></>}
        <dt><strong>{b.deficit > 0 ? 'Over budget' : 'Available'}</strong></dt><dd><strong>{formatCents(b.deficit > 0 ? b.deficit : b.available)}</strong></dd>
        {b.today_left != null && b.days_left > 0 && <><dt>Today</dt><dd>{formatCents(b.today_left)}{(b.today_over ?? 0) > 0 ? ` (over by ${formatCents(b.today_over ?? 0)})` : (b.spent_today ?? 0) !== 0 ? ` of ${formatCents(b.daily_allowance ?? 0)}` : ''}</dd></>}
        {b.weekly_allowance != null && b.days_left > 0 && <><dt>Next 7 days</dt><dd>{formatCents(b.weekly_allowance)}</dd></>}
      </dl>
      {b.spent_pending > 0 && <p className="hint">Spending includes {formatCents(b.spent_pending)} that a parent hasn't approved yet or rejected.</p>}
      <p className="hint">This is a budget, not a bank balance. Money friends or parents owe you isn't counted until it's paid.</p>
      {b.closed && <p className="hint">This month is closed.</p>}
    </div>
  )
}

function SetBudget({ month, b, run, busy }: { month: string; b: BudgetStatus; run: Run; busy: boolean }) {
  const [amt, setAmt] = useState('')
  const [partial, setPartial] = useState(false)
  const [from, setFrom] = useState(today())
  useEffect(() => { setAmt(b.budget_set && !b.is_partial ? centsToInput(b.discretionary) : '') }, [b])
  return (
    <form className="inline" onSubmit={(e) => { e.preventDefault(); void run(() => call('set_monthly_budget',
      { p_month: month, p_amount: amount(amt, 'budget'), p_prorate_from: partial ? from : null }), 'Budget saved.') }}>
      <label>{b.budget_set ? 'Change' : 'Set'} the budget for {monthLabel(month)} (full-month amount)
        <input inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} placeholder="500" /></label>
      <label className="check"><input type="checkbox" checked={partial} onChange={(e) => setPartial(e.target.checked)} /> Starting part-way through the month</label>
      {partial && <label>Starting on<input type="date" value={from} min={month} max={monthEnd(month)} onChange={(e) => setFrom(e.target.value)} /></label>}
      <button type="submit" disabled={busy}>Save budget</button>
    </form>
  )
}

function MonthEnd({ b, funds, pots, run, busy }: { b: BudgetStatus | null; funds: FundBalance[]; pots: PotBalance[]; run: Run; busy: boolean }) {
  const [choices, setChoices] = useState<Record<string, string>>({})
  if (!b || today() < monthEnd(b.month)) return null
  const left = b.available
  if (b.hold_remaining > 0) return (
    <div className="card month-end">
      <h4>Close {monthLabel(b.month)}</h4>
      <p>First move the {formatCents(b.hold_remaining)} still in 1/3rd Monthly Savings (above): to Available, a fund, savings or investments.</p>
    </div>
  )
  const parts = Object.entries(choices).filter(([, v]) => v.trim())
  return (
    <div className="card month-end">
      <h4>Close {monthLabel(b.month)}</h4>
      {left < 0 ? (
        <p>You ended {formatCents(-left)} over budget. That carries into next month.</p>
      ) : (
        <>
          <p>{formatCents(left)} is left. Put some in savings or a fund if you like. The rest carries to next month.</p>
          {[...pots.map((p) => ({ key: `savings:${p.pot_id}`, name: `Save in ${p.name}` })), ...funds.map((f) => ({ key: `fund:${f.fund_id}`, name: `Add to fund ${f.name}` }))].map((c) => (
            <label key={c.key}>{c.name}<input inputMode="decimal" value={choices[c.key] ?? ''} onChange={(e) => setChoices({ ...choices, [c.key]: e.target.value })} /></label>
          ))}
        </>
      )}
      <button disabled={busy} onClick={() => void run(async () => {
        const list = left < 0 ? [] : parts.map(([k, v]) => ({ type: k.split(':')[0], id: Number(k.split(':')[1]), amount_cents: amount(v) }))
        const cf = left < 0 ? left : left - list.reduce((t, c) => t + c.amount_cents, 0)
        if (cf < 0) throw new Error(`Those add up to more than the ${formatCents(left)} left.`)
        await call('close_month', { p_month: b.month, p_carryforward: cf, p_choices: list })
      }, `${monthLabel(b.month)} closed.`)}>Close the month</button>
    </div>
  )
}

function HoldCard({ b, canEdit, funds, pots, run, busy }: { b: BudgetStatus; canEdit: boolean; funds: FundBalance[]; pots: PotBalance[]; run: Run; busy: boolean }) {
  const [to, setTo] = useState('available')
  const [amt, setAmt] = useState('')
  return (
    <div className="card hold">
      <div className="top"><strong>1/3rd Monthly Savings</strong><span className="num">{formatCents(b.hold_remaining)}</span></div>
      <Progress value={b.hold_moved} max={b.held_savings} label="1/3rd Monthly Savings moved so far" />
      <span className="hint">A third of {monthLabel(b.month)}'s budget ({formatCents(b.held_savings)}) is set aside so it isn't spent by accident.
        {b.hold_moved > 0 ? ` ${formatCents(b.hold_moved)} moved so far.` : ''} {canEdit ? 'You decide where it goes.' : 'Levi decides where it goes.'}</span>
      {canEdit && !b.closed && b.hold_remaining > 0 && (
        <form className="inline" onSubmit={(e) => { e.preventDefault(); void run(async () => {
          const c = amount(amt)
          const [k, id] = to.split(':')
          await call('move_hold', { p_month: b.month, p_to: k, p_amount: c, p_target: id ? Number(id) : null })
          setAmt('')
        }, 'Moved.') }}>
          <div className="row">
            <label>Amount<input inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} placeholder={(b.hold_remaining / 100).toFixed(2)} /></label>
            <label>Move to<select value={to} onChange={(e) => setTo(e.target.value)}>
              <option value="available">Available (spend this month)</option>
              {funds.map((f) => <option key={f.fund_id} value={`fund:${f.fund_id}`}>Planned fund: {f.name}</option>)}
              {pots.filter((p) => p.kind === 'savings').map((p) => <option key={p.pot_id} value={`savings:${p.pot_id}`}>Long-term savings: {p.name}</option>)}
              {pots.filter((p) => p.kind === 'investment').map((p) => <option key={p.pot_id} value={`savings:${p.pot_id}`}>Investment: {p.name}</option>)}
            </select></label>
          </div>
          {funds.length + pots.length === 0 && <p className="hint">To move it to a fund, savings or an investment, create one below first.</p>}
          <button type="submit" disabled={busy}>Move</button>
        </form>
      )}
    </div>
  )
}

function FundActions({ f, funds, pots, run, busy }: { f: FundBalance; funds: FundBalance[]; pots: PotBalance[]; run: Run; busy: boolean }) {
  const [act, setAct] = useState<'' | 'add' | 'release' | 'move'>('')
  const [amt, setAmt] = useState('')
  const [to, setTo] = useState('')
  const done = () => { setAct(''); setAmt('') }
  return (
    <>
      <div className="actions">
        <button className="secondary" onClick={() => setAct('add')}>Set aside more</button>
        {f.balance > 0 && <button className="secondary" onClick={() => setAct('release')}>Release to budget</button>}
        {f.balance > 0 && <button className="secondary" onClick={() => setAct('move')}>Move</button>}
        {f.balance === 0 && <button className="secondary" disabled={busy} onClick={() => confirm(`Close ${f.name}?`) && void run(() => call('close_fund', { p_fund: f.fund_id }), 'Fund closed.')}>Close fund</button>}
      </div>
      {act && (
        <form className="inline" onSubmit={(e) => { e.preventDefault(); void run(async () => {
          const c = amount(amt)
          if (act === 'add') await call('fund_contribute', { p_fund: f.fund_id, p_amount: c, p_date: today() })
          else if (act === 'release') await call('fund_release', { p_fund: f.fund_id, p_amount: c, p_date: today() })
          else {
            if (!to) throw new Error('Choose where to move it.')
            const [k, id] = to.split(':')
            await call('fund_transfer', { p_fund: f.fund_id, p_amount: c, p_date: today(), p_to_fund: k === 'fund' ? Number(id) : null, p_to_pot: k === 'pot' ? Number(id) : null })
          }
          done()
        }, 'Saved.') }}>
          <label>{act === 'add' ? 'Amount to set aside from this month\'s budget' : act === 'release' ? 'Amount to give back to this month\'s budget' : 'Amount to move'}
            <input inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} autoFocus /></label>
          {act === 'move' && <label>Move to<select value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">Choose…</option>
            {funds.filter((x) => x.fund_id !== f.fund_id).map((x) => <option key={x.fund_id} value={`fund:${x.fund_id}`}>Fund: {x.name}</option>)}
            {pots.map((p) => <option key={p.pot_id} value={`pot:${p.pot_id}`}>Savings: {p.name}</option>)}
          </select></label>}
          <div className="actions"><button type="submit" disabled={busy}>Save</button><button type="button" className="secondary" onClick={done}>Cancel</button></div>
        </form>
      )}
    </>
  )
}

function NewFund({ run, busy }: { run: Run; busy: boolean }) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(''); const [target, setTarget] = useState(''); const [date, setDate] = useState(''); const [start, setStart] = useState('')
  if (!open) return <button className="secondary" onClick={() => setOpen(true)}>New fund</button>
  return (
    <form className="inline card" onSubmit={(e) => { e.preventDefault(); void run(async () => {
      if (!name.trim()) throw new Error('Name the fund, for example "Christmas gifts".')
      await call('create_fund', { p_name: name.trim(), p_target: target.trim() ? amount(target, 'target') : null, p_target_date: date || null,
                                  p_starting: start.trim() ? amount(start, 'starting balance') : 0 })
      setOpen(false); setName(''); setTarget(''); setDate(''); setStart('')
    }, 'Fund created.') }}>
      <label>Name<input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Universal trip" /></label>
      <div className="row">
        <label>Target (optional)<input inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} /></label>
        <label>By (optional)<input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
      </div>
      <label>Already set aside before today (optional)<input inputMode="decimal" value={start} onChange={(e) => setStart(e.target.value)} /></label>
      <div className="actions"><button type="submit" disabled={busy}>Create fund</button><button type="button" className="secondary" onClick={() => setOpen(false)}>Cancel</button></div>
    </form>
  )
}

function SetRate({ run, busy, current }: { run: Run; busy: boolean; current: number }) {
  const [open, setOpen] = useState(false)
  const [pct, setPct] = useState(String(current / 100)); const [from, setFrom] = useState(today())
  if (!open) return <button className="link small" onClick={() => setOpen(true)}>Change the target percentage</button>
  return (
    <form className="inline" onSubmit={(e) => { e.preventDefault(); void run(async () => {
      const n = Number(pct)
      if (!Number.isFinite(n) || n < 0 || n > 100) throw new Error('Enter a percentage from 0 to 100.')
      await call('set_savings_rate', { p_effective_from: from, p_rate_bp: Math.round(n * 100) }); setOpen(false)
    }, 'Savings target changed. Earlier pay keeps its old target.') }}>
      <div className="row">
        <label>New percentage<input inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value)} /></label>
        <label>Starting<input type="date" value={from} min={today()} onChange={(e) => setFrom(e.target.value)} /></label>
      </div>
      <div className="actions"><button type="submit" disabled={busy}>Save</button><button type="button" className="secondary" onClick={() => setOpen(false)}>Cancel</button></div>
    </form>
  )
}

function Pots({ pots, all, kind, canEdit, run, busy }: { pots: PotBalance[]; all: PotBalance[]; kind: 'savings' | 'investment'; canEdit: boolean; run: Run; busy: boolean }) {
  const [act, setAct] = useState<{ pot: number; kind: 'contribution' | 'withdrawal' | 'transfer' } | null>(null)
  const [amt, setAmt] = useState(''); const [date, setDate] = useState(today()); const [fromBudget, setFromBudget] = useState(false); const [to, setTo] = useState('')
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState(''); const [target, setTarget] = useState(''); const [opening, setOpening] = useState('')
  const word = kind === 'savings' ? 'savings goal' : 'investment account'
  return (
    <>
      {pots.length === 0 && <p className="hint">No {word}s yet.</p>}
      <ul className="plain cards">{pots.map((p) => (
        <li key={p.pot_id} className="card">
          <div className="top"><strong>{p.name}</strong><span className="num">{formatCents(p.balance)}</span></div>
          {p.target_cents != null && <><Progress value={p.balance} max={p.target_cents} label={`${p.name} toward its goal`} />
            <span className="hint">Goal {formatCents(p.target_cents)}</span></>}
          {canEdit && (
            <div className="actions">
              <button className="secondary" onClick={() => setAct({ pot: p.pot_id, kind: 'contribution' })}>Add</button>
              {p.balance > 0 && <button className="secondary" onClick={() => setAct({ pot: p.pot_id, kind: 'withdrawal' })}>Take out</button>}
              {p.balance > 0 && all.length > 1 && <button className="secondary" onClick={() => setAct({ pot: p.pot_id, kind: 'transfer' })}>Move</button>}
            </div>
          )}
          {act?.pot === p.pot_id && (
            <form className="inline" onSubmit={(e) => { e.preventDefault(); void run(async () => {
              const c = amount(amt)
              if (act.kind === 'transfer') {
                if (!to) throw new Error('Choose where to move it.')
                await call('savings_transfer', { p_from: p.pot_id, p_to: Number(to), p_amount: c, p_date: date })
              } else {
                await call('savings_move', { p_pot: p.pot_id, p_kind: act.kind, p_amount: c, p_date: date, p_from_budget: act.kind === 'contribution' && fromBudget })
              }
              setAct(null); setAmt(''); setFromBudget(false)
            }, 'Saved.') }}>
              <div className="row">
                <label>Amount<input inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} autoFocus /></label>
                <label>Date<input type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} /></label>
              </div>
              {act.kind === 'contribution' && <label className="check"><input type="checkbox" checked={fromBudget} onChange={(e) => setFromBudget(e.target.checked)} /> Take it from this month's spending budget</label>}
              {act.kind === 'transfer' && <label>Move to<select value={to} onChange={(e) => setTo(e.target.value)}>
                <option value="">Choose…</option>
                {all.filter((x) => x.pot_id !== p.pot_id).map((x) => <option key={x.pot_id} value={x.pot_id}>{x.kind === 'investment' ? 'Investment' : 'Savings'}: {x.name}</option>)}
              </select></label>}
              <div className="actions"><button type="submit" disabled={busy}>Save</button><button type="button" className="secondary" onClick={() => setAct(null)}>Cancel</button></div>
            </form>
          )}
        </li>))}</ul>
      {canEdit && !creating && <button className="secondary" onClick={() => setCreating(true)}>New {word}</button>}
      {canEdit && creating && (
        <form className="inline card" onSubmit={(e) => { e.preventDefault(); void run(async () => {
          if (!name.trim()) throw new Error(`Name the ${word}.`)
          await call('create_savings_pot', { p_kind: kind, p_name: name.trim(), p_target: target.trim() ? amount(target, 'goal') : null,
                                             p_opening: opening.trim() ? amount(opening, 'opening balance') : 0, p_opening_date: today() })
          setCreating(false); setName(''); setTarget(''); setOpening('')
        }, 'Created.') }}>
          <label>Name<input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder={kind === 'savings' ? 'Future home' : 'Roth IRA'} /></label>
          {kind === 'savings' && <label>Goal (optional)<input inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} /></label>}
          <label>Balance it already has (optional, not counted as new saving)<input inputMode="decimal" value={opening} onChange={(e) => setOpening(e.target.value)} /></label>
          <div className="actions"><button type="submit" disabled={busy}>Create</button><button type="button" className="secondary" onClick={() => setCreating(false)}>Cancel</button></div>
        </form>
      )}
    </>
  )
}

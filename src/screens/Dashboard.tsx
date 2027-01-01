// Home dashboards (spec §20). Levi: what he can spend, what is owed each way, savings, receipts to process, recent activity.
// Parents: what needs their approval, family balances, the current settlement and statement check, then the same summary.
// Every number comes from a database function; nothing is calculated here except adding labels.
import { useEffect, useState } from 'react'
import { rpc, today, type Balances, type SettlementSummary } from '../lib/api'
import { formatCents } from '../lib/money'
import { monthLabel, reports, thisMonth, type BudgetStatus, type SavingsProgress } from '../lib/reports'
import { supabase } from '../lib/supabase'

type Recent = { id: string; txn_date: string; merchant: string; total_cents: number; approval: string }
type Data = {
  budget: BudgetStatus | null; bal: Balances; savings: SavingsProgress; longTerm: number; receiptsWaiting: number
  pendingApprovals: number; settlement: SettlementSummary | null; recent: Recent[]
}
export type Go = (to: 'Activity' | 'Savings' | 'Reconciliation' | 'Reports' | 'Add') => void

const WARN: Record<number, string> = { 75: '75% of this month\'s budget used', 90: '90% of this month\'s budget used', 100: 'Budget used up' }

export function Dashboard({ isParent, tick, go }: { isParent: boolean; tick: number; go: Go }) {
  const [d, setD] = useState<Data | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const m = thisMonth()
    void (async () => {
      try {
        const [budget, bal, savings, pots, inbox, pend, settlement, recent] = await Promise.all([
          reports.budget(m), rpc.balances(), reports.savingsProgress(`${m.slice(0, 4)}-01-01`, today()), reports.pots(),
          supabase.from('receipt_inbox').select('id', { count: 'exact', head: true })
            .in('state', ['extracted', 'needs_review', 'possible_duplicate', 'failed', 'received', 'queued', 'processing']),
          supabase.from('transactions').select('id', { count: 'exact', head: true }).eq('status', 'active').eq('approval', 'pending'),
          rpc.settlementSummary(null),
          supabase.from('transactions').select('id,txn_date,merchant,total_cents,approval').eq('status', 'active')
            .order('txn_date', { ascending: false }).order('created_at', { ascending: false }).limit(5),
        ])
        if (inbox.error || pend.error || recent.error) throw new Error((inbox.error ?? pend.error ?? recent.error)!.message)
        setD({ budget, bal, savings, longTerm: pots.filter((p) => p.kind === 'savings').reduce((s, p) => s + p.balance, 0),
               receiptsWaiting: inbox.count ?? 0, pendingApprovals: pend.count ?? 0, settlement, recent: recent.data as Recent[] })
        setError(null)
      } catch (e) { setError((e as Error).message) }
    })()
  }, [tick])

  if (error) return <p role="alert" className="error">Couldn't load the summary: {error}</p>
  if (!d) return <p className="hint">Loading summary…</p>
  const b = d.budget

  const parentBlock = isParent && (
    <div className="tiles">
      <button className={`tile action${d.pendingApprovals ? ' attention' : ''}`} onClick={() => go('Activity')}>
        <span className="label">Waiting for your approval</span>
        <span className="big-num">{d.pendingApprovals}</span>
        <span className="sub">{d.pendingApprovals ? 'Review and approve in Activity' : 'Nothing to approve'}</span>
      </button>
      <button className="tile action" onClick={() => go('Reconciliation')}>
        <span className="label">Monthly settlement</span>
        <span className="big-num small">{d.settlement ? d.settlement.label : 'None open'}</span>
        <span className="sub">{d.settlement ? `${formatCents(d.settlement.remaining_cents)} left to settle` : 'Start one in Reconciliation'}</span>
      </button>
    </div>
  )

  return (
    <section className="dash" aria-label="Summary">
      {parentBlock}
      <div className="tiles">
        <div className={`tile${b && b.deficit > 0 ? ' attention' : ''}`}>
          <span className="label">Available in {monthLabel(thisMonth())}</span>
          {!b || !b.budget_set ? (
            <>
              <span className="big-num small">No budget set</span>
              {!isParent && <button className="link small" onClick={() => go('Savings')}>Set this month's budget</button>}
            </>
          ) : b.deficit > 0 ? (
            <>
              <span className="big-num">{formatCents(0)}</span>
              <span className="sub warn">Over budget by {formatCents(b.deficit)}</span>
            </>
          ) : (
            <>
              <span className="big-num">{formatCents(b.available)}</span>
              <span className="sub">of {formatCents(b.spendable)} · {b.days_left} day{b.days_left === 1 ? '' : 's'} left</span>
            </>
          )}
          {b && b.warning_level > 0 && b.deficit === 0 && <span className="sub warn">⚠ {WARN[b.warning_level]}</span>}
          {b && b.spent_pending > 0 && <span className="sub">Includes {formatCents(b.spent_pending)} not yet approved or rejected</span>}
        </div>
        <div className={`tile${b?.today_over ? ' attention' : ''}`}>
          <span className="label">{isParent ? 'Levi can spend today' : 'Today you can spend'}</span>
          <span className="big-num">{b?.budget_set && b.today_left != null ? formatCents(b.today_left) : '—'}</span>
          {b?.budget_set && b.deficit > 0 ? <span className="sub warn">The month is over budget</span>
            : b?.budget_set && b.daily_allowance != null && (b.today_over ?? 0) > 0
            ? <span className="sub warn">Over today's {formatCents(b.daily_allowance)} by {formatCents(b.today_over ?? 0)}</span>
            : b?.budget_set && b.daily_allowance != null && (b.spent_today ?? 0) !== 0
              ? <span className="sub">of {formatCents(b.daily_allowance)} for today · {formatCents(b.spent_today ?? 0)} spent</span>
              : b?.budget_set && b.daily_allowance != null && <span className="sub">Same amount each day keeps you on budget</span>}
        </div>
        {b?.budget_set && b.held_savings > 0 && (
          <button className="tile action" onClick={() => go('Savings')}>
            <span className="label">1/3rd Monthly Savings</span>
            <span className="big-num">{formatCents(b.hold_remaining)}</span>
            <span className="sub">{b.hold_moved > 0 ? `of ${formatCents(b.held_savings)} set aside · ${formatCents(b.hold_moved)} moved` : 'Set aside from this month\'s budget'}</span>
            {!isParent && b.hold_remaining > 0 && <span className="sub">Tap to move it to Available, a fund, savings or investments</span>}
          </button>
        )}
        <div className="tile">
          <span className="label">{isParent ? 'Levi can spend in the next 7 days' : 'Next 7 days you can spend'}</span>
          <span className="big-num">{b?.budget_set && b.weekly_allowance != null ? formatCents(b.weekly_allowance) : '—'}</span>
          <span className="sub">Budget figure, not a bank balance</span>
        </div>
        <button className="tile action" onClick={() => go('Reconciliation')}>
          <span className="label">Levi owes parents</span>
          <span className="big-num">{formatCents(d.bal.levi_owes_parents_approved)}</span>
          {d.bal.levi_owes_parents_pending > 0 && <span className="sub">+ {formatCents(d.bal.levi_owes_parents_pending)} waiting for approval</span>}
        </button>
        <button className="tile action" onClick={() => go('Reconciliation')}>
          <span className="label">Parents owe Levi</span>
          <span className="big-num">{formatCents(d.bal.parents_owe_levi_approved)}</span>
          {isParent && d.bal.parents_owe_levi_approved > 0 && <span className="sub">Already gave him cash? Tap to record it</span>}
          {d.bal.parents_owe_levi_pending > 0 && <span className="sub">+ {formatCents(d.bal.parents_owe_levi_pending)} waiting for approval</span>}
        </button>
        <button className="tile action" onClick={() => go('Savings')}>
          <span className="label">Savings this year</span>
          <span className="big-num">{formatCents(d.savings.actual_cents)}</span>
          <span className="sub">Target {formatCents(d.savings.target_cents)}{d.savings.remaining_cents > 0 ? ` · ${formatCents(d.savings.remaining_cents)} to go` : ' · target met'}</span>
          <Progress value={d.savings.actual_cents} max={d.savings.target_cents} label="Savings toward this year's target" />
          <span className="sub">Long-term savings total {formatCents(d.longTerm)}</span>
        </button>
        <button className={`tile action${d.receiptsWaiting ? ' attention' : ''}`} onClick={() => go('Add')}>
          <span className="label">Receipts to process</span>
          <span className="big-num">{d.receiptsWaiting}</span>
          <span className="sub">{d.receiptsWaiting ? 'Review them below or in Add' : 'All caught up'}</span>
        </button>
      </div>

      <div className="group">
        <h3>Recent activity</h3>
        {d.recent.length === 0 ? <p className="hint">No expenses yet.</p> : (
          <ul className="plain recent">
            {d.recent.map((t) => (
              <li key={t.id}><span>{t.txn_date.slice(5).replace('-', '/')}</span><span className="m">{t.merchant}</span>
                <span className="num">{formatCents(t.total_cents)}</span>
                {t.approval === 'pending' && <span className="badge s-awaiting_approval">Waiting</span>}
                {t.approval === 'rejected' && <span className="badge s-rejected">Rejected</span>}</li>
            ))}
          </ul>
        )}
        <div className="actions">
          <button className="secondary" onClick={() => go('Activity')}>All activity</button>
          <button className="secondary" onClick={() => go('Reports')}>Charts and reports</button>
        </div>
      </div>
    </section>
  )
}

export function Progress({ value, max, label }: { value: number; max: number; label: string }) {
  const pct = max > 0 ? Math.max(0, Math.min(100, Math.round((value * 100) / max))) : value > 0 ? 100 : 0
  return (
    <span className="progress-row">
      <span className="progress" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
        <span style={{ width: `${pct}%` }} />
      </span>
      <span className="pct" aria-hidden="true">{pct}%</span>
    </span>
  )
}

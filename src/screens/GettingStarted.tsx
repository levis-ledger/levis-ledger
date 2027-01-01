// Getting started (Phase 7 onboarding, spec §31): starting amounts that are not new income or spending, the
// investments-count choice and the age-18 setting. Levi enters his own data; anything he says the family owes is
// held for a parent's approval by the database (FINANCIAL_MODEL §12.3).
import { useCallback, useEffect, useState } from 'react'
import { ApiError, today, type Direction, type Refs } from '../lib/api'
import { formatCents, parseCents } from '../lib/money'
import { supabase } from '../lib/supabase'

async function call(fn: string, args: object = {}) {
  const r = await supabase.rpc(fn, args)
  if (r.error) throw new ApiError(r.error.message)
  return r.data
}

type Entry = {
  id: string; entry_date: string; direction: Direction; kind: 'opening' | 'adjustment'; amount_cents: number; reason: string
  approval: 'pending' | 'approved' | 'rejected'; status: 'active' | 'void'
}
type Settings = { levi_age18_date: string | null; parental_access_renewed_at: string | null; investments_count_toward_target: boolean | null }

const DIRECTION: Record<Direction, string> = { levi_owes_parents: 'Levi owes Mom and Dad', parents_owe_levi: 'Mom and Dad owe Levi' }

export function GettingStarted({ refs, isParent, onChanged }: { refs: Refs; isParent: boolean; onChanged: () => void }) {
  const [entries, setEntries] = useState<Entry[]>([])
  const [settings, setSettings] = useState<Settings | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => {
    Promise.all([
      supabase.from('family_entries').select('id,entry_date,direction,kind,amount_cents,reason,approval,status').neq('kind', 'payback').order('entry_date').order('created_at'),
      supabase.from('family_settings').select('levi_age18_date,parental_access_renewed_at,investments_count_toward_target').single(),
    ]).then(([e, s]) => {
      if (e.error || s.error) throw new ApiError((e.error ?? s.error)!.message)
      setEntries(e.data as Entry[]); setSettings(s.data as Settings)
    }).catch((err) => setError((err as Error).message))
  }, [])
  useEffect(() => { load() }, [load])

  async function run(fn: () => Promise<unknown>, done: string) {
    setError(null); setMsg(null); setBusy(true)
    try { await fn(); setMsg(done); load(); onChanged() } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  const active = entries.filter((e) => e.status === 'active')

  return (
    <section className="setup getting-started">
      <h3>Getting started</h3>
      <p className="hint">Starting amounts are what was already true before the app. They are not new income or spending.</p>
      <ol className="hint">
        <li>Cards and cash: below, under <strong>Cards and cash</strong>. Pick the right type for each card.</li>
        <li>This month's budget, savings already set aside, and funds: in the <strong>Savings</strong> tab. Each has a box for the amount it already has.</li>
        <li>Money already owed between Levi and Mom and Dad: here.</li>
        <li>Money friends already owe Levi: here.</li>
      </ol>
      {msg && <p role="status" className="ok">{msg}</p>}
      {error && <p role="alert" className="error">{error}</p>}

      <h4>Owed between Levi and Mom and Dad</h4>
      {active.length === 0 ? <p className="hint">Nothing entered.</p> : (
        <ul>{active.map((e) => (
          <li key={e.id}>
            {DIRECTION[e.direction]} {formatCents(e.amount_cents)} ({e.reason}, {e.entry_date})
            {e.approval === 'pending' && <> · <em>waiting for a parent</em></>}
            {e.approval === 'pending' && isParent &&
              <button className="link" disabled={busy} onClick={() => void run(() => call('approve_family_entry', { p_id: e.id }), 'Approved.')}>Approve</button>}
            {(isParent || e.approval !== 'approved') &&
              <button className="link" disabled={busy} onClick={() => {
                const reason = window.prompt('Why remove this amount?')
                if (reason?.trim()) void run(() => call('void_family_entry', { p_id: e.id, p_reason: reason.trim() }), 'Removed.')
              }}>Remove</button>}
          </li>))}</ul>
      )}
      <FamilyForm busy={busy} isParent={isParent} run={run} />

      <h4>Friends who already owe Levi</h4>
      <FriendOpening refs={refs} busy={busy} run={run} />

      <h4>Savings target</h4>
      {settings && <>
        <p>Investments {settings.investments_count_toward_target ? <strong>count</strong> : <strong>do not count</strong>} toward the savings target.</p>
        {isParent
          ? <button disabled={busy} onClick={() => void run(() => call('set_finance_options', { p_investments_count: !settings.investments_count_toward_target, p_account_balances: null }), 'Saved.')}>
              {settings.investments_count_toward_target ? 'Stop counting investments' : 'Count investments'}</button>
          : <p className="hint">A parent sets this.</p>}
      </>}

      <h4>Turning 18</h4>
      {settings && (settings.levi_age18_date ? <>
        <p>On <strong>{settings.levi_age18_date}</strong> Mom and Dad's access ends automatically, unless Levi chooses to keep it.</p>
        {settings.parental_access_renewed_at
          ? <p className="hint">Levi chose to keep Mom and Dad's access on {settings.parental_access_renewed_at.slice(0, 10)}.</p>
          : !isParent && <button disabled={busy} onClick={() => {
              if (window.confirm('Let Mom and Dad keep seeing and approving your ledger after you turn 18?'))
                void run(() => call('renew_parental_access'), 'Mom and Dad keep their access.')
            }}>Keep Mom and Dad's access after 18</button>}
      </> : <p className="hint">Date not set yet. Until it is, parents' access does not expire.</p>)}
    </section>
  )
}

function FamilyForm({ busy, isParent, run }: { busy: boolean; isParent: boolean; run: (fn: () => Promise<unknown>, done: string) => Promise<void> }) {
  const [direction, setDirection] = useState<Direction>('levi_owes_parents')
  const [amt, setAmt] = useState(''); const [reason, setReason] = useState(''); const [date, setDate] = useState(today())
  return (
    <form className="inline card" onSubmit={(e) => { e.preventDefault(); void run(async () => {
      const c = parseCents(amt)
      if (c == null || c <= 0) throw new Error('Enter the amount in dollars.')
      if (!reason.trim()) throw new Error('Say what it is for, for example "phone bill before the app".')
      await call('record_family_entry', { p_date: date, p_direction: direction, p_kind: 'opening', p_amount: c, p_reason: reason.trim() })
      setAmt(''); setReason('')
    }, isParent ? 'Saved.' : 'Saved. A parent needs to approve it.') }}>
      <label>Who owes<select value={direction} onChange={(e) => setDirection(e.target.value as Direction)}>
        {Object.entries(DIRECTION).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      <div className="row">
        <label>Amount<input inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} /></label>
        <label>As of<input type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} /></label>
      </div>
      <label>What it's for<input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} /></label>
      <button type="submit" disabled={busy}>Add starting amount</button>
    </form>
  )
}

function FriendOpening({ refs, busy, run }: { refs: Refs; busy: boolean; run: (fn: () => Promise<unknown>, done: string) => Promise<void> }) {
  const friends = refs.friends.filter((f) => f.active)
  const [id, setId] = useState(''); const [amt, setAmt] = useState(''); const [date, setDate] = useState(today())
  if (friends.length === 0) return <p className="hint">Add the friend under <strong>Friends</strong> below first.</p>
  return (
    <form className="inline card" onSubmit={(e) => { e.preventDefault(); void run(async () => {
      const c = parseCents(amt)
      if (!id) throw new Error('Choose the friend.')
      if (c == null || c <= 0) throw new Error('Enter the amount in dollars.')
      await call('record_friend_event', { p: { idempotency_key: crypto.randomUUID(), friend_id: Number(id), event_date: date, kind: 'opening', amount_cents: c } })
      setAmt('')
    }, 'Saved.') }}>
      <label>Friend<select value={id} onChange={(e) => setId(e.target.value)}>
        <option value="">Choose…</option>
        {friends.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>
      <div className="row">
        <label>Amount they owe<input inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} /></label>
        <label>As of<input type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} /></label>
      </div>
      <button type="submit" disabled={busy}>Add</button>
    </form>
  )
}

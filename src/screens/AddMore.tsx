// The rest of the Add tab (spec §20): income, and friends paying Levi back. Receipts and expenses are above it (Home.tsx).
import { useCallback, useEffect, useState } from 'react'
import { ApiError, today, type Refs } from '../lib/api'
import { formatCents, parseCents } from '../lib/money'
import { reports, type FriendBalance } from '../lib/reports'
import { supabase } from '../lib/supabase'

async function call(fn: string, args: object) {
  const r = await supabase.rpc(fn, args)
  if (r.error) throw new ApiError(r.error.message)
  return r.data
}

export function AddMore({ refs, onChanged, go }: { refs: Refs; onChanged: () => void; go: (to: 'Savings') => void }) {
  const [open, setOpen] = useState<'' | 'income' | 'friend'>('')
  const [friends, setFriends] = useState<FriendBalance[]>([])
  const [msg, setMsg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const load = useCallback(() => { reports.friends().then(setFriends).catch((e) => setError((e as Error).message)) }, [])
  useEffect(() => { load() }, [load])

  async function run(fn: () => Promise<unknown>, done: string) {
    setError(null); setMsg(null); setBusy(true)
    try { await fn(); setMsg(done); setOpen(''); load(); onChanged() } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  const owing = friends.filter((f) => f.outstanding > 0)

  return (
    <div className="group add-more">
      <h3>Other things to add</h3>
      <div className="add">
        <button className="big secondary" aria-expanded={open === 'income'} onClick={() => setOpen(open === 'income' ? '' : 'income')}>Income (pay, gift)</button>
        {open === 'income' && <IncomeForm busy={busy} run={run} />}
        <button className="big secondary" aria-expanded={open === 'friend'} onClick={() => setOpen(open === 'friend' ? '' : 'friend')}>A friend paid me back</button>
        {open === 'friend' && <FriendForm friends={owing} refs={refs} busy={busy} run={run} />}
        <button className="big secondary" onClick={() => go('Savings')}>Savings, investment or planned fund</button>
      </div>
      {msg && <p role="status" className="ok">{msg}</p>}
      {error && <p role="alert" className="error">{error}</p>}
      <h3>Friends who owe you</h3>
      {owing.length === 0 ? <p className="hint">Nobody owes you anything.</p> : (
        <ul className="plain">{owing.map((f) => (
          <li key={f.friend_id}>{f.name}: <strong>{formatCents(f.outstanding)}</strong>{f.owed_pending ? ` (includes ${formatCents(f.owed_pending)} waiting for approval)` : ''}</li>
        ))}</ul>
      )}
    </div>
  )
}

function IncomeForm({ busy, run }: { busy: boolean; run: (fn: () => Promise<unknown>, done: string) => Promise<void> }) {
  const [source, setSource] = useState<'employment' | 'gift' | 'other'>('gift')
  const [date, setDate] = useState(today()); const [amt, setAmt] = useState(''); const [ded, setDed] = useState('')
  const [period, setPeriod] = useState(''); const [desc, setDesc] = useState('')
  return (
    <form className="inline card" onSubmit={(e) => { e.preventDefault(); void run(async () => {
      const g = parseCents(amt); const d = ded.trim() ? parseCents(ded) : 0
      if (g == null || g <= 0) throw new Error('Enter the amount in dollars.')
      if (d == null || d < 0) throw new Error('Enter the deduction in dollars, or leave it empty.')
      if (source === 'employment' && !period.trim()) throw new Error('Enter the pay period, for example "Dec 1-14".')
      await call('record_income', { p: { idempotency_key: crypto.randomUUID(), source, income_date: date, gross_cents: g,
        family_deduction_cents: source === 'employment' ? d : 0, pay_period: source === 'employment' ? period.trim() : null, description: desc.trim() || null } })
    }, 'Income saved.') }}>
      <div className="seg" role="group" aria-label="Kind of income">
        {([['employment', 'Job pay'], ['gift', 'Gift'], ['other', 'Other']] as const).map(([k, l]) =>
          <button type="button" key={k} aria-pressed={source === k} onClick={() => setSource(k)}>{l}</button>)}
      </div>
      <div className="row">
        <label>Date<input type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} /></label>
        <label>{source === 'employment' ? 'Pay before family deduction' : 'Amount'}<input inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} /></label>
      </div>
      {source === 'employment' && <div className="row">
        <label>Pay period<input value={period} onChange={(e) => setPeriod(e.target.value)} maxLength={40} placeholder="Dec 1-14" /></label>
        <label>Taken for the family (optional)<input inputMode="decimal" value={ded} onChange={(e) => setDed(e.target.value)} /></label>
      </div>}
      {source !== 'employment' && <label>From or for (optional)<input value={desc} onChange={(e) => setDesc(e.target.value)} maxLength={200} placeholder="Birthday from Grandma" /></label>}
      <button type="submit" disabled={busy}>Save income</button>
    </form>
  )
}

function FriendForm({ friends, refs, busy, run }: { friends: FriendBalance[]; refs: Refs; busy: boolean; run: (fn: () => Promise<unknown>, done: string) => Promise<void> }) {
  const [id, setId] = useState(friends[0]?.friend_id ? String(friends[0].friend_id) : '')
  const [amt, setAmt] = useState(''); const [date, setDate] = useState(today()); const [forgive, setForgive] = useState(false)
  const [cat, setCat] = useState(String(refs.categories.find((c) => /gift/i.test(c.name))?.id ?? refs.categories[0]?.id ?? ''))
  if (friends.length === 0) return <p className="hint">Nobody owes you anything right now.</p>
  const f = friends.find((x) => String(x.friend_id) === id)
  return (
    <form className="inline card" onSubmit={(e) => { e.preventDefault(); void run(async () => {
      const c = parseCents(amt)
      if (!f) throw new Error('Choose the friend.')
      if (c == null || c <= 0) throw new Error('Enter the amount in dollars.')
      await call('record_friend_event', { p: { idempotency_key: crypto.randomUUID(), friend_id: f.friend_id, event_date: date,
        kind: forgive ? 'forgiveness' : 'repayment', amount_cents: c, category_id: forgive ? Number(cat) : null } })
    }, forgive ? 'Saved. That amount now counts as your own spending.' : 'Repayment saved.') }}>
      <label>Friend<select value={id} onChange={(e) => setId(e.target.value)}>
        {friends.map((x) => <option key={x.friend_id} value={x.friend_id}>{x.name} (owes {formatCents(x.outstanding)})</option>)}</select></label>
      <div className="row">
        <label>Amount<input inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} placeholder={f ? (f.outstanding / 100).toFixed(2) : ''} /></label>
        <label>Date<input type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} /></label>
      </div>
      <label className="check"><input type="checkbox" checked={forgive} onChange={(e) => setForgive(e.target.checked)} /> I'm letting them off (it becomes my own cost)</label>
      {forgive && <label>Count it as<select value={cat} onChange={(e) => setCat(e.target.value)}>
        {refs.categories.filter((c) => c.active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
      <button type="submit" disabled={busy}>Save</button>
    </form>
  )
}

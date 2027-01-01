// Cash the parents already gave Levi for something they owe him, before the settlement (FINANCIAL_MODEL §19, D-016).
// The database decides what is still owed and refuses anything over it; this only lists, ticks and sends.
import { useState } from 'react'
import { rpc, today, type Balances, type Payback, type PaybackOption } from '../lib/api'
import { centsToInput, formatCents, parseCents } from '../lib/money'
import type { Run } from './Reconciliation'

export function Paybacks({ paybacks, options, bal, isParent, busy, run }: {
  paybacks: Payback[]; options: PaybackOption[]; bal: Balances; isParent: boolean; busy: boolean; run: Run
}) {
  const [open, setOpen] = useState(false)
  if (!isParent && paybacks.length === 0) return null
  return (
    <div className="group card">
      <h3>{isParent ? 'Paid Levi back in cash' : 'Cash already paid back to you'}</h3>
      {isParent && !open && <p className="hint">Gave Levi cash for something before the settlement? Record it here so it isn't paid twice.</p>}
      {paybacks.length > 0 && (
        <ul className="plain">
          {paybacks.map((p) => (
            <li key={p.id}><strong>{formatCents(-p.amount_cents)}</strong> · {p.reason}
              {isParent && <button className="link" disabled={busy} onClick={() => {
                const r = prompt('Why remove this? The amount goes back to what you owe Levi.')
                if (r?.trim()) void run(() => rpc.removePayback(p.id, r.trim()), 'Removed. That amount is owed to Levi again.')
              }}>Remove</button>}
            </li>
          ))}
        </ul>
      )}
      {!isParent && <p className="hint">Not right? Ask a parent to remove it. You also confirm it at the next settlement.</p>}
      {isParent && !open && options.length === 0 && <p className="hint">You don't owe Levi anything approved right now.</p>}
      {isParent && bal.parents_owe_levi_pending > 0 && (
        <p className="hint">{formatCents(bal.parents_owe_levi_pending)} more is waiting for approval. Approve it in Activity first, then it shows here.</p>
      )}
      {isParent && !open && options.length > 0 && <button className="secondary" onClick={() => setOpen(true)}>Record cash paid to Levi</button>}
      {isParent && open && <PaybackForm options={options} leviOwes={bal.levi_owes_parents_approved} busy={busy} run={run} onClose={() => setOpen(false)} />}
    </div>
  )
}

function PaybackForm({ options, leviOwes, busy, run, onClose }: {
  options: PaybackOption[]; leviOwes: number; busy: boolean; run: Run; onClose: () => void
}) {
  const [id] = useState(() => crypto.randomUUID())   // one per form, so a double tap or retry can't record it twice
  const [picked, setPicked] = useState<string[]>(options.length === 1 ? [options[0].key] : [])
  const [typed, setTyped] = useState<string | null>(null)   // null: follow the ticked total
  const [date, setDate] = useState(today())
  const [note, setNote] = useState('')
  const chosen = options.filter((o) => picked.includes(o.key))
  const total = chosen.reduce((a, o) => a + o.owed_cents, 0)
  const amount = typed ?? (total ? centsToInput(total) : '')
  const cents = parseCents(amount)
  const tooMuch = cents != null && chosen.length > 0 && cents > total
  const toggle = (key: string) => { setPicked((p) => (p.includes(key) ? p.filter((k) => k !== key) : [...p, key])); setTyped(null) }

  return (
    <form className="pay" onSubmit={(e) => {
      e.preventDefault()
      if (cents == null || cents <= 0 || chosen.length === 0) return
      void run(() => rpc.recordPayback({ idempotency_key: id, paid_on: date, amount_cents: cents, keys: chosen.map((o) => o.key), note: note.trim() || null }),
               `${formatCents(cents)} recorded as already paid to Levi.`).then((ok) => { if (ok) onClose() })
    }}>
      <h4>What was the cash for?</h4>
      <div>
        {options.map((o) => (
          <label key={o.key} className="check owed">
            <input type="checkbox" checked={picked.includes(o.key)} onChange={() => toggle(o.key)} />
            <span className="m">{o.description} · {o.item_date}{o.paid_cents > 0 ? ` · ${formatCents(o.paid_cents)} already paid` : ''}</span>
            <strong>{formatCents(o.owed_cents)}</strong>
          </label>
        ))}
      </div>
      <div className="row">
        <label>Cash you gave him<input inputMode="decimal" value={amount} onChange={(e) => setTyped(e.target.value)} required /></label>
        <label>Date<input type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} required /></label>
      </div>
      <label>Note (optional)<input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} /></label>
      {tooMuch && <p className="warn">That is more than the {formatCents(total)} you owe him for what you ticked.</p>}
      {cents != null && cents > 0 && cents < total && <p className="hint">{formatCents(total - cents)} stays owed to Levi.</p>}
      {leviOwes > 0 && <p className="hint">Levi also owes you {formatCents(leviOwes)}. Cash you give him doesn't lower that; it stays due in full at the settlement.</p>}
      <div className="actions">
        <button disabled={busy || cents == null || cents <= 0 || chosen.length === 0 || tooMuch}>Save</button>
        <button type="button" className="link" onClick={onClose}>Cancel</button>
      </div>
    </form>
  )
}

// Recent expenses with their approval state and receipt; correct or void (history is kept, FINANCIAL_MODEL §12.1).
// Parents also see the approval queue here (spec §21: batch approval after review).
import { useCallback, useEffect, useState } from 'react'
import { rpc, type Expense, type Refs } from '../lib/api'
import { formatCents } from '../lib/money'
import { supabase } from '../lib/supabase'
import { BEARERS, ExpenseForm } from './ExpenseForm'

type Txn = {
  id: string; txn_date: string; merchant: string; total_cents: number; approval: string; status: string; notes: string | null
  rejection_reason: string | null; payment_method_id: number
  allocation_lines: { line_no: number; amount_cents: number; bearer: string; category_id: number; friend_id: number | null; description: string | null }[]
}
const APPROVAL: Record<string, string> = { not_required: '', pending: 'Waiting for a parent', approved: 'Approved', rejected: 'Rejected' }

export function Activity({ refs, isParent, onOpenReceipt, onChanged }: {
  refs: Refs; isParent: boolean; onOpenReceipt: (id: string) => void; onChanged: () => void
}) {
  const [rows, setRows] = useState<Txn[] | null>(null)
  const [receipts, setReceipts] = useState<Record<string, string>>({})
  const [editing, setEditing] = useState<Txn | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())

  const load = useCallback(async () => {
    const r = await supabase.from('transactions')
      .select('id,txn_date,merchant,total_cents,approval,status,notes,rejection_reason,payment_method_id,allocation_lines(line_no,amount_cents,bearer,category_id,friend_id,description)')
      .eq('status', 'active').order('txn_date', { ascending: false }).order('created_at', { ascending: false }).limit(100)
    if (r.error) return setError(r.error.message)
    setRows(r.data as Txn[])
    const inbox = await supabase.from('receipt_inbox').select('id,transaction_id').not('transaction_id', 'is', null)
    setReceipts(Object.fromEntries((inbox.data ?? []).map((x: { id: string; transaction_id: string }) => [x.transaction_id, x.id])))
  }, [])
  useEffect(() => { void load() }, [load])

  const cat = (id: number) => refs.categories.find((c) => c.id === id)?.name ?? '?'
  const friend = (id: number | null) => refs.friends.find((f) => f.id === id)?.name
  const bearer = (b: string) => BEARERS.find(([k]) => k === b)?.[1] ?? b
  const method = (id: number) => refs.methods.find((m) => m.id === id)?.nickname ?? ''

  async function run(fn: () => Promise<unknown>, done: string) {
    setError(null); setMsg(null)
    try { await fn(); setMsg(done); setSelected(new Set()); await load(); onChanged() } catch (e) { setError((e as Error).message) }
  }

  if (editing) {
    return (
      <section>
        <button className="link back" onClick={() => setEditing(null)}>← Back</button>
        <h2>Correct: {editing.merchant}</h2>
        <p className="hint">The original stays in the history, marked as replaced.{editing.rejection_reason ? ` Parent's note: "${editing.rejection_reason}"` : ''}</p>
        <ExpenseForm refs={refs} isParent={isParent} submitLabel="Save correction"
          start={{ merchant: editing.merchant, date: editing.txn_date, total_cents: editing.total_cents }}
          onSubmit={async (e: Expense) => {
            const reason = prompt('Reason for the correction?')
            if (!reason) throw new Error('A reason is needed for a correction.')
            await rpc.postExpense({ ...e, replaces_id: editing.id, reason })
            setEditing(null); setMsg('Correction saved.'); await load(); onChanged()
          }} />
      </section>
    )
  }

  const pending = rows?.filter((t) => t.approval === 'pending') ?? []
  return (
    <section>
      {msg && <p role="status" className="ok">{msg}</p>}
      {error && <p role="alert" className="error">{error}</p>}
      {isParent && pending.length > 0 && (
        <div className="group approvals">
          <h3>Waiting for your approval ({pending.length})</h3>
          <button disabled={selected.size === 0}
            onClick={() => run(() => rpc.approve([...selected]), `Approved ${selected.size}.`)}>Approve selected ({selected.size})</button>
        </div>
      )}
      {rows === null && <p>Loading…</p>}
      {rows?.length === 0 && <p className="hint">No expenses yet.</p>}
      <ul className="txns">
        {rows?.map((t) => (
          <li key={t.id} className={t.approval === 'pending' ? 'pending' : ''}>
            <div className="top">
              {isParent && t.approval === 'pending' && (
                <input type="checkbox" aria-label={`Select ${t.merchant}`} checked={selected.has(t.id)}
                  onChange={(e) => setSelected((s) => { const n = new Set(s); if (e.target.checked) n.add(t.id); else n.delete(t.id); return n })} />
              )}
              <strong>{t.merchant}</strong><span>{t.txn_date}</span><span className="a">{formatCents(t.total_cents)}</span>
            </div>
            <div className="sub">{method(t.payment_method_id)}{APPROVAL[t.approval] ? ` · ${APPROVAL[t.approval]}` : ''}{t.rejection_reason ? `: ${t.rejection_reason}` : ''}</div>
            <ul className="lines">{t.allocation_lines.sort((a, b) => a.line_no - b.line_no).map((l) => (
              <li key={l.line_no}>{l.description ? `${l.description}: ` : ''}{formatCents(l.amount_cents)} · {cat(l.category_id)} · {bearer(l.bearer)}{friend(l.friend_id) ? ` (${friend(l.friend_id)})` : ''}</li>
            ))}</ul>
            {t.notes && <div className="sub">{t.notes}</div>}
            <div className="actions">
              {receipts[t.id] && <button className="link" onClick={() => onOpenReceipt(receipts[t.id])}>Receipt</button>}
              <button className="link" onClick={() => setEditing(t)}>Correct</button>
              <button className="link" onClick={() => { const r = prompt('Why void this expense?'); if (r) void run(() => supabaseVoid(t.id, r), 'Voided.') }}>Void</button>
              {isParent && t.approval === 'pending' && <>
                <button className="link" onClick={() => run(() => rpc.approve([t.id]), 'Approved.')}>Approve</button>
                <button className="link" onClick={() => { const r = prompt('Reason for rejecting (Levi will see it)?'); if (r) void run(() => rpc.reject(t.id, r), 'Rejected.') }}>Reject</button>
              </>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}

async function supabaseVoid(id: string, reason: string) {
  const r = await supabase.rpc('void_transaction', { p_id: id, p_reason: reason })
  if (r.error) throw new Error(r.error.message)
}

// The one form for confirming a receipt or entering an expense by hand (spec §12 manual entry, §16 splitting).
// It only prepares a proposal; the database checks the money rules when it is saved.
import { useMemo, useState } from 'react'
import { findRule, today, type Bearer, type Expense, type ExpenseLine, type LineItem, type Refs } from '../lib/api'
import { centsToInput, formatCents, parseCents, splitByWeights, splitEqual, splitReceipt } from '../lib/money'
import type { ParsedItem } from '../lib/receiptParse'

export type FormStart = {
  merchant?: string | null; date?: string | null; total_cents?: number | null; tip_cents?: number | null
  tax_cents?: number | null; fees_cents?: number | null; discount_cents?: number | null
  items?: ParsedItem[]; card_last4?: string | null; payment_hint?: 'card' | 'cash' | null
  // A saved expense being corrected: the form opens with what was chosen before (method, parts, items, notes).
  payment_method_id?: number | null; notes?: string | null; lines?: SavedLine[]
}
export type SavedLine = { amount_cents: number; bearer: Bearer; category_id: number; friend_id: number | null
  fund_id: number | null; description: string | null; items: LineItem[] | null }
type Part = { label: string; bearer: Bearer; friendId: string; categoryId: string; fundId: string; amount: string }
type Mode = 'single' | 'items' | 'equal' | 'amounts'

export const BEARERS: [Bearer, string][] = [
  ['levi', "Levi's own cost"], ['parents', 'Parents cover'], ['friend_treated', 'Friend, Levi is treating'],
  ['friend_repay', 'Friend will pay Levi back'],
]

export function ExpenseForm({ refs, start, isParent, submitLabel, onSubmit }: {
  refs: Refs; start: FormStart; isParent: boolean; submitLabel: string
  onSubmit: (e: Expense) => Promise<void>
}) {
  const cats = refs.categories.filter((c) => c.active)
  const methods = refs.methods.filter((m) => m.active)
  const friends = refs.friends.filter((f) => f.active)
  const funds = refs.funds.filter((f) => f.status === 'open')
  const rule = findRule(refs.rules, start.merchant ?? null)

  const saved = start.lines?.length ? start.lines : null
  const defaultMethod = (start.payment_method_id != null && methods.find((m) => m.id === start.payment_method_id))
    || (start.card_last4 && methods.find((m) => m.last4 === start.card_last4))
    || (start.payment_hint === 'cash' && methods.find((m) => m.kind === 'levi_cash'))
    || (methods.length === 1 ? methods[0] : null)
  const defaultCat = rule ? cats.find((c) => c.id === rule.category_id) : undefined
  const bearerFor = (catId: string): Bearer => (cats.find((c) => String(c.id) === catId)?.default_bearer ?? 'levi')
  const friendsCat = cats.find((c) => /friends/i.test(c.name))

  const [merchant, setMerchant] = useState(start.merchant ?? '')
  const [date, setDate] = useState(start.date ?? today())
  const [methodId, setMethodId] = useState(defaultMethod ? String(defaultMethod.id) : '')
  const [totalIn, setTotalIn] = useState(centsToInput(start.total_cents))
  const [tipIn, setTipIn] = useState('')
  const [notes, setNotes] = useState(start.notes ?? '')
  // Saved parts keep their exact amounts ("Amounts"), so a correction starts from what was chosen, not the defaults.
  const [mode, setMode] = useState<Mode>(saved && saved.length > 1 ? 'amounts' : 'single')
  const firstCat = defaultCat ? String(defaultCat.id) : ''
  const [parts, setParts] = useState<Part[]>(() => saved
    ? saved.map((l, i) => ({ label: l.description || (i === 0 ? 'Levi' : `Person ${i + 1}`), bearer: l.bearer,
        friendId: l.friend_id != null ? String(l.friend_id) : '', categoryId: String(l.category_id),
        fundId: l.fund_id != null ? String(l.fund_id) : '', amount: centsToInput(l.amount_cents) }))
    : [{ label: 'Levi', bearer: firstCat ? bearerFor(firstCat) : 'levi', friendId: '', categoryId: firstCat, fundId: '', amount: '' }])
  // Saved item lists come back with the part they were given to, so "By item" shows the earlier choices.
  const savedItems = saved?.flatMap((l, li) => (l.items ?? []).map((it) => ({ it, li }))) ?? []
  const items: ParsedItem[] = start.items ?? savedItems.map(({ it }) => ({ description: it.description, quantity: it.quantity ?? null,
    amount_cents: it.amount_cents, taxable: true }))
  const [assign, setAssign] = useState<number[]>(() => start.items ? items.map(() => 0) : savedItems.map(({ li }) => li))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const total = parseCents(totalIn)
  const tip = tipIn.trim() ? parseCents(tipIn) : 0
  const final = total != null && tip != null ? total + tip : null
  const method = methods.find((m) => String(m.id) === methodId)
  const shown = mode === 'single' ? parts.slice(0, 1) : parts

  // Amount for each part under the chosen method. null = not computable yet.
  const amounts = useMemo<(number | null)[]>(() => {
    if (final == null || final <= 0) return shown.map(() => null)
    try {
      if (mode === 'single') return [final]
      if (mode === 'equal') return splitEqual(final, shown.length)
      if (mode === 'amounts') return shown.map((p) => parseCents(p.amount))
      // by item: spread the receipt's tax, tip, fees and discount over items in proportion to their cost,
      // then add up per person. If the charge differs from the receipt, scale to the charge exactly.
      const anyTaxable = items.some((i) => i.taxable)
      const shares = splitReceipt(items.map((i) => ({ amount_cents: i.amount_cents, taxable: anyTaxable ? i.taxable : true })),
        start.tax_cents ?? 0, (start.tip_cents ?? 0) + (tip ?? 0), start.fees_cents ?? 0, start.discount_cents ?? 0)
      const sums = shown.map((_, pi) => shares.reduce((a, s, ii) => a + (assign[ii] === pi ? s.final : 0), 0))
      const sumAll = sums.reduce((a, b) => a + b, 0)
      return sumAll === final ? sums : splitByWeights(final, sums)
    } catch { return shown.map(() => null) }
  }, [mode, final, shown, items, assign, tip, start.tax_cents, start.tip_cents, start.fees_cents, start.discount_cents])

  const assigned = amounts.reduce<number>((a, b) => a + (b ?? 0), 0)
  const left = final != null ? final - assigned : null
  const needsApproval = !isParent && (method?.kind === 'parent_credit' || shown.some((p) => p.bearer === 'parents'))

  function update(i: number, patch: Partial<Part>) {
    setParts((ps) => ps.map((p, j) => {
      if (j !== i) return p
      const n = { ...p, ...patch }
      if (patch.categoryId !== undefined && patch.bearer === undefined && p.bearer !== 'friend_repay' && p.bearer !== 'friend_treated') {
        n.bearer = bearerFor(patch.categoryId)
      }
      return n
    }))
  }
  function addPart() {
    setParts((ps) => [...ps, { label: `Person ${ps.length + 1}`, bearer: 'friend_treated', friendId: '',
      categoryId: friendsCat ? String(friendsCat.id) : ps[0]?.categoryId ?? '', fundId: '', amount: '' }])
  }
  function switchMode(m: Mode) {
    // Keep the current numbers when moving to "amounts", so methods can be combined (spec §16).
    if (m === 'amounts') setParts((ps) => ps.map((p, i) => ({ ...p, amount: amounts[i] != null ? centsToInput(amounts[i]) : p.amount })))
    if (m !== 'single' && parts.length < 2) addPart()
    setMode(m)
  }

  // Which receipt items went to part i, so parents can check the split when they approve (D-014).
  function itemsFor(i: number): LineItem[] | undefined {
    // In "Amounts", items keep the part they were given to (a correction of a by-item split keeps its lists).
    if (!items.length || mode === 'equal' || (mode === 'amounts' && !savedItems.length)) return undefined
    const mine = items.filter((_, ii) => mode === 'single' || assign[ii] === i)
    return mine.length ? mine.map((it) => ({ description: it.description, amount_cents: it.amount_cents, quantity: it.quantity })) : undefined
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    if (!merchant.trim()) return setError('Enter the store or a short description.')
    if (!date) return setError('Enter the date.')
    if (!method) return setError('Choose how it was paid.')
    if (final == null || final <= 0) return setError('Enter the total as a positive amount, like 12.34.')
    const lines: ExpenseLine[] = []
    for (let i = 0; i < shown.length; i++) {
      const p = shown[i], a = amounts[i]
      if (a == null) return setError(`Enter an amount for ${p.label}.`)
      if (a === 0) continue
      if (!p.categoryId) return setError(`Choose a category${shown.length > 1 ? ` for ${p.label}` : ''}.`)
      if (p.bearer === 'friend_repay' && !p.friendId) return setError(`Choose which friend will pay Levi back${shown.length > 1 ? ` (${p.label})` : ''}.`)
      lines.push({ amount_cents: a, bearer: p.bearer, category_id: Number(p.categoryId),
        friend_id: p.bearer.startsWith('friend') && p.friendId ? Number(p.friendId) : null,
        fund_id: p.fundId && (p.bearer === 'levi' || p.bearer === 'friend_treated') ? Number(p.fundId) : null,
        description: shown.length > 1 ? p.label : undefined, items: itemsFor(i) })
    }
    if (left !== 0) return setError(`The parts must add up to ${formatCents(final)}. ${left! > 0 ? `${formatCents(left!)} is not assigned yet.` : `They are ${formatCents(-left!)} over.`}`)
    const noteParts = [notes.trim(), tip ? `Tip added: ${formatCents(tip)}` : '', start.total_cents != null && total !== start.total_cents ? `Receipt total read as ${formatCents(start.total_cents)}, corrected to ${formatCents(total!)}` : '']
    setBusy(true)
    try {
      await onSubmit({ idempotency_key: crypto.randomUUID(), txn_date: date, merchant: merchant.trim(), payment_method_id: method.id,
        total_cents: final, lines, notes: noteParts.filter(Boolean).join('. ') || undefined })
    } catch (err) {
      setError((err as Error).message)
    } finally { setBusy(false) }
  }

  return (
    <form className="expense" onSubmit={submit}>
      <label>Store or description<input value={merchant} onChange={(e) => setMerchant(e.target.value)} maxLength={120} /></label>
      <div className="row">
        <label>Date<input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        <label>Paid with
          <select value={methodId} onChange={(e) => setMethodId(e.target.value)}>
            <option value="">Choose…</option>
            {methods.map((m) => <option key={m.id} value={m.id}>{m.nickname}{m.last4 ? ` (…${m.last4})` : ''}</option>)}
          </select>
        </label>
      </div>
      {methods.length === 0 && <p className="warn">No cards or cash accounts are set up yet. Add one under Setup first.</p>}
      <div className="row">
        <label>Receipt total<input inputMode="decimal" value={totalIn} onChange={(e) => setTotalIn(e.target.value)} placeholder="0.00" /></label>
        <label>Tip added on slip<input inputMode="decimal" value={tipIn} onChange={(e) => setTipIn(e.target.value)} placeholder="0.00" /></label>
      </div>
      {final != null && final > 0 && <p className="final">Amount charged: <strong>{formatCents(final)}</strong></p>}

      <fieldset className="split">
        <legend>Whose cost is it?</legend>
        <div className="seg" role="group" aria-label="How to split">
          {([['single', 'All one'], ...(items.length ? [['items', 'By item']] : []), ['equal', 'Equal'], ['amounts', 'Amounts']] as [Mode, string][])
            .map(([m, l]) => <button type="button" key={m} aria-pressed={mode === m} onClick={() => switchMode(m)}>{l}</button>)}
        </div>
        {shown.map((p, i) => (
          <div className="part" key={i}>
            {mode !== 'single' && (
              <div className="row">
                <label>Name<input value={p.label} onChange={(e) => update(i, { label: e.target.value })} maxLength={40} /></label>
                <span className="amt">{amounts[i] != null && mode !== 'amounts' ? formatCents(amounts[i]!) : ''}</span>
                {mode === 'amounts' && <label>Amount<input inputMode="decimal" value={p.amount} onChange={(e) => update(i, { amount: e.target.value })} /></label>}
                {i > 0 && <button type="button" className="link" onClick={() => {
                  setParts((ps) => ps.filter((_, j) => j !== i))
                  setAssign((a) => a.map((v) => (v === i ? 0 : v > i ? v - 1 : v)))   // its items go back to the first person
                }}>Remove</button>}
              </div>
            )}
            <div className="row">
              <label>Category
                <select value={p.categoryId} onChange={(e) => update(i, { categoryId: e.target.value })}>
                  <option value="">Choose…</option>
                  {cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </label>
              <label>Who bears it
                <select value={p.bearer} onChange={(e) => update(i, { bearer: e.target.value as Bearer })}>
                  {BEARERS.map(([b, l]) => <option key={b} value={b}>{l}</option>)}
                </select>
              </label>
            </div>
            {p.bearer.startsWith('friend') && (
              <label>Friend{p.bearer === 'friend_treated' ? ' (optional)' : ''}
                <select value={p.friendId} onChange={(e) => update(i, { friendId: e.target.value })}>
                  <option value="">{friends.length ? 'Choose…' : 'No friends added yet (Setup)'}</option>
                  {friends.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              </label>
            )}
            {funds.length > 0 && (p.bearer === 'levi' || p.bearer === 'friend_treated') && (
              <label>Pay from a planned fund (optional)
                <select value={p.fundId} onChange={(e) => update(i, { fundId: e.target.value })}>
                  <option value="">No, regular spending</option>
                  {funds.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              </label>
            )}
          </div>
        ))}
        {mode !== 'single' && <button type="button" className="secondary" onClick={addPart}>Add a person</button>}
        {mode === 'items' && (
          <table className="items">
            <thead><tr><th>Item</th><th>Price</th><th>Whose</th></tr></thead>
            <tbody>{items.map((it, ii) => (
              <tr key={ii}>
                <td>{it.quantity && it.quantity > 1 ? `${it.quantity} × ` : ''}{it.description}</td>
                <td>{formatCents(it.amount_cents)}</td>
                <td><select aria-label={`Whose is ${it.description}`} value={assign[ii] ?? 0}
                            onChange={(e) => setAssign((a) => a.map((v, j) => (j === ii ? Number(e.target.value) : v)))}>
                  {parts.map((p, pi) => <option key={pi} value={pi}>{p.label}</option>)}
                </select></td>
              </tr>))}
            </tbody>
          </table>
        )}
        {mode === 'items' && <p className="hint">Tax, tip and fees are shared in proportion to each person's items.</p>}
        {mode !== 'single' && left != null && left !== 0 && (
          <p className="warn">{left > 0 ? `${formatCents(left)} not assigned yet` : `${formatCents(-left)} too much`}</p>
        )}
      </fieldset>

      <label>Notes (optional)<textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={900} rows={2} /></label>
      {needsApproval && <p className="hint">A parent will need to approve this.</p>}
      {error && <p role="alert" className="error">{error}</p>}
      <button type="submit" disabled={busy}>{busy ? 'Saving…' : submitLabel}</button>
    </form>
  )
}

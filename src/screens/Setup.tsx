// Cards and cash, friends, store rules and storage use. Several nicknames can point at one card (spec §6).
import { useEffect, useState } from 'react'
import { rpc, type Refs } from '../lib/api'
import { isInstalled } from '../lib/theme'

const KINDS: [string, string][] = [['levi_debit', "Levi's debit card"], ['levi_cash', "Levi's cash"], ['parent_credit', "Mom and Dad's credit card"]]
const KIND_LABEL = Object.fromEntries(KINDS) as Record<string, string>

export function Setup({ refs, onChanged }: { refs: Refs; onChanged: () => void }) {
  const [kind, setKind] = useState('')
  const [remap, setRemap] = useState<{ method: string; account: string }>({ method: '', account: '' })
  const [label, setLabel] = useState('')
  const [last4, setLast4] = useState('')
  const [nickname, setNickname] = useState('')
  const [existing, setExisting] = useState('')
  const [friend, setFriend] = useState('')
  const [usage, setUsage] = useState<{ used_bytes: number; used_percent: number; warning_level: number } | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => { rpc.storageUsage().then(setUsage).catch(() => setUsage(null)) }, [])

  async function run(fn: () => Promise<unknown>, done: string) {
    setError(null); setMsg(null)
    try { await fn(); setMsg(done); onChanged() } catch (e) { setError((e as Error).message) }
  }
  const accounts = [...new Map(refs.methods.map((m) => [m.account_id, m])).values()]

  return (
    <section className="setup">
      {msg && <p role="status" className="ok">{msg}</p>}
      {error && <p role="alert" className="error">{error}</p>}

      <h3>Cards and cash</h3>
      <ul>{refs.methods.map((m) => <li key={m.id}>{m.nickname}: {m.label}{m.last4 ? ` (…${m.last4})` : ''} · <em>{KIND_LABEL[m.kind]}</em></li>)}</ul>
      <form onSubmit={(e) => { e.preventDefault(); void run(async () => {
        if (!nickname.trim()) throw new Error('Enter a nickname, for example "Debit" or "Physical".')
        let account = Number(existing)
        if (!existing) {
          if (!kind) throw new Error('Choose whose card it is: Levi\'s debit card, Levi\'s cash, or Mom and Dad\'s credit card.')
          if (!label.trim()) throw new Error('Name the card or account.')
          if (last4 && !/^\d{4}$/.test(last4)) throw new Error('Last 4 digits only (never the full card number).')
          account = await rpc.addAccount(kind, label.trim(), last4 || null)
        }
        await rpc.addMethod(nickname.trim(), account)
        setLabel(''); setLast4(''); setNickname(''); setExisting(''); setKind('')
      }, 'Saved.') }}>
        <label>Nickname shown when paying<input value={nickname} onChange={(e) => setNickname(e.target.value)} maxLength={40} placeholder="Physical" /></label>
        <label>Card or account
          <select value={existing} onChange={(e) => setExisting(e.target.value)}>
            <option value="">A new one…</option>
            {accounts.map((a) => <option key={a.account_id} value={a.account_id}>{a.label}{a.last4 ? ` (…${a.last4})` : ''}</option>)}
          </select>
        </label>
        {!existing && <>
          <label>Type<select value={kind} onChange={(e) => setKind(e.target.value)}><option value="">Choose…</option>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label>Card or account name<input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} placeholder="Parents Visa" /></label>
          {kind !== 'levi_cash' && <label>Last 4 digits (optional, helps match receipts)<input inputMode="numeric" value={last4} onChange={(e) => setLast4(e.target.value)} maxLength={4} /></label>}
        </>}
        <button type="submit">Add card or cash</button>
      </form>
      {refs.methods.length > 0 && accounts.length > 1 && (
        <form onSubmit={(e) => { e.preventDefault(); void run(async () => {
          if (!remap.method || !remap.account) throw new Error('Choose the nickname and the card it should use.')
          await rpc.mapMethod(Number(remap.method), Number(remap.account))
          setRemap({ method: '', account: '' })
        }, 'Saved. Past purchases keep the card they were made on.') }}>
          <p className="hint">Point a nickname at a different card (for example after adding the right one). Past purchases don't change.</p>
          <label>Nickname<select value={remap.method} onChange={(e) => setRemap({ ...remap, method: e.target.value })}>
            <option value="">Choose…</option>{refs.methods.map((m) => <option key={m.id} value={m.id}>{m.nickname}</option>)}</select></label>
          <label>Should use<select value={remap.account} onChange={(e) => setRemap({ ...remap, account: e.target.value })}>
            <option value="">Choose…</option>{accounts.map((a) => <option key={a.account_id} value={a.account_id}>{a.label} ({KIND_LABEL[a.kind]})</option>)}</select></label>
          <button type="submit">Change card</button>
        </form>
      )}

      <h3>Friends</h3>
      <p className="hint">First name or nickname only. No contact details are stored.</p>
      <ul>{refs.friends.map((f) => <li key={f.id}>{f.name}</li>)}</ul>
      <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await rpc.addFriend(friend); setFriend('') }, 'Friend added.') }}>
        <label>Friend's name<input value={friend} onChange={(e) => setFriend(e.target.value)} maxLength={60} /></label>
        <button type="submit" disabled={!friend.trim()}>Add friend</button>
      </form>

      <h3>Store rules</h3>
      <p className="hint">Stores the app has learned from confirmed receipts. A rule you set is never overwritten.</p>
      <ul>{refs.rules.map((r) => (
        <li key={r.match_key}>{r.display_name}{r.source === 'manual' ? ' (set by you)' : ''}{' '}
          <select aria-label={`Category for ${r.display_name}`} value={r.category_id}
            onChange={(e) => void run(() => rpc.setMerchantRule(r.display_name, r.display_name, Number(e.target.value)), 'Rule saved.')}>
            {refs.categories.filter((c) => c.active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </li>))}</ul>

      <h3>App on your phone or Mac</h3>
      {isInstalled() ? <p className="hint">You're using the installed app.</p> : (
        <ul className="hint">
          <li>iPhone: open this page in Safari, tap the Share button, then <strong>Add to Home Screen</strong>.</li>
          <li>Mac: in Safari, choose <strong>File › Add to Dock</strong>. In Chrome, use the install icon in the address bar.</li>
        </ul>
      )}
      <p className="hint">Updates install by themselves the next time the app opens.</p>

      <h3>Receipt storage</h3>
      {usage ? <p className={usage.warning_level ? 'warn' : 'hint'}>{(usage.used_bytes / 1048576).toFixed(1)} MB of 1,024 MB free storage used ({usage.used_percent}%).</p> : <p className="hint">…</p>}
    </section>
  )
}

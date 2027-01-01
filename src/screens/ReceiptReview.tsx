// Review one receipt: the original evidence next to what was read, any problems, possible duplicates, and the form
// to confirm it into the ledger (spec §12: compare original evidence and extracted details).
import { useEffect, useState } from 'react'
import { fileUrl, loadReceipt, rpc, type Duplicate, type InboxRow, type ReceiptFile, type Refs } from '../lib/api'
import { formatCents } from '../lib/money'
import { gapHint } from '../lib/receiptChecks'
import { readReceipt } from '../lib/ocr'
import { supabase } from '../lib/supabase'
import { ExpenseForm } from './ExpenseForm'

export const STATE_LABEL: Record<string, string> = {
  received: 'Received', queued: 'Waiting to be read', processing: 'Being read', extracted: 'Ready to confirm',
  needs_review: 'Needs a check', possible_duplicate: 'Possible duplicate', failed: 'Could not be read',
  awaiting_approval: 'Waiting for a parent', rejected: 'Rejected by a parent', completed: 'Done', dismissed: 'Set aside', void: 'Voided',
}

export function ReceiptReview({ id, refs, isParent, onDone, onChanged }: {
  id: string; refs: Refs; isParent: boolean; onDone: (msg?: string) => void; onChanged: () => void
}) {
  const [row, setRow] = useState<InboxRow | null>(null)
  const [files, setFiles] = useState<ReceiptFile[]>([])
  const [dups, setDups] = useState<Duplicate[]>([])
  const [urls, setUrls] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [showText, setShowText] = useState(false)
  const [rawText, setRawText] = useState<string | null>(null)
  const [version, setVersion] = useState(0)
  const [step, setStep] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    loadReceipt(id).then(async (r) => {
      if (!live) return
      setRow(r.row); setFiles(r.files); setDups(r.duplicates)
      const u: Record<string, string> = {}
      for (const f of r.files) u[f.id] = await fileUrl(f.storage_path)
      if (live) setUrls(u)
    }).catch((e) => setError((e as Error).message))
    return () => { live = false }
  }, [id, version])

  async function act(label: string, fn: () => Promise<unknown>, done?: string) {
    setBusy(label); setError(null)
    try { await fn(); onChanged(); if (done) onDone(done); else setVersion((v) => v + 1) }
    catch (e) { setError((e as Error).message) }
    finally { setBusy(null) }
  }

  async function readNow() {
    // A person asked: start over even if an earlier reading stalled or another device holds it.
    await rpc.retry(id)
    setStep(null); setShowText(false)
    const status = await readReceipt(id, files, refs.rules, false, setStep)
    if (status === null) throw new Error('Another device is reading this receipt right now. Try again in a minute.')
  }

  async function loadText() {
    const r = await supabase.from('receipt_extractions').select('raw_text').eq('receipt_id', id).order('id', { ascending: false }).limit(1)
    setRawText(r.data?.[0]?.raw_text ?? '(no text)'); setShowText(true)
  }

  if (error && !row) return <p role="alert" className="error">{error}</p>
  if (!row) return <p>Loading…</p>
  const f = row.fields
  const open = !['posted', 'dismissed'].includes(row.status)

  return (
    <section className="review">
      <button className="link back" onClick={() => onDone()}>← Back</button>
      <h2>{row.merchant || 'Receipt'} <span className={`badge s-${row.state}`}>{STATE_LABEL[row.state] ?? row.state}</span></h2>
      {row.status_detail && <p className="hint">{row.status_detail}</p>}

      <div className="evidence">
        {files.map((file) => file.mime === 'application/pdf'
          ? <a key={file.id} href={urls[file.id]} target="_blank" rel="noreferrer">Open PDF page {file.page_no}</a>
          : <a key={file.id} href={urls[file.id]} target="_blank" rel="noreferrer">
              {urls[file.id] ? <img src={urls[file.id]} alt={`Receipt photo ${file.page_no}`} /> : 'Loading photo…'}
            </a>)}
      </div>

      {f && (
        <details className="read">
          <summary>What was read{row.confidence != null ? ` (${row.confidence}% sure)` : ''}{row.tier ? `, by ${row.engine}` : ''}</summary>
          <dl>
            <dt>Store</dt><dd>{f.merchant ?? '—'}</dd>
            <dt>Date</dt><dd>{f.date ?? '—'}{f.time ? ` ${f.time}` : ''}</dd>
            {f.items?.length > 0 && <><dt>Items</dt><dd>{f.items.map((i, n) => <div key={n}>{i.description}: {formatCents(i.amount_cents)}</div>)}</dd></>}
            <dt>Subtotal</dt><dd>{f.subtotal_cents != null ? formatCents(f.subtotal_cents) : '—'}</dd>
            <dt>Tax</dt><dd>{f.tax_cents != null ? formatCents(f.tax_cents) : '—'}</dd>
            {f.tip_cents != null && <><dt>Tip</dt><dd>{formatCents(f.tip_cents)}</dd></>}
            {f.fees_cents != null && <><dt>Fees</dt><dd>{formatCents(f.fees_cents)}</dd></>}
            {f.discount_cents != null && <><dt>Discount</dt><dd>{formatCents(f.discount_cents)}</dd></>}
            <dt>Total</dt><dd>{f.total_cents != null ? formatCents(f.total_cents) : '—'}</dd>
            {f.card_last4 && <><dt>Card</dt><dd>…{f.card_last4}</dd></>}
            {f.receipt_number && <><dt>Receipt #</dt><dd>{f.receipt_number}</dd></>}
          </dl>
          {showText ? <pre className="raw">{rawText}</pre> : <button type="button" className="link" onClick={loadText}>Show the text that was read</button>}
        </details>
      )}

      {open && row.issues && row.issues.length > 0 && (
        <div className="issues" role="status">
          <strong>Please check:</strong>
          <ul>{row.issues.map((i) => <li key={i.code}>{i.message}</li>)}</ul>
          {gapHint(f) && <p>{gapHint(f)}</p>}
        </div>
      )}

      {open && row.status === 'possible_duplicate' && (
        <div className="dups">
          <strong>This may already be recorded:</strong>
          <ul>{dups.map((d) => (
            <li key={d.id}>
              {d.kind === 'receipt' ? 'Receipt' : 'Expense'}: {d.merchant ?? '?'}, {d.txn_date ?? '?'}, {d.total_cents != null ? formatCents(d.total_cents) : '?'} ({d.reason})
              {d.kind === 'expense' && <button className="secondary" disabled={!!busy}
                onClick={() => act('link', () => rpc.linkReceipt(id, d.id), 'Receipt attached to the existing expense.')}>Attach to this expense</button>}
            </li>))}
          </ul>
          <div className="actions">
            <button className="secondary" disabled={!!busy} onClick={() => act('clear', () => rpc.clearDuplicate(id))}>Not a duplicate</button>
            <button className="secondary" disabled={!!busy} onClick={() => act('dismiss', () => rpc.dismiss(id, 'duplicate'), 'Set aside as a duplicate.')}>It's a duplicate, set it aside</button>
          </div>
        </div>
      )}

      {open && ['queued', 'processing', 'failed', 'received'].includes(row.status) && (
        <div className="actions">
          <button disabled={!!busy} onClick={() => act('read', readNow)}>{busy === 'read' ? (step ?? 'Starting…') : row.status === 'failed' ? 'Try reading again' : 'Read it now'}</button>
          {busy === 'read' && <p className="hint">Keep this screen open. The first reading on a phone takes longer.</p>}
          {busy !== 'read' && error && <p role="alert" className="error">{error}</p>}
          {busy !== 'read' && !error && row.status === 'failed' && row.status_detail && <p role="alert" className="error">{row.status_detail}</p>}
        </div>
      )}

      {open && ['needs_review', 'extracted'].includes(row.status) && files.length > 0 && (
        <div className="actions">
          <button className="secondary" disabled={!!busy} onClick={() => act('read', readNow)}>{busy === 'read' ? (step ?? 'Starting…') : 'Read the photo again'}</button>
          <p className="hint">Replaces the details below with a fresh reading. Nothing is saved to the ledger until you confirm.</p>
        </div>
      )}

      {open && row.status !== 'possible_duplicate' && (
        <>
          <h3>{['extracted', 'needs_review'].includes(row.status) ? 'Check and confirm' : 'Or enter it by hand'}</h3>
          <ExpenseForm key={`${version}-${row.status}`} refs={refs} isParent={isParent} start={f ?? {}} submitLabel="Confirm and save"
            onSubmit={async (e) => { await rpc.postReceipt(id, e); onChanged(); onDone('Saved.') }} />
        </>
      )}

      {row.state === 'rejected' && <p className="hint">A parent rejected this expense. Open Activity to correct it.</p>}
      {open && (
        <div className="actions">
          <button className="link" disabled={!!busy} onClick={() => {
            const reason = prompt('Why set this aside? (for example: not a receipt, photo by mistake)')
            if (reason) void act('dismiss', () => rpc.dismiss(id, reason), 'Set aside.')
          }}>Set aside (not a receipt / mistake)</button>
        </div>
      )}
      {row.status === 'dismissed' && <button className="secondary" disabled={!!busy} onClick={() => act('restore', () => rpc.restore(id))}>Restore</button>}
      {error && <p role="alert" className="error">{error}</p>}
    </section>
  )
}

// Add a receipt (camera, upload, PDF, by hand) and the receipt inbox (spec §12, §21).
// Capture is instant; reading happens in the background while the app is open, so "snap now, review later" works.
import { useCallback, useEffect, useRef, useState } from 'react'
import { loadInbox, loadReceipt, type InboxRow, type Refs } from '../lib/api'
import { flushOutbox, outbox, saveCapture, uploadPending, type Pending } from '../lib/capture'
import { formatCents } from '../lib/money'
import { readReceipt } from '../lib/ocr'
import { STATE_LABEL } from './ReceiptReview'

const NEEDS_YOU = ['extracted', 'needs_review', 'possible_duplicate', 'failed', 'rejected']
const IN_PROGRESS = ['received', 'queued', 'processing']

export function Home({ refs, refresh, onOpen, onManual, tick }: {
  refs: Refs; refresh: () => void; onOpen: (id: string) => void; onManual: () => void; tick: number
}) {
  const [rows, setRows] = useState<InboxRow[] | null>(null)
  const [pending, setPending] = useState<Pending[]>([])
  const [msg, setMsg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reading, setReading] = useState<string | null>(null)
  const [asPages, setAsPages] = useState(false)
  const camera = useRef<HTMLInputElement>(null)
  const upload = useRef<HTMLInputElement>(null)
  const busyReading = useRef(false)

  const reload = useCallback(async () => {
    try {
      const [r, p] = await Promise.all([loadInbox(), outbox.list()])
      setRows(r); setPending(p)
      return r
    } catch (e) { setError((e as Error).message); return [] }
  }, [])

  // Read waiting receipts one at a time, in the background, while the app is open.
  const readQueue = useCallback(async (list: InboxRow[]) => {
    if (busyReading.current) return
    busyReading.current = true
    try {
      // 'processing' is retried only once its 10-minute lease has run out (an earlier reading stalled); claim refuses otherwise.
      for (const r of list.filter((x) => x.status === 'queued' || x.status === 'received' || x.status === 'processing')) {
        setReading(r.id)
        const { files } = await loadReceipt(r.id)
        await readReceipt(r.id, files, refs.rules)
        await reload()
      }
    } catch (e) { setError((e as Error).message) }
    finally { busyReading.current = false; setReading(null) }
  }, [refs.rules, reload])

  useEffect(() => {
    void (async () => {
      if ((await outbox.list()).length) await flushOutbox()
      const r = await reload()
      void readQueue(r)
    })()
  }, [reload, readQueue, tick])

  async function onFiles(list: FileList | null, source: 'camera' | 'upload') {
    if (!list || list.length === 0) return
    setError(null); setMsg(null)
    const files = [...list]
    const groups = asPages || source === 'camera' ? [files] : files.map((f) => [f])
    let saved = 0, dups = 0
    for (const g of groups) {
      try {
        const p = await saveCapture(g, source)
        setPending(await outbox.list())
        const res = await uploadPending(p)
        if (res.duplicateOf) dups++; else saved++
      } catch (e) {
        setError(`${(e as Error).message} It is saved on this phone and will upload when the connection is back.`)
      }
    }
    setMsg([saved ? `${saved} receipt${saved > 1 ? 's' : ''} saved. Reading now; you can review later.` : '',
            dups ? `${dups} already uploaded before (same file), so not added again.` : ''].filter(Boolean).join(' '))
    if (camera.current) camera.current.value = ''
    if (upload.current) upload.current.value = ''
    const r = await reload(); refresh()
    void readQueue(r)
  }

  const needs = rows?.filter((r) => NEEDS_YOU.includes(r.state)) ?? []
  const inProgress = rows?.filter((r) => IN_PROGRESS.includes(r.state)) ?? []
  const waiting = rows?.filter((r) => r.state === 'awaiting_approval') ?? []
  const done = rows?.filter((r) => r.state === 'completed').slice(0, 10) ?? []

  return (
    <section>
      <div className="add">
        <button className="big" onClick={() => camera.current?.click()}>Take photo of receipt</button>
        <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={(e) => void onFiles(e.target.files, 'camera')} />
        <button className="big secondary" onClick={() => upload.current?.click()}>Upload photo or PDF</button>
        <input ref={upload} type="file" accept="image/*,application/pdf" multiple hidden onChange={(e) => void onFiles(e.target.files, 'upload')} />
        <label className="check"><input type="checkbox" checked={asPages} onChange={(e) => setAsPages(e.target.checked)} /> Several files are pages of one receipt</label>
        <button className="big secondary" onClick={onManual}>Enter without a receipt</button>
      </div>
      {msg && <p role="status" className="ok">{msg}</p>}
      {error && <p role="alert" className="error">{error}</p>}

      {pending.length > 0 && (
        <div className="group">
          <h3>Saved on this phone, not uploaded yet ({pending.length})</h3>
          <p className="hint">{pending[0].error ?? 'Uploading…'}</p>
          <button className="secondary" onClick={async () => { await flushOutbox(); const r = await reload(); void readQueue(r) }}>Try uploading now</button>
        </div>
      )}
      <List title="Needs you" rows={needs} onOpen={onOpen} empty="Nothing to review." reading={reading} />
      {inProgress.length > 0 && <List title="Being read" rows={inProgress} onOpen={onOpen} reading={reading} />}
      {waiting.length > 0 && <List title="Waiting for a parent" rows={waiting} onOpen={onOpen} reading={reading} />}
      {done.length > 0 && <List title="Recently done" rows={done} onOpen={onOpen} reading={reading} />}
      {rows === null && <p>Loading…</p>}
    </section>
  )
}

function List({ title, rows, onOpen, empty, reading }: { title: string; rows: InboxRow[]; onOpen: (id: string) => void; empty?: string; reading: string | null }) {
  return (
    <div className="group">
      <h3>{title}{rows.length ? ` (${rows.length})` : ''}</h3>
      {rows.length === 0 && empty && <p className="hint">{empty}</p>}
      <ul className="inbox">
        {rows.map((r) => {
          const amount = r.posted_total_cents ?? r.fields?.total_cents
          return (
            <li key={r.id}>
              <button className="row-btn" onClick={() => onOpen(r.id)}>
                <span className="m">{r.merchant || (r.source === 'camera' ? 'Photo' : 'Upload')}</span>
                <span className="d">{r.posted_date ?? r.fields?.date ?? new Date(r.created_at).toLocaleDateString()}</span>
                <span className="a">{amount != null ? formatCents(amount) : ''}</span>
                <span className={`badge s-${r.state}`}>{reading === r.id ? 'Reading…' : STATE_LABEL[r.state] ?? r.state}</span>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

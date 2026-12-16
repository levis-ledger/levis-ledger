// Capturing a receipt: keep it safely on the phone first, then compress, upload to private storage and register it.
// If the connection drops, the capture stays in this phone's outbox and is retried the next time the app opens
// (spec §12: capture now, process later; interrupted uploads are not lost and never duplicated).
import { rpc } from './api'
import { supabase } from './supabase'

export type Pending = { key: string; source: 'camera' | 'upload'; files: { blob: Blob; name: string }[]; notes?: string; createdAt: number; error?: string }
export type CaptureResult = { receiptId?: string; duplicateOf?: string }

const MAX_PDF = 10 * 1024 * 1024
const MAX_IMAGE_SIDE = 2200          // enough for small receipt print to stay legible
const TARGET_BYTES = 700 * 1024

// ------------------------------------------------------------------ outbox (IndexedDB on this phone)
function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('levis-ledger', 1)
    r.onupgradeneeded = () => r.result.createObjectStore('outbox', { keyPath: 'key' })
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
}
async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db()
  return new Promise((resolve, reject) => {
    const t = d.transaction('outbox', mode)
    const req = fn(t.objectStore('outbox'))
    t.oncomplete = () => resolve(req.result)
    t.onerror = () => reject(t.error)
  })
}
export const outbox = {
  list: () => tx<Pending[]>('readonly', (s) => s.getAll() as IDBRequest<Pending[]>),
  put: (p: Pending) => tx('readwrite', (s) => s.put(p)),
  remove: (key: string) => tx('readwrite', (s) => s.delete(key)),
}

// ------------------------------------------------------------------ file helpers
export async function sha256(blob: Blob): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function isPdf(b: Blob, name: string) { return b.type === 'application/pdf' || name.toLowerCase().endsWith('.pdf') }

/** Downsize and re-encode a photo as JPEG. Keeps the original if it is already small. */
export async function compressImage(file: Blob): Promise<Blob> {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' })
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bmp.width, bmp.height))
  if (scale === 1 && file.size <= TARGET_BYTES && file.type === 'image/jpeg') { bmp.close(); return file }
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bmp.width * scale)
  canvas.height = Math.round(bmp.height * scale)
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height)
  bmp.close()
  let out: Blob | null = null
  for (const q of [0.85, 0.75, 0.65]) {
    out = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', q))
    if (out && out.size <= TARGET_BYTES) break
  }
  if (!out) throw new Error('This photo could not be processed. Try taking it again.')
  return out
}

// ------------------------------------------------------------------ capture
export async function saveCapture(files: File[], source: 'camera' | 'upload', notes?: string): Promise<Pending> {
  if (files.length === 0) throw new Error('No file chosen.')
  for (const f of files) {
    if (isPdf(f, f.name)) { if (f.size > MAX_PDF) throw new Error('That PDF is larger than 10 MB.') }
    else if (!f.type.startsWith('image/') && !/\.(heic|heif|jpe?g|png|webp)$/i.test(f.name)) throw new Error(`${f.name} is not a photo or PDF.`)
  }
  const p: Pending = { key: crypto.randomUUID(), source, files: files.map((f) => ({ blob: f, name: f.name })), notes, createdAt: Date.now() }
  await outbox.put(p)
  return p
}

/** Upload one pending capture. Safe to run again after any failure: same key, same paths, no duplicates. */
export async function uploadPending(p: Pending): Promise<CaptureResult> {
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error('Signed out. Sign in again to upload.')
  const entries: { path: string; sha256: string; original_sha256: string; original_bytes: number; name: string }[] = []
  let n = 0
  for (const f of p.files) {
    n++
    const original = await sha256(f.blob)
    const existing = await rpc.receiptForFile(original)
    if (existing) { await outbox.remove(p.key); return { duplicateOf: existing } }
    const pdf = isPdf(f.blob, f.name)
    const body = pdf ? f.blob : await compressImage(f.blob)
    const path = `${user.id}/${p.key}/${n}.${pdf ? 'pdf' : 'jpg'}`
    const up = await supabase.storage.from('receipts').upload(path, body, { contentType: pdf ? 'application/pdf' : 'image/jpeg', upsert: false })
    if (up.error && !/exists|duplicate/i.test(up.error.message)) throw new Error(`Upload failed: ${up.error.message}`)
    entries.push({ path, sha256: await sha256(body), original_sha256: original, original_bytes: f.blob.size, name: f.name.slice(0, 200) })
  }
  const r = await rpc.registerReceipt({ idempotency_key: p.key, source: p.source, notes: p.notes ?? null, files: entries })
  await outbox.remove(p.key)
  return { receiptId: r.receipt_id, duplicateOf: r.duplicate_of }
}

/** Try every capture still waiting on this phone. Returns how many are still waiting. */
export async function flushOutbox(): Promise<number> {
  let left = 0
  for (const p of await outbox.list()) {
    try { await uploadPending(p) } catch (e) { left++; await outbox.put({ ...p, error: (e as Error).message }) }
  }
  return left
}

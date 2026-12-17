// `ops` Edge Function: the only door the Google Apps Script (levisledger@gmail.com) uses.
// Every request must carry the Apps Script connection key (x-ledger-token). Email content is treated as untrusted data:
// only the sender address is checked against family members, and only PDF/image bytes are kept (type sniffed, size capped).

import { HttpError, json, rpc, sha256Hex, signedUrl, upload } from '../_shared/server.ts'
import { MAX_EMAIL_FILE_BYTES, senderAddress, sniff } from '../_shared/sniff.ts'

declare const Deno: { serve(h: (r: Request) => Promise<Response>): void }

type Body = Record<string, unknown> & { action?: string }

function b64ToBytes(s: string): Uint8Array {
  const bin = atob(s.replace(/\s+/g, ''))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '')

async function handleEmail(b: Body): Promise<Response> {
  const messageId = str(b.message_id, 250)
  const part = str(b.part, 40)
  const from = str(b.from, 300)
  const subject = str(b.subject, 300)
  if (!messageId || !part) throw new HttpError(400, 'message_id and part are required')
  const ref = `gmail:${messageId}#${part}`
  const sender = senderAddress(from)
  const member = sender ? await rpc<string | null>('ops_sender_member', { p_email: sender }) : null
  if (!member) {
    await rpc('ops_log_email_refusal', { p_ref: ref, p_sender: from, p_subject: subject, p_outcome: 'sender_not_allowed',
                                          p_detail: 'sender is not a family member' })
    return json({ outcome: 'sender_not_allowed' })
  }
  const file = b.file as { base64?: string; name?: string } | undefined
  if (!file?.base64) throw new HttpError(400, 'file is required')
  if (file.base64.length > Math.ceil(MAX_EMAIL_FILE_BYTES / 3) * 4 + 8) {
    await rpc('ops_log_email_refusal', { p_ref: ref, p_sender: from, p_subject: subject, p_outcome: 'rejected', p_detail: 'file over 10 MB' })
    return json({ outcome: 'rejected', reason: 'file over 10 MB' })
  }
  const bytes = b64ToBytes(file.base64)
  const kind = sniff(bytes)
  if (!kind || bytes.length > MAX_EMAIL_FILE_BYTES) {
    const reason = kind ? 'file over 10 MB' : 'not a PDF or picture'
    await rpc('ops_log_email_refusal', { p_ref: ref, p_sender: from, p_subject: subject, p_outcome: 'rejected', p_detail: reason })
    return json({ outcome: 'rejected', reason })
  }
  const sha = await sha256Hex(bytes)
  const key = crypto.randomUUID()
  const path = `email/${key}/1.${kind.ext}`
  // Store first, then register; a repeat of the same message part is answered by ops_register_email_receipt.
  const args = { source_ref: ref, sender: from, subject, member_id: member, idempotency_key: key, path, sha256: sha,
                 bytes: bytes.length, name: str(file.name, 200) || `email.${kind.ext}` }
  // Ask first (already seen? same file stored? daily limit?) so nothing is uploaded needlessly.
  const first = await rpc<Record<string, unknown>>('ops_register_email_receipt', { p: { ...args, check_only: true } })
  if ('receipt_id' in first || 'duplicate_of' in first) {
    return json({ outcome: 'duplicate_of' in first ? 'duplicate' : 'receipt', ...first })
  }
  await upload('receipts', path, bytes, kind.mime)
  const r = await rpc<Record<string, unknown>>('ops_register_email_receipt', { p: args })
  return json({ outcome: 'duplicate_of' in r ? 'duplicate' : 'receipt', ...r })
}

async function handle(b: Body): Promise<Response> {
  switch (b.action) {
    case 'heartbeat':
      await rpc('ops_heartbeat', { p_source: str(b.source, 60), p_detail: b.detail ?? {} })
      return json({ ok: true })
    case 'email':
      return await handleEmail(b)
    case 'job':
      await rpc('ops_record_job', { p_job: str(b.job, 60), p_ok: b.ok === true, p_detail: b.detail ?? {}, p_error: str(b.error, 2000) || null })
      return json({ ok: true })
    case 'status':
      return json({ status: await rpc('ops_watchdog_status'), alerts: await rpc('ops_alerts_to_email') })
    case 'alerts_emailed':
      await rpc('ops_alerts_emailed', { p_ids: Array.isArray(b.ids) ? b.ids.map(Number) : [] })
      return json({ ok: true })
    case 'backup_snapshot':
      return json(await rpc('ops_backup_snapshot'))
    case 'files_to_copy': {
      const rows = await rpc<Array<{ file_id: string; storage_path: string; sha256: string; bytes: number; mime: string; created_at: string }>>(
        'ops_files_to_copy', { p_limit: Number(b.limit ?? 25) })
      const out = []
      for (const r of rows) out.push({ ...r, url: await signedUrl('receipts', r.storage_path, 900) })
      return json(out)
    }
    case 'file_copied': {
      const ok = await rpc<boolean>('ops_file_copied', { p_file: str(b.file_id, 40), p_drive_id: str(b.drive_file_id, 200),
                                                          p_sha256: str(b.sha256, 64), p_bytes: Number(b.bytes ?? 0) })
      return json({ ok })
    }
    default:
      throw new HttpError(400, 'unknown action')
  }
}

Deno.serve(async (req: Request) => {
  try {
    if (req.method !== 'POST') return json({ error: 'POST only' }, 405)
    const token = req.headers.get('x-ledger-token') ?? ''
    if (token.length < 32 || !(await rpc<boolean>('ops_check_token', { p_name: 'apps_script', p_token: token }))) {
      return json({ error: 'not allowed' }, 401)
    }
    const len = Number(req.headers.get('content-length') ?? 0)
    if (len > 15 * 1024 * 1024) return json({ error: 'request too large' }, 413)
    return await handle((await req.json()) as Body)
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500
    return json({ error: e instanceof Error ? e.message : 'error' }, status)
  }
})

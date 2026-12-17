// Small helpers for Edge Functions: call Postgres functions and Storage with the server key (never sent to browsers).
// Plain fetch, no libraries, so nothing has to be downloaded at run time.

declare const Deno: { env: { get(k: string): string | undefined } }

const URL_ = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '')

function serverKey(): string {
  const list = Deno.env.get('SUPABASE_SECRET_KEYS')
  if (list) {
    try {
      const v = Object.values(JSON.parse(list) as Record<string, string>)[0]
      if (v) return v
    } catch { /* fall through */ }
  }
  const k = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!k) throw new Error('server key missing')
  return k
}

function authHeaders(): Record<string, string> {
  const k = serverKey()
  // New-style secret keys (sb_secret_…) go only in apikey; legacy JWT keys also as a bearer token.
  return k.startsWith('sb_secret_') ? { apikey: k } : { apikey: k, Authorization: `Bearer ${k}` }
}

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

export async function rpc<T = unknown>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const res = await fetch(`${URL_}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  })
  const text = await res.text()
  if (!res.ok) {
    let msg = text
    try { msg = (JSON.parse(text) as { message?: string }).message ?? text } catch { /* keep text */ }
    throw new HttpError(res.status >= 500 ? 502 : 400, `${fn}: ${msg}`)
  }
  return (text ? JSON.parse(text) : null) as T
}

export async function upload(bucket: string, path: string, bytes: Uint8Array, contentType: string): Promise<void> {
  const res = await fetch(`${URL_}/storage/v1/object/${bucket}/${path}`, {
    method: 'POST',
    headers: { ...authHeaders(), 'Content-Type': contentType, 'x-upsert': 'false' },
    body: bytes as BodyInit,
  })
  if (!res.ok) throw new HttpError(502, `storage upload failed: ${res.status} ${await res.text()}`)
}

export async function signedUrl(bucket: string, path: string, seconds: number): Promise<string> {
  const res = await fetch(`${URL_}/storage/v1/object/sign/${bucket}/${path}`, {
    method: 'POST',
    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ expiresIn: seconds }),
  })
  if (!res.ok) throw new HttpError(502, `sign failed: ${res.status}`)
  const { signedURL } = (await res.json()) as { signedURL: string }
  return `${URL_}/storage/v1${signedURL}`
}

/** The signed-in user behind a browser request, or null. */
export async function userFromRequest(req: Request): Promise<string | null> {
  const auth = req.headers.get('Authorization') ?? ''
  if (!auth.startsWith('Bearer ')) return null
  const res = await fetch(`${URL_}/auth/v1/user`, { headers: { apikey: serverKey(), Authorization: auth } })
  if (!res.ok) return null
  const u = (await res.json()) as { id?: string }
  return u.id ?? null
}

export const cors: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource))
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('')
}

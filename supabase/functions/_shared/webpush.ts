// Standard Web Push (RFC 8291 message encryption, RFC 8292 VAPID) using only WebCrypto.
// No libraries and no paid service: the browser vendor's push service (Apple, Google, Mozilla) delivers for free.
// Runs in Supabase Edge Functions (Deno) and in Node 22 (tests).

const te = new TextEncoder()

export function b64u(data: ArrayBuffer | Uint8Array): string {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function unb64u(s: string): Uint8Array {
  const pad = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)
  const bin = atob(pad)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) { out.set(p, o); o += p.length }
  return out
}

export type Vapid = { publicKey: string; privateJwk: JsonWebKey }

/** A new VAPID key pair. The public key is what browsers need (base64url, 65-byte uncompressed point). */
export async function generateVapid(): Promise<Vapid> {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const raw = await crypto.subtle.exportKey('raw', kp.publicKey)
  const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey)
  return { publicKey: b64u(raw), privateJwk: jwk }
}

/** Signed VAPID token (JWT, ES256) for one push service origin, valid 12 hours. */
export async function vapidJwt(audience: string, subject: string, privateJwk: JsonWebKey, nowSec = Math.floor(Date.now() / 1000)): Promise<string> {
  const header = b64u(te.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
  const payload = b64u(te.encode(JSON.stringify({ aud: audience, exp: nowSec + 12 * 3600, sub: subject })))
  const key = await crypto.subtle.importKey('jwk', { ...privateJwk, key_ops: ['sign'] }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, te.encode(`${header}.${payload}`))
  return `${header}.${payload}.${b64u(sig)}`
}

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', ikm as BufferSource, 'HKDF', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: salt as BufferSource, info: info as BufferSource }, key, length * 8)
  return new Uint8Array(bits)
}

/** Encrypt a message for one browser subscription (aes128gcm, a single record). */
export async function encryptPayload(plaintext: Uint8Array, p256dh: string, auth: string,
                                     salt: Uint8Array = crypto.getRandomValues(new Uint8Array(16))): Promise<Uint8Array> {
  const uaPublic = unb64u(p256dh)
  const authSecret = unb64u(auth)
  if (uaPublic.length !== 65 || authSecret.length < 16) throw new Error('invalid subscription keys')
  const as = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey))
  const uaKey = await crypto.subtle.importKey('raw', uaPublic as BufferSource, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256))
  const ikm = await hkdf(authSecret, ecdh, concat(te.encode('WebPush: info\0'), uaPublic, asPublic), 32)
  const cek = await hkdf(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16)
  const nonce = await hkdf(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12)
  const key = await crypto.subtle.importKey('raw', cek as BufferSource, 'AES-GCM', false, ['encrypt'])
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce as BufferSource }, key,
                                                         concat(plaintext, new Uint8Array([2])) as BufferSource))
  const rs = new Uint8Array([0, 0, 16, 0])   // record size 4096
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, body)
}

export type Subscription = { endpoint: string; p256dh: string; auth: string }

/** Send one push. Returns the push service's HTTP status (201 = accepted, 404/410 = device gone). */
export async function sendPush(sub: Subscription, message: unknown, vapid: Vapid, subject: string,
                               fetchImpl: typeof fetch = fetch): Promise<number> {
  const url = new URL(sub.endpoint)
  if (url.protocol !== 'https:') throw new Error('push endpoint must be https')
  const body = await encryptPayload(te.encode(JSON.stringify(message)), sub.p256dh, sub.auth)
  const jwt = await vapidJwt(url.origin, subject, vapid.privateJwk)
  const res = await fetchImpl(sub.endpoint, {
    method: 'POST',
    headers: {
      TTL: String(3 * 24 * 3600),
      Urgency: 'normal',
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      Authorization: `vapid t=${jwt}, k=${vapid.publicKey}`,
    },
    body: body as BodyInit,
  })
  await res.body?.cancel()
  return res.status
}

// @vitest-environment node
// Web Push encryption and VAPID signing, checked against an independent decryption written with Node's own crypto
// (the way a browser decrypts). No network.
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { b64u, encryptPayload, generateVapid, sendPush, unb64u, vapidJwt } from '../supabase/functions/_shared/webpush'

function browserKeys() {
  const ecdh = createECDH('prime256v1'); ecdh.generateKeys()
  const auth = randomBytes(16)
  return { ecdh, p256dh: b64u(ecdh.getPublicKey()), auth: b64u(auth), authBuf: auth }
}

// RFC 8291 receiver side.
function decrypt(body: Uint8Array, ua: ReturnType<typeof browserKeys>): string {
  const b = Buffer.from(body)
  const salt = b.subarray(0, 16)
  const rs = b.readUInt32BE(16)
  const idlen = b[20]
  const asPublic = b.subarray(21, 21 + idlen)
  const ct = b.subarray(21 + idlen)
  expect(rs).toBe(4096)
  const secret = ua.ecdh.computeSecret(asPublic)
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), ua.ecdh.getPublicKey(), asPublic])
  const ikm = Buffer.from(hkdfSync('sha256', secret, ua.authBuf, info, 32))
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16))
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12))
  const d = createDecipheriv('aes-128-gcm', cek, nonce)
  d.setAuthTag(ct.subarray(ct.length - 16))
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()])
  expect(plain[plain.length - 1]).toBe(2)            // last-record delimiter
  return plain.subarray(0, plain.length - 1).toString('utf8')
}

describe('web push', () => {
  it('base64url round-trips', () => {
    const x = randomBytes(65)
    expect(Buffer.from(unb64u(b64u(x)))).toEqual(x)
  })

  it('a browser can decrypt what we send (RFC 8291 aes128gcm)', async () => {
    const ua = browserKeys()
    const msg = JSON.stringify({ title: 'Receipts to finish', body: 'You have 3 receipts waiting.', url: '/' })
    const body = await encryptPayload(new TextEncoder().encode(msg), ua.p256dh, ua.auth)
    expect(decrypt(body, ua)).toBe(msg)
  })

  it('the VAPID token is a valid ES256 signature for the push service origin', async () => {
    const v = await generateVapid()
    expect(unb64u(v.publicKey).length).toBe(65)
    const jwt = await vapidJwt('https://web.push.apple.com', 'https://levis-ledger.vercel.app', v.privateJwk, 1_800_000_000)
    const [h, p, s] = jwt.split('.')
    expect(JSON.parse(Buffer.from(unb64u(p)).toString())).toEqual({ aud: 'https://web.push.apple.com', exp: 1_800_000_000 + 43200, sub: 'https://levis-ledger.vercel.app' })
    const pub = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: v.privateJwk.x, y: v.privateJwk.y }, format: 'jwk' })
    expect(verify('sha256', Buffer.from(`${h}.${p}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(unb64u(s)))).toBe(true)
  })

  it('sends the standard headers and refuses non-https endpoints', async () => {
    const ua = browserKeys()
    const v = await generateVapid()
    let seen: { url: string; init: RequestInit } | null = null
    const status = await sendPush({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', p256dh: ua.p256dh, auth: ua.auth },
      { title: 'T', body: 'B' }, v, 'https://levis-ledger.vercel.app',
      (async (url: string, init: RequestInit) => { seen = { url, init }; return new Response(null, { status: 201 }) }) as typeof fetch)
    expect(status).toBe(201)
    const h = seen!.init.headers as Record<string, string>
    expect(h['Content-Encoding']).toBe('aes128gcm')
    expect(h.Authorization).toMatch(new RegExp(`^vapid t=[\\w-]+\\.[\\w-]+\\.[\\w-]+, k=${v.publicKey}$`))
    expect(JSON.parse(decrypt(seen!.init.body as Uint8Array, ua))).toEqual({ title: 'T', body: 'B' })
    await expect(sendPush({ endpoint: 'http://example.com/x', p256dh: ua.p256dh, auth: ua.auth }, {}, v, 's')).rejects.toThrow('https')
  })
})

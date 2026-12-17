// `push` Edge Function: phone and computer notifications (standard Web Push).
//   {action:'vapid_key'}  signed-in family member: the public key the browser needs to subscribe.
//   {action:'test'}       signed-in family member: send "Test notification" to their own devices now.
//   {action:'dispatch'}   pg_cron (x-ledger-token = cron key): deliver pending notifications.
// The VAPID key pair is created here on first use and kept in the database (ops.vapid); the private half never
// leaves the server. Notifications always also appear in the app, so a failed push loses nothing.

import { HttpError, json, cors, rpc, userFromRequest } from '../_shared/server.ts'
import { generateVapid, sendPush, type Vapid } from '../_shared/webpush.ts'

declare const Deno: { serve(h: (r: Request) => Promise<Response>): void; env: { get(k: string): string | undefined } }

const SUBJECT = Deno.env.get('VAPID_SUBJECT') ?? 'https://levis-ledger.vercel.app'

async function vapid(): Promise<Vapid> {
  const have = await rpc<{ public_key: string; private_jwk: JsonWebKey } | null>('ops_vapid')
  if (have) return { publicKey: have.public_key, privateJwk: have.private_jwk }
  const v = await generateVapid()
  const saved = await rpc<{ public_key: string; private_jwk: JsonWebKey }>('ops_save_vapid', { p_public: v.publicKey, p_private: v.privateJwk })
  return { publicKey: saved.public_key, privateJwk: saved.private_jwk }   // whoever saved first wins
}

type Item = { id: number; title: string; body: string; url: string; kind: string
              subs: Array<{ id: number; endpoint: string; p256dh: string; auth: string }> | null }

async function dispatch(onlyUser: string | null = null): Promise<{ sent: number; failed: number }> {
  const items = await rpc<Item[]>('ops_push_batch', { p_limit: 50, p_only_user: onlyUser })
  if (!items.length) return { sent: 0, failed: 0 }
  const keys = await vapid()
  let sent = 0, failed = 0
  for (const n of items) {
    const results = []
    for (const s of n.subs ?? []) {
      let status = 0
      try {
        status = await sendPush(s, { title: n.title, body: n.body, url: n.url, tag: `${n.kind}-${n.id}` }, keys, SUBJECT,
                                (u, i) => fetch(u, { ...i, signal: AbortSignal.timeout(10000) }))
      } catch { status = 0 }   // network trouble: retried later with backoff
      results.push({ sub_id: s.id, status })
      if (status >= 200 && status < 300) sent++; else failed++
    }
    await rpc('ops_push_result', { p: { notification_id: n.id, results } })
  }
  return { sent, failed }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    if (req.method !== 'POST') return json({ error: 'POST only' }, 405)
    const body = (await req.json().catch(() => ({}))) as { action?: string }
    if (body.action === 'dispatch') {
      const token = req.headers.get('x-ledger-token') ?? ''
      const ok = token.length >= 32 && ((await rpc<boolean>('ops_check_token', { p_name: 'cron', p_token: token }))
                                     || (await rpc<boolean>('ops_check_token', { p_name: 'apps_script', p_token: token })))
      if (!ok) return json({ error: 'not allowed' }, 401)
      return json(await dispatch())
    }
    const user = await userFromRequest(req)
    if (!user) return json({ error: 'sign in first' }, 401)
    if (body.action === 'vapid_key') return json({ public_key: (await vapid()).publicKey })
    if (body.action === 'test') {
      const id = await rpc<number | null>('ops_test_notification', { p_user: user })
      if (!id) return json({ error: 'not a family member' }, 403)
      return json(await dispatch(user))
    }
    throw new HttpError(400, 'unknown action')
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : 'error' }, e instanceof HttpError ? e.status : 500)
  }
})

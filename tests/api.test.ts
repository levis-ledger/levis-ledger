// Integration tests against the LOCAL Supabase stack only (npx supabase start).
// They exercise the real HTTP API the app uses: direct API access, invite-only sign-up, email-code sign-in.
import { createClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const URL = process.env.LOCAL_SUPABASE_URL ?? 'http://127.0.0.1:54321'
const ANON = process.env.LOCAL_SUPABASE_ANON_KEY
const SERVICE = process.env.LOCAL_SUPABASE_SERVICE_KEY
const run = Boolean(ANON && SERVICE) && URL.includes('127.0.0.1')

const opts = { auth: { persistSession: false, autoRefreshToken: false } }

describe.skipIf(!run)('API access control (local stack)', () => {
  const admin = createClient(URL, SERVICE!, opts)
  const ids: string[] = []
  const stamp = Date.now()
  const leviEmail = `levi+${stamp}@test.local`
  const outsiderEmail = `outsider+${stamp}@test.local`

  beforeAll(async () => {
    const { data: u, error } = await admin.auth.admin.createUser({ email: leviEmail, email_confirm: true })
    if (error) throw error
    ids.push(u.user.id)
    const { error: e2 } = await admin.from('members').insert({ user_id: u.user.id, role: 'levi', display_name: 'Levi (test)' })
    if (e2) throw e2
    const { data: o } = await admin.auth.admin.createUser({ email: outsiderEmail, email_confirm: true })
    ids.push(o!.user!.id)
  })

  afterAll(async () => {
    // members rows are kept by the audit design; test users are removed only from the disposable local stack.
    await admin.from('members').delete().in('user_id', ids)
    for (const id of ids) await admin.auth.admin.deleteUser(id)
  })

  it('anonymous visitors cannot read family data', async () => {
    const anon = createClient(URL, ANON!, opts)
    const { data, error } = await anon.from('members').select('*')
    expect(error ?? (data?.length === 0 ? 'empty' : 'leak')).not.toBe('leak')
  })

  it('public sign-up is disabled', async () => {
    const anon = createClient(URL, ANON!, opts)
    const { error } = await anon.auth.signUp({ email: `new+${stamp}@test.local`, password: 'Sup3r-secret-pass' })
    expect(error).not.toBeNull()
  })

  it('requesting a code for an unknown email creates no account', async () => {
    const anon = createClient(URL, ANON!, opts)
    const email = `ghost+${stamp}@test.local`
    await anon.auth.signInWithOtp({ email, options: { shouldCreateUser: false } })
    const { data } = await admin.auth.admin.listUsers()
    expect(data.users.some((u) => u.email === email)).toBe(false)
  })

  it('an invited member signs in with an email code and is recognised', async () => {
    const { data: link, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email: leviEmail })
    expect(error).toBeNull()
    const c = createClient(URL, ANON!, opts)
    const { error: vErr } = await c.auth.verifyOtp({ email: leviEmail, token: link.properties.email_otp, type: 'email' })
    expect(vErr).toBeNull()
    const { data: me } = await c.rpc('whoami')
    expect(me?.[0]?.role).toBe('levi')
    const { data: members } = await c.from('members').select('role')
    expect(members?.length).toBeGreaterThanOrEqual(1)
  })

  it('a signed-in account that was never invited sees nothing', async () => {
    const { data: link } = await admin.auth.admin.generateLink({ type: 'magiclink', email: outsiderEmail })
    const c = createClient(URL, ANON!, opts)
    await c.auth.verifyOtp({ email: outsiderEmail, token: link!.properties.email_otp, type: 'email' })
    const { data: me } = await c.rpc('whoami')
    expect(me).toEqual([])
    const { data: members } = await c.from('members').select('*')
    expect(members).toEqual([])
    const { data: files } = await c.storage.from('receipts').list()
    expect(files ?? []).toEqual([])
  })
})

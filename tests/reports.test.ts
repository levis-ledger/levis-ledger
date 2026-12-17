// Report figures through the real HTTP API (LOCAL Supabase only): the calls the dashboard, charts and report make.
// Spec §20, §21. Full rule coverage: supabase/tests/005_reports.test.sql.
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const URL = process.env.LOCAL_SUPABASE_URL ?? 'http://127.0.0.1:54321'
const ANON = process.env.LOCAL_SUPABASE_ANON_KEY
const SERVICE = process.env.LOCAL_SUPABASE_SERVICE_KEY
const run = Boolean(ANON && SERVICE) && URL.includes('127.0.0.1')
const opts = { auth: { persistSession: false, autoRefreshToken: false } }

async function signedIn(admin: SupabaseClient, email: string): Promise<SupabaseClient> {
  const { data: link, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email })
  if (error) throw error
  const c = createClient(URL, ANON!, opts)
  const { error: e2 } = await c.auth.verifyOtp({ email, token: link.properties.email_otp, type: 'email' })
  if (e2) throw e2
  return c
}
async function call<T>(c: SupabaseClient, fn: string, args: object = {}): Promise<T> {
  const { data, error } = await c.rpc(fn, args)
  if (error) throw new Error(error.message)
  return data as T
}
type Month = { month: string; personal_spent: number; parent_covered: number; fronted_for_friends: number }

describe.skipIf(!run)('report figures through the API (local stack)', () => {
  const admin = createClient(URL, SERVICE!, opts)
  const anon = createClient(URL, ANON!, opts)
  const stamp = Date.now()
  const users: string[] = []
  let levi: SupabaseClient, jeff: SupabaseClient, outsider: SupabaseClient
  let debit = 0, misc = 0

  beforeAll(async () => {
    for (const [email, role] of [[`levi.r+${stamp}@test.local`, 'levi'], [`jeff.r+${stamp}@test.local`, 'parent'], [`out.r+${stamp}@test.local`, null]] as const) {
      const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true })
      if (error) throw error
      users.push(data.user.id)
      if (role === 'levi') await admin.from('members').delete().eq('role', 'levi')
      if (role) {
        const { error: e } = await admin.from('members').insert({ user_id: data.user.id, role, display_name: role })
        if (e) throw e
      }
    }
    levi = await signedIn(admin, `levi.r+${stamp}@test.local`)
    jeff = await signedIn(admin, `jeff.r+${stamp}@test.local`)
    outsider = await signedIn(admin, `out.r+${stamp}@test.local`)
    debit = await call<number>(levi, 'add_payment_method', { p_nickname: `Debit r${stamp}`,
      p_account: await call<number>(levi, 'add_payment_account', { p_kind: 'levi_debit', p_label: `Levi debit r${stamp}`, p_last4: null }) })
    misc = ((await levi.from('categories').select('id,name')).data as { id: number; name: string }[]).find((c) => c.name.startsWith('Misc'))!.id
  })
  afterAll(async () => { await admin.from('members').delete().in('user_id', users) })

  it('a new expense shows up once in the month figures and its category, the same for Levi and a parent', async () => {
    const before = (await call<Month[]>(levi, 'report_months', { p_from: '2025-02-01', p_to: '2025-02-28' }))[0]
    await call(levi, 'post_expense', { p: { idempotency_key: crypto.randomUUID(), txn_date: '2025-02-14', merchant: `Report ${stamp}`,
      payment_method_id: debit, total_cents: 4321, lines: [{ amount_cents: 4321, bearer: 'levi', category_id: misc }] } })
    const after = (await call<Month[]>(levi, 'report_months', { p_from: '2025-02-01', p_to: '2025-02-28' }))[0]
    expect(after.personal_spent - before.personal_spent).toBe(4321)
    expect((await call<Month[]>(jeff, 'report_months', { p_from: '2025-02-01', p_to: '2025-02-28' }))[0]).toEqual(after)
    const cats = await call<{ category_id: number; personal: number }[]>(levi, 'report_categories', { p_from: '2025-02-01', p_to: '2025-02-28' })
    expect(cats.reduce((s, c) => s + Number(c.personal), 0)).toBe(after.personal_spent)
  })

  it('outsiders and anonymous visitors get nothing', async () => {
    expect(await call<unknown[]>(outsider, 'report_months', { p_from: '2025-02-01', p_to: '2025-02-28' })).toEqual([])
    const r = await anon.rpc('report_months', { p_from: '2025-02-01', p_to: '2025-02-28' })
    expect(r.error).not.toBeNull()
  })

  it('export reads every table the export lists, with no error, for a member', async () => {
    const { EXPORT_TABLES } = await import('../src/lib/export')
    for (const [t] of EXPORT_TABLES) {
      const r = await levi.from(t).select('*').limit(1)
      expect(r.error, t).toBeNull()
    }
  })
})

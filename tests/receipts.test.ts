// Receipt flow through the real HTTP API and real Storage (LOCAL Supabase only): upload, register, duplicate
// protection, reading results, confirmation, and that the app's split arithmetic equals the database's.
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { splitByWeights, splitReceipt } from '../src/lib/money'

const URL = process.env.LOCAL_SUPABASE_URL ?? 'http://127.0.0.1:54321'
const ANON = process.env.LOCAL_SUPABASE_ANON_KEY
const SERVICE = process.env.LOCAL_SUPABASE_SERVICE_KEY
const run = Boolean(ANON && SERVICE) && URL.includes('127.0.0.1')
const opts = { auth: { persistSession: false, autoRefreshToken: false } }

async function signedIn(admin: SupabaseClient, email: string): Promise<{ c: SupabaseClient; id: string }> {
  const { data: link, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email })
  if (error) throw error
  const c = createClient(URL, ANON!, opts)
  const { data, error: e2 } = await c.auth.verifyOtp({ email, token: link.properties.email_otp, type: 'email' })
  if (e2) throw e2
  return { c, id: data.user!.id }
}
const hex = async (b: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', b))].map((x) => x.toString(16).padStart(2, '0')).join('')

describe.skipIf(!run)('receipts through the API (local stack)', () => {
  const admin = createClient(URL, SERVICE!, opts)
  const stamp = Date.now()
  const users: string[] = []
  let levi: SupabaseClient, leviId: string, jeff: SupabaseClient, outsider: SupabaseClient
  let receiptId: string
  const photo = new TextEncoder().encode(`fake jpeg bytes ${stamp}`)

  beforeAll(async () => {
    // These tests share the local database with other test files; skip if a Levi already exists there.
    for (const [email, role] of [[`levi.r+${stamp}@test.local`, 'levi'], [`jeff.r+${stamp}@test.local`, 'parent'], [`out.r+${stamp}@test.local`, null]] as const) {
      const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true })
      if (error) throw error
      users.push(data.user.id)
      if (role) {
        if (role === 'levi') await admin.from('members').delete().eq('role', 'levi')
        const { error: e } = await admin.from('members').insert({ user_id: data.user.id, role, display_name: role })
        if (e) throw e
      }
    }
    ;({ c: levi, id: leviId } = await signedIn(admin, `levi.r+${stamp}@test.local`))
    ;({ c: jeff } = await signedIn(admin, `jeff.r+${stamp}@test.local`))
    ;({ c: outsider } = await signedIn(admin, `out.r+${stamp}@test.local`))
  })

  afterAll(async () => {
    await admin.from('members').delete().in('user_id', users)
  })

  it('Levi uploads a photo to his own private folder and registers it; size and type come from storage', async () => {
    const key = crypto.randomUUID()
    const path = `${leviId}/${key}/1.jpg`
    const up = await levi.storage.from('receipts').upload(path, photo, { contentType: 'image/jpeg' })
    expect(up.error).toBeNull()
    const sha = await hex(photo)
    const { data, error } = await levi.rpc('register_receipt', { p: { idempotency_key: key, source: 'camera',
      files: [{ path, sha256: sha, original_sha256: sha, original_bytes: 999999, name: 'IMG.jpg' }] } })
    expect(error).toBeNull()
    receiptId = data.receipt_id
    const { data: f } = await levi.from('receipt_files').select('bytes,mime').eq('receipt_id', receiptId).single()
    expect(f).toEqual({ bytes: photo.length, mime: 'image/jpeg' })
  })

  it('the same file again is recognised as an exact duplicate before anything is stored', async () => {
    const { data } = await levi.rpc('receipt_for_file', { p_original_sha256: await hex(photo) })
    expect(data).toBe(receiptId)
  })

  it('nobody can overwrite or delete a stored receipt file', async () => {
    const { data: f } = await levi.from('receipt_files').select('storage_path').eq('receipt_id', receiptId).single()
    const over = await levi.storage.from('receipts').upload(f!.storage_path, new Uint8Array([1, 2, 3]), { upsert: true, contentType: 'image/jpeg' })
    expect(over.error).not.toBeNull()
    await levi.storage.from('receipts').remove([f!.storage_path])
    const still = await levi.storage.from('receipts').download(f!.storage_path)
    expect(still.error).toBeNull()
  })

  it('Levi cannot upload into someone else\'s folder; an outsider cannot read receipts or files', async () => {
    const bad = await levi.storage.from('receipts').upload(`${users[1]}/${crypto.randomUUID()}/1.jpg`, photo, { contentType: 'image/jpeg' })
    expect(bad.error).not.toBeNull()
    const { data } = await outsider.from('receipt_inbox').select('id')
    expect(data).toEqual([])
    const { data: f } = await levi.from('receipt_files').select('storage_path').eq('receipt_id', receiptId).single()
    const dl = await outsider.storage.from('receipts').download(f!.storage_path)
    expect(dl.error).not.toBeNull()
  })

  it('a reading is stored and checked, then Levi confirms it with a split and Jeff approves', async () => {
    expect((await levi.rpc('claim_receipt', { p_receipt: receiptId })).data).toBe(true)
    const fields = { merchant: 'Five Guys', date: '2026-12-13', subtotal_cents: 1677, tax_cents: 126, tip_cents: 300, total_cents: 2103,
      items: [{ description: 'Little Cheeseburger', amount_cents: 819, taxable: true }, { description: 'Fries', amount_cents: 529, taxable: true },
              { description: 'Drink', amount_cents: 329, taxable: true }] }
    const s = await levi.rpc('save_extraction', { p_receipt: receiptId, p_tier: 'ocr', p_engine: 'test', p_raw_text: 'FIVE GUYS', p_confidence: 90, p_fields: fields })
    expect(s.error).toBeNull()
    expect(s.data.status).toBe('extracted')

    const acct = await levi.rpc('add_payment_account', { p_kind: 'parent_credit', p_label: `Visa ${stamp}`, p_last4: '1188' })
    const pm = await levi.rpc('add_payment_method', { p_nickname: `Physical ${stamp}`, p_account: acct.data })
    const { data: cats } = await levi.from('categories').select('id,name')
    const cat = (n: string) => cats!.find((c) => c.name.startsWith(n))!.id
    // By item: burger is Levi's (parents cover), fries + drink were for a friend Levi treated.
    const shares = splitReceipt(fields.items, 126, 300)
    const levisPart = shares[0].final, friendPart = shares[1].final + shares[2].final
    expect(levisPart + friendPart).toBe(2103)
    const post = await levi.rpc('post_receipt', { p_receipt: receiptId, p_expense: {
      idempotency_key: crypto.randomUUID(), txn_date: '2026-12-13', merchant: 'Five Guys', payment_method_id: pm.data, total_cents: 2103,
      lines: [{ amount_cents: levisPart, bearer: 'parents', category_id: cat('Restaurants') },
              { amount_cents: friendPart, bearer: 'friend_treated', category_id: cat('Meals') }] } })
    expect(post.error).toBeNull()
    expect((await levi.from('receipt_inbox').select('state').eq('id', receiptId).single()).data!.state).toBe('awaiting_approval')
    expect((await levi.rpc('approve_transactions', { p_ids: [post.data] })).error).not.toBeNull()
    expect((await jeff.rpc('approve_transactions', { p_ids: [post.data] })).data).toBe(1)
    expect((await levi.from('receipt_inbox').select('state').eq('id', receiptId).single()).data!.state).toBe('completed')
  })

  it('the app\'s split arithmetic gives exactly the database\'s answers', async () => {
    const cases: [number, number[]][] = [[656, [1999, 2149, 2399, 658, 1849]], [10000, [1, 1, 1]], [-1001, [3, 7]], [99999, [17, 0, 4, 9, 13]]]
    for (const [total, w] of cases) {
      const { data } = await levi.rpc('split_by_weights', { total_cents: total, weights: w })
      expect(splitByWeights(total, w)).toEqual(data)
    }
    const items = [{ amount_cents: 1999 }, { amount_cents: 845, taxable: false }, { amount_cents: 1250 }]
    const { data } = await levi.rpc('split_receipt', { items, tax_cents: 287, tip_cents: 800, fees_cents: 199, discount_cents: 300 })
    expect(splitReceipt(items, 287, 800, 199, 300).map((s) => s.final)).toEqual((data as { final_cents: number }[]).map((r) => r.final_cents))
  })
})

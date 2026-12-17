// @vitest-environment node
// Phase 6 end to end on the LOCAL stack: the real Apps Script (with stand-in Google services) talking to the real
// Edge Functions and database. Covers email intake, backups to Drive with verification, the watchdog, push delivery
// bookkeeping, and a full restore test. Failures are simulated on purpose (spec §29 Phase 6 gate).
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Message, Thread, loadScript, newEnv, writeTemp, type Env } from './appsScriptHarness'

const URL = process.env.LOCAL_SUPABASE_URL ?? 'http://127.0.0.1:54321'
const ANON = process.env.LOCAL_SUPABASE_ANON_KEY
const SERVICE = process.env.LOCAL_SUPABASE_SERVICE_KEY
const DB = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
const run = Boolean(ANON && SERVICE) && URL.includes('127.0.0.1')
const opts = { auth: { persistSession: false, autoRefreshToken: false } }
const FN = `${URL}/functions/v1`
const sql = (q: string) => execFileSync('psql', [DB, '-qAt', '-v', 'ON_ERROR_STOP=1', '-c', q]).toString().trim()

async function signedIn(admin: SupabaseClient, email: string) {
  const { data: link, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email })
  if (error) throw error
  const c = createClient(URL, ANON!, opts)
  const { data, error: e2 } = await c.auth.verifyOtp({ email, token: link.properties.email_otp, type: 'email' })
  if (e2) throw e2
  return { c, id: data.user!.id, token: data.session!.access_token }
}
const pdf = (text: string) => Buffer.from(`%PDF-1.4\n1 0 obj << >> endobj\n(${text})\n${'%'.repeat(200)}\n%%EOF\n`)

describe.skipIf(!run)('operations end to end (local stack)', () => {
  const admin = createClient(URL, SERVICE!, opts)
  const stamp = Date.now()
  const email = { levi: `levi.o+${stamp}@test.local`, jeff: `jeff.o+${stamp}@test.local`, out: `out.o+${stamp}@test.local` }
  const users: string[] = []
  let levi: Awaited<ReturnType<typeof signedIn>>, jeff: Awaited<ReturnType<typeof signedIn>>, out: Awaited<ReturnType<typeof signedIn>>
  let key = ''
  let env: Env
  let gas: ReturnType<typeof loadScript>

  beforeAll(async () => {
    for (const [e, role] of [[email.levi, 'levi'], [email.jeff, 'parent'], [email.out, null]] as const) {
      const { data, error } = await admin.auth.admin.createUser({ email: e, email_confirm: true })
      if (error) throw error
      users.push(data.user.id)
      if (role === 'levi') await admin.from('members').delete().eq('role', 'levi')
      if (role) { const { error: e2 } = await admin.from('members').insert({ user_id: data.user.id, role, display_name: role }); if (e2) throw e2 }
    }
    levi = await signedIn(admin, email.levi); jeff = await signedIn(admin, email.jeff); out = await signedIn(admin, email.out)
  })
  afterAll(async () => { await admin.from('members').delete().in('user_id', users) })

  // ---------------------------------------------------------------- connection key
  it('only a parent can create the Apps Script connection key; it is shown once and only its fingerprint is stored', async () => {
    expect((await levi.c.rpc('create_apps_script_key')).error?.message).toMatch(/only a parent/)
    expect((await out.c.rpc('create_apps_script_key')).error).not.toBeNull()
    const { data, error } = await jeff.c.rpc('create_apps_script_key')
    expect(error).toBeNull()
    key = data as string
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    expect(sql(`select count(*) from ops.service_tokens where token_sha256 = encode(extensions.digest('${key}', 'sha256'), 'hex')`)).toBe('1')
    expect(sql(`select count(*) from ops.service_tokens where token_sha256 = '${key}'`)).toBe('0')
    env = newEnv({ LEDGER_FUNCTIONS_URL: FN, LEDGER_KEY: key, ALERT_EMAIL: 'jeff@example.com' })
    gas = loadScript(env)
  })

  it('the ops door refuses requests without the right key, and server-only functions are closed to the app', async () => {
    const r1 = await fetch(`${FN}/ops`, { method: 'POST', body: JSON.stringify({ action: 'backup_snapshot' }) })
    expect(r1.status).toBe(401)
    const r2 = await fetch(`${FN}/ops`, { method: 'POST', headers: { 'x-ledger-token': 'f'.repeat(64) }, body: JSON.stringify({ action: 'backup_snapshot' }) })
    expect(r2.status).toBe(401)
    for (const c of [levi.c, jeff.c, createClient(URL, ANON!, opts)]) {
      expect((await c.rpc('ops_backup_snapshot')).error).not.toBeNull()
      expect((await c.rpc('ops_check_token', { p_name: 'apps_script', p_token: key })).error).not.toBeNull()
      expect((await c.rpc('ops_files_to_copy', { p_limit: 5 })).error).not.toBeNull()
    }
  })

  it('setup() creates labels, folders and four schedules, and emails Jeff once', () => {
    expect(gas.setup()).toBe('ok')
    expect(env.triggers.map((t) => t.handler).sort()).toEqual(['backupWeekly', 'exportMonthly', 'intake', 'watchdog'])
    expect(env.drive.root.at('LevisLedger/backups')).toBeDefined()
    expect(env.mail).toHaveLength(1)
    env.mail.length = 0
  })

  // ---------------------------------------------------------------- Gmail intake
  const receipt1 = pdf(`Target receipt ${Date.now()}`)
  it('forwarded receipts become inbox receipts owned by the forwarder; strangers and non-receipts are refused', async () => {
    const fromLevi = new Message({ from: `Levi <${email.levi}>`, subject: 'Fwd: Your Target receipt',
                                   attachments: [{ name: 'receipt.pdf', type: 'application/pdf', bytes: receipt1 },
                                                 { name: 'logo.png', type: 'image/png', bytes: Buffer.alloc(50) },          // too small: ignored
                                                 { name: 'virus.pdf', type: 'application/pdf', bytes: Buffer.from('MZ'.padEnd(400, 'x')) }] })  // not really a PDF
    const fromJeff = new Message({ from: email.jeff, subject: 'Fwd: Your Uber trip', body: 'Thanks for riding. Total $23.45 charged to Visa 1234.',
                                   html: '<p>Thanks for riding.</p><img src="https://tracker.example/p.gif"><script>alert(1)</script><a href="https://evil.example">Total $23.45</a>' })
    const stranger = new Message({ from: 'Promo <deals@shop.example>', subject: 'Big sale', attachments: [{ name: 'a.pdf', type: 'application/pdf', bytes: pdf('spam') }] })
    const empty = new Message({ from: email.levi, subject: 'hi', body: 'ok' })
    const own = new Message({ from: 'levisledger@gmail.com', subject: 'Levi\'s Ledger: Google jobs are set up', body: 'set up done here' })
    env.threads = [new Thread([fromLevi]), new Thread([fromJeff]), new Thread([stranger]), new Thread([empty]), new Thread([own])]

    const stats = gas.intake()
    expect(stats).toMatchObject({ messages: 4, receipts: 2, duplicates: 0, errors: 0 })
    expect([...env.threads[0].labels]).toEqual(['Levis Ledger/Received'])
    expect([...env.threads[2].labels]).toEqual(['Levis Ledger/Not from family'])
    expect([...env.threads[3].labels]).toEqual(['Levis Ledger/No receipt found'])

    const { data: rs } = await levi.c.from('receipts').select('id,source,source_ref,status,created_by,notes').eq('source', 'email').in('created_by', [levi.id, jeff.id]).order('created_at')
    expect(rs).toHaveLength(2)
    expect(rs![0]).toMatchObject({ status: 'queued', created_by: levi.id, source_ref: `gmail:${fromLevi.id}#att-1` })
    expect(rs![1]).toMatchObject({ created_by: jeff.id, source_ref: `gmail:${fromJeff.id}#body` })
    // The emailed body was turned into a PDF without the tracker picture, script or link.
    const { data: f } = await levi.c.from('receipt_files').select('storage_path,mime').eq('receipt_id', rs![1].id).single()
    expect(f!.mime).toBe('application/pdf')
    const text = Buffer.from(await (await levi.c.storage.from('receipts').download(f!.storage_path)).data!.arrayBuffer()).toString()
    expect(text).toContain('Total $23.45')
    expect(text).not.toMatch(/tracker|evil|alert/)
    expect(sql(`select string_agg(outcome || ':' || coalesce(detail, ''), ',' order by id) from ops.email_intake where outcome <> 'receipt'`))
      .toBe('rejected:not a PDF or picture,sender_not_allowed:sender is not a family member')
  })

  it('the same receipt forwarded again is a duplicate (nothing stored twice); running again changes nothing', async () => {
    const again = new Message({ from: email.levi, subject: 'Fwd: Fwd: Your Target receipt', attachments: [{ name: 'r.pdf', type: 'application/pdf', bytes: receipt1 }] })
    env.threads.push(new Thread([again]))
    const objectsBefore = sql(`select count(*) from storage.objects where bucket_id = 'receipts' and name like 'email/%'`)
    expect(gas.intake()).toMatchObject({ messages: 1, receipts: 0, duplicates: 1 })
    expect(gas.intake()).toMatchObject({ messages: 0 })
    expect(sql(`select count(*) from storage.objects where bucket_id = 'receipts' and name like 'email/%'`)).toBe(objectsBefore)
    expect(sql(`select count(*) from public.receipts where source = 'email' and created_by in ('${levi.id}', '${jeff.id}')`)).toBe('2')
  })

  it('a network outage is retried on the next run and nothing is lost or doubled', async () => {
    const m = new Message({ from: email.levi, subject: 'Gas', attachments: [{ name: 'gas.jpg', type: 'image/jpeg', bytes: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`gas ${stamp}`.padEnd(300, '.'))]) }] })
    env.threads.push(new Thread([m]))
    env.failFetches = 6                                  // every call in this run fails (3 tries each)
    expect(gas.intake()).toMatchObject({ errors: 1, receipts: 0 })
    expect(env.threads.at(-1)!.labels.size).toBe(0)     // still waiting, not labelled
    env.failFetches = 0
    expect(gas.intake()).toMatchObject({ receipts: 1, errors: 0 })
    expect(sql(`select count(*) from public.receipts where source = 'email' and created_by in ('${levi.id}', '${jeff.id}')`)).toBe('3')
    const { data } = await jeff.c.rpc('system_status')
    expect(data.gmail_intake_last).not.toBeNull()
    expect(data.emails_last_week).toBeGreaterThanOrEqual(3)
  })

  it('persistent intake failure (3 runs in a row) raises an alert; the next good run clears it', async () => {
    const m = new Message({ from: email.levi, subject: 'later', attachments: [{ name: 'x.pdf', type: 'application/pdf', bytes: pdf(`later ${stamp}`) }] })
    env.threads.push(new Thread([m]))
    env.failAction = 'email'                             // the server keeps failing on this message
    for (let i = 0; i < 3; i++) expect(gas.intake()).toMatchObject({ errors: 1 })
    env.failAction = null
    expect(sql(`select count(*) from ops.alerts where key = 'job-gmail_intake' and resolved_at is null`)).toBe('1')
    gas.intake()
    expect(sql(`select count(*) from ops.alerts where key = 'job-gmail_intake' and resolved_at is null`)).toBe('0')
  })

  // ---------------------------------------------------------------- backups
  it('weekly backup: full snapshot and every receipt file in Drive, each read back and verified', async () => {
    const manifest = gas.backupWeekly() as { backup: { sha256: string; name: string }; row_counts: Record<string, number> }
    expect(manifest.row_counts.receipts).toBeGreaterThanOrEqual(4)
    const backups = env.drive.root.at('LevisLedger/backups')!.files
    expect(backups.map((f) => f.getName()).sort()).toEqual([manifest.backup.name, manifest.backup.name.replace('.json', '.manifest.json')].sort())
    expect(sql(`select count(*) from public.receipt_files f where not exists (select 1 from ops.file_copies c where c.file_id = f.id)`)).toBe('0')
    expect(sql(`select count(*) = (select count(*) from public.receipt_files) from ops.file_copies c join public.receipt_files f on f.id = c.file_id and f.sha256 = c.sha256`)).toBe('t')
    const { data } = await jeff.c.rpc('system_status')
    expect(data.backup_last).not.toBeNull()
    expect(data.files_copied).toBe(data.files_total)
    // The snapshot holds member emails but no secrets.
    const snap = backups.find((f) => f.getName() === manifest.backup.name)!.getBlob().getDataAsString()
    expect(snap).toContain(email.levi)
    expect(snap).not.toMatch(/token_sha256|private_jwk|decrypted_secret|encrypted_password/)
  })

  it('a Drive copy that does not match is refused and raises an urgent alert', async () => {
    const m = new Message({ from: email.levi, subject: 'one more', attachments: [{ name: 'y.pdf', type: 'application/pdf', bytes: pdf(`one more ${stamp}`) }] })
    env.threads.push(new Thread([m]))
    env.drive.corruptNext = 1                            // Drive "loses" a bit in the next file it stores
    gas.intake()
    expect(sql(`select count(*) from ops.alerts where key like 'copy-mismatch-%' and severity = 'critical' and resolved_at is null`)).toBe('1')
    expect(sql(`select count(*) from public.receipt_files f where not exists (select 1 from ops.file_copies c where c.file_id = f.id)`)).toBe('1')
  })

  // ---------------------------------------------------------------- watchdog
  it('watchdog emails open alerts once a day, not every hour', () => {
    expect(gas.watchdog().problems).toEqual([])
    const alertMail = env.mail.filter((m) => m.subject.includes('need attention'))
    expect(alertMail).toHaveLength(1)
    expect(alertMail[0].subject).toContain('URGENT')
    expect(alertMail[0].body).toContain('did not match')
    gas.watchdog()
    expect(env.mail.filter((m) => m.subject.includes('need attention'))).toHaveLength(1)
  })

  it('app website down: one email on the second hour in a row', () => {
    env.mail.length = 0
    env.appStatus = 503
    gas.watchdog(); expect(env.mail).toHaveLength(0)
    gas.watchdog(); expect(env.mail.map((m) => m.subject)).toEqual(["Levi's Ledger: The app website is not loading"])
    env.appStatus = 200
    gas.watchdog(); expect(env.mail.at(-1)!.subject).toContain('back to normal')
  })

  it('database unreachable: silent the first hour, one email with the restore link the second hour, "back to normal" after', () => {
    env.mail.length = 0
    env.props.LEDGER_FUNCTIONS_URL = 'http://127.0.0.1:9/functions/v1'      // nothing listens here: like a paused project
    gas.watchdog()
    expect(env.mail.filter((m) => m.subject.includes('database'))).toHaveLength(0)
    gas.watchdog()
    const mails = env.mail.filter((m) => m.body.includes('database is not answering'))
    expect(mails).toHaveLength(1)
    expect(mails[0].body).toContain('supabase.com/dashboard/project/gvtvitcckqupzvgztjua')
    gas.watchdog()
    expect(env.mail.filter((m) => m.body.includes('database is not answering'))).toHaveLength(1)
    env.props.LEDGER_FUNCTIONS_URL = FN
    gas.watchdog()
    expect(env.mail.some((m) => m.subject.includes('back to normal') && m.body.includes('db'))).toBe(true)
  })

  // ---------------------------------------------------------------- notifications and push
  it('family members get the push public key; a device subscription is saved for its owner only', async () => {
    const res = await fetch(`${FN}/push`, { method: 'POST', headers: { Authorization: `Bearer ${levi.token}` }, body: JSON.stringify({ action: 'vapid_key' }) })
    const { public_key } = await res.json()
    expect(Buffer.from(public_key.replace(/-/g, '+').replace(/_/g, '/'), 'base64')).toHaveLength(65)
    expect((await fetch(`${FN}/push`, { method: 'POST', body: JSON.stringify({ action: 'vapid_key' }) })).status).toBe(401)
    const sub = { endpoint: `https://push.invalid/sub/${stamp}`, p256dh: 'B' + 'A'.repeat(86), auth: 'A'.repeat(22), device_label: 'test' }
    expect((await levi.c.rpc('save_push_subscription', { p: sub })).error).toBeNull()
    expect((await out.c.rpc('save_push_subscription', { p: { ...sub, endpoint: sub.endpoint + 'x' } })).error).not.toBeNull()
    expect((await jeff.c.from('push_subscriptions').select('id')).data).toHaveLength(0)       // can't see Levi's devices
    expect((await levi.c.from('push_subscriptions').select('id')).data).toHaveLength(1)
  })

  it('a push that cannot be delivered is retried with backoff and stays readable in the app', async () => {
    const res = await fetch(`${FN}/push`, { method: 'POST', headers: { Authorization: `Bearer ${levi.token}` }, body: JSON.stringify({ action: 'test' }) })
    expect(await res.json()).toEqual({ sent: 0, failed: 1 })
    const { data } = await levi.c.from('notifications').select('title,push_status,push_attempts,read_at').eq('kind', 'system')
    expect(data).toEqual([{ title: 'Test notification', push_status: 'pending', push_attempts: 1, read_at: null }])
    expect(sql(`select push_next_at > now() + interval '10 minutes' from public.notifications where user_id = '${levi.id}' and kind = 'system'`)).toBe('t')
    expect((await levi.c.rpc('mark_notifications_read')).error).toBeNull()
    expect((await levi.c.from('notifications').select('read_at').eq('kind', 'system')).data![0].read_at).not.toBeNull()
    expect((await jeff.c.from('notifications').select('id').eq('user_id', levi.id)).data).toHaveLength(0)
  })

  it('pg_cron\'s push call reaches the push function with the cron key from Vault', async () => {
    sql(`insert into ops.config values ('functions_url', 'http://kong:8000/functions/v1') on conflict (key) do update set value = excluded.value`)
    sql(`update public.notifications set push_next_at = now() where user_id = '${levi.id}'`)
    const id = sql(`select ops.dispatch_push()`)
    let status = ''
    for (let i = 0; i < 40 && !status; i++) {
      await new Promise((r) => setTimeout(r, 250))
      status = sql(`select status_code || ' ' || coalesce(content, '') from net._http_response where id = ${id}`)
    }
    // ops_push_batch is quiet from 9 PM to 8 AM Eastern, so either a delivery attempt or an empty batch is correct.
    expect(status).toMatch(/^200 \{"sent":0,"failed":[01]\}$/)
    sql(`delete from ops.config where key = 'functions_url'`)
  })

  // ---------------------------------------------------------------- restore test
  it('restore test: wipe, restore from the Drive backup and copies, and every table and balance matches', async () => {
    const backup = env.drive.root.at('LevisLedger/backups')!.files.find((f) => !f.getName().includes('manifest'))!
    const path = writeTemp(`backup-${stamp}.json`, backup.getBlob().bytes)
    const dir = writeTemp(`files-${stamp}`, '')
    execFileSync('rm', [dir]); mkdirSync(dir)
    env.drive.root.at('LevisLedger/receipt-archive')!.allFiles().forEach((f, i) => writeFileSync(join(dir, `${i}.bin`), f.getBlob().bytes))
    // Lose one receipt file from storage, as if it had been damaged.
    const victim = sql(`select f.storage_path from public.receipt_files f join ops.file_copies c on c.file_id = f.id where f.created_by = '${levi.id}' order by f.created_at limit 1`)
    await admin.storage.from('receipts').remove([victim])
    const out1 = execFileSync('node', ['scripts/restore-test.mjs', path, '--files', dir], { env: { ...process.env, LOCAL_SUPABASE_SERVICE_KEY: SERVICE } }).toString()
    const report = JSON.parse(out1)
    expect(report).toMatchObject({ ok: true, files_restored: 1, mismatches: [] })
    expect(report.rows).toBeGreaterThan(10)
    expect(sql(`select (public.ops_backup_snapshot() -> 'balances') = (select ops.balance_fingerprint(ops.levi_id()))`)).toBe('t')
    // Production is protected: a non-local database is refused.
    expect(() => execFileSync('node', ['scripts/restore-test.mjs', path, '--db', 'postgresql://u:p@db.gvtvitcckqupzvgztjua.supabase.co:5432/postgres'], { stdio: 'pipe' })).toThrow()
  })
})

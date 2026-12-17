#!/usr/bin/env node
// Restore a Levi's Ledger backup into a DISPOSABLE database and prove it matches (spec §24, Phase 6 gate).
//
//   node scripts/restore-test.mjs <backup.json> [--files <folder of Drive receipt copies>] [--db <postgres url>]
//                                  [--api <supabase url> --service-key <key>]
//
// Defaults to the local Supabase stack. It refuses any database that is not on this computer, so production can
// never be overwritten by a test. Steps: wipe the app tables, load every row from the backup (history guards and
// foreign-key checks are paused only for this load), put back any missing receipt files from the Drive copies,
// then recompute the backup fingerprint and compare every table's checksum and every balance.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d }
const file = args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')))
const db = opt('--db', 'postgresql://postgres:postgres@127.0.0.1:54322/postgres')
const api = opt('--api', 'http://127.0.0.1:54321')
const key = opt('--service-key', process.env.LOCAL_SUPABASE_SERVICE_KEY)
const filesDir = opt('--files')
if (!file) { console.error('usage: restore-test.mjs <backup.json> [--files dir]'); process.exit(2) }
const host = new URL(db.replace(/^postgres(ql)?:/, 'http:')).hostname
if (!['127.0.0.1', 'localhost', '::1'].includes(host) || !/127\.0\.0\.1|localhost/.test(api)) {
  console.error('Refusing: restore tests only run against a database on this computer.'); process.exit(2)
}

const psql = (sql) => execFileSync('psql', [db, '-v', 'ON_ERROR_STOP=1', '-qAt', '-f', '-'], { input: sql, maxBuffer: 256 << 20 }).toString().trim()
const lit = (s) => `'${String(s).replace(/'/g, "''")}'`

const backup = JSON.parse(readFileSync(file, 'utf8'))
if (backup.format !== 'levis-ledger-backup-1') throw new Error('not a Levi\'s Ledger backup')
const report = { backup_created_at: backup.created_at, tables: 0, rows: 0, files_restored: 0, mismatches: [] }

// 1. Schema must be the same version as the backup (restore the code first, then the data).
const migrations = JSON.parse(psql('select coalesce(json_agg(version order by version), \'[]\') from supabase_migrations.schema_migrations'))
const missing = backup.migrations.filter((v) => !migrations.includes(v))
if (missing.length) throw new Error(`database is missing migrations ${missing.join(', ')}: apply them first`)

// 2. Load the data in one transaction.
const tables = Object.keys(backup.tables)
for (const t of tables) if (!/^(ops\.)?[a-z_]+$/.test(t)) throw new Error(`unexpected table name in backup: ${t}`)
let sql = 'begin;\nset local session_replication_role = replica;\n'
for (const u of backup.users) {
  sql += `insert into auth.users (id, email, aud, role, email_confirmed_at, created_at, updated_at, instance_id)
          values (${lit(u.id)}, ${lit(u.email)}, 'authenticated', 'authenticated', now(), now(), now(), '00000000-0000-0000-0000-000000000000')
          on conflict (id) do nothing;\n`
}
const q = (t) => (t.includes('.') ? t : `public.${t}`)
sql += `truncate ${tables.map(q).join(', ')};\n`
for (const t of tables) {
  const rows = backup.tables[t]
  report.tables++; report.rows += rows.length
  if (!rows.length) continue
  sql += `do $r$ declare cols text; begin
    select string_agg(quote_ident(attname), ',' order by attnum) into cols from pg_attribute
     where attrelid = '${q(t)}'::regclass and attnum > 0 and not attisdropped and attgenerated = '';
    execute format('insert into %s (%s) overriding system value select %s from jsonb_populate_recordset(null::%s, $1)',
                   '${q(t)}', cols, cols, '${q(t)}') using ${lit(JSON.stringify(rows))}::jsonb;
  end $r$;\n`
}
// Identity counters continue after the highest restored id.
sql += `do $s$ declare r record; begin
  for r in select format('%I.%I', n.nspname, c.relname) t, a.attname col from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
            where n.nspname in ('public', 'ops') and a.attidentity <> '' and c.relkind = 'r' loop
    execute format('select setval(pg_get_serial_sequence(%L, %L), coalesce((select max(%I) from %s), 0) + 1, false)',
                   r.t, r.col, r.col, r.t);
  end loop; end $s$;\ncommit;\n`
psql(sql)

// 3. Receipt files missing from storage come back from the Drive copies (matched by fingerprint).
if (filesDir) {
  const wanted = JSON.parse(psql(`select coalesce(json_agg(json_build_object('path', f.storage_path, 'sha', f.sha256, 'mime', f.mime)), '[]')
    from public.receipt_files f where not exists (select 1 from storage.objects o where o.bucket_id = 'receipts' and o.name = f.storage_path)`))
  const bySha = new Map()
  const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else bySha.set(createHash('sha256').update(readFileSync(p)).digest('hex'), p) } }
  walk(filesDir)
  for (const w of wanted) {
    const p = bySha.get(w.sha)
    if (!p) { report.mismatches.push(`receipt file not found in Drive copies: ${w.path}`); continue }
    const res = await fetch(`${api}/storage/v1/object/receipts/${w.path}`, { method: 'POST', body: readFileSync(p),
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': w.mime } })
    if (!res.ok) report.mismatches.push(`could not put back ${w.path}: ${res.status}`); else report.files_restored++
  }
}

// 4. Prove it: recompute the fingerprint and compare.
const now = JSON.parse(psql('select public.ops_backup_snapshot() - \'tables\''))
for (const t of tables) {
  if (now.table_md5[t] !== backup.table_md5[t]) report.mismatches.push(`table ${t}: checksum differs`)
}
if (JSON.stringify(now.balances) !== JSON.stringify(backup.balances)) report.mismatches.push('balances differ')
const missingFiles = Number(psql(`select count(*) from public.receipt_files f where not exists
  (select 1 from storage.objects o where o.bucket_id = 'receipts' and o.name = f.storage_path)`))
if (missingFiles) report.mismatches.push(`${missingFiles} receipt file(s) still missing from storage`)
report.ok = report.mismatches.length === 0
console.log(JSON.stringify(report, null, 1))
process.exit(report.ok ? 0 : 1)

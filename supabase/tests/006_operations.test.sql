-- Phase 6: notifications and reminders, alerts and health checks, push bookkeeping, email intake and backup checks.
-- Spec §14, §22, §23, §24. The Edge Functions and Apps Script are tested end to end in tests/operations.test.ts.
begin;
-- Rules here predate the 1/3rd Monthly Savings hold (D-013); it is tested in 007_monthly_hold.test.sql.
update public.family_settings set hold_one_third = false where id;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-00000000000a', 'levi@test.local',    'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000b', 'jeff@test.local',    'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000c', 'valerie@test.local', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000d', 'stranger@test.local','authenticated', 'authenticated');
insert into public.members (user_id, role, display_name) values
  ('00000000-0000-0000-0000-00000000000a', 'levi',   'Levi'),
  ('00000000-0000-0000-0000-00000000000b', 'parent', 'Jeff'),
  ('00000000-0000-0000-0000-00000000000c', 'parent', 'Valerie');

create function pg_temp.login(who text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub',
           case who when 'levi' then '00000000-0000-0000-0000-00000000000a' when 'jeff' then '00000000-0000-0000-0000-00000000000b'
                    when 'valerie' then '00000000-0000-0000-0000-00000000000c' else '00000000-0000-0000-0000-00000000000d' end,
           'role', 'authenticated')::text, true),
         set_config('role', 'authenticated', true);
$$;
create function pg_temp.admin() returns void language sql as $$
  select set_config('role', 'postgres', true), set_config('request.jwt.claims', '', true);
$$;
create function pg_temp.notes(who text, k text) returns bigint language sql security definer as $$
  select count(*) from public.notifications
   where kind = k and user_id = case who when 'levi' then '00000000-0000-0000-0000-00000000000a'::uuid
                                         when 'jeff' then '00000000-0000-0000-0000-00000000000b'::uuid
                                         else '00000000-0000-0000-0000-00000000000c'::uuid end
$$;
grant execute on function pg_temp.notes(text, text) to authenticated;
create function pg_temp.parent_notes(out n bigint) language sql security definer as $$
  select count(*) from public.notifications n join public.members m on m.user_id = n.user_id where m.role = 'parent'
$$;
grant execute on function pg_temp.parent_notes() to authenticated;
-- a moment in Eastern time
create function pg_temp.et(ts text) returns timestamptz language sql as $$ select (ts::timestamp) at time zone 'America/New_York' $$;

-- ===================================================================== access
select ok((select relrowsecurity from pg_class where oid = 'public.notifications'::regclass), 'notifications have row-level security');
select ok((select relrowsecurity from pg_class where oid = 'public.push_subscriptions'::regclass), 'push subscriptions have row-level security');
select ok(not has_schema_privilege('authenticated', 'ops', 'usage'), 'signed-in users cannot reach the ops schema');
select ok(not has_schema_privilege('anon', 'ops', 'usage'), 'anonymous users cannot reach the ops schema');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname like 'ops\_%'
              and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))),
          0, 'no server-only ops_ function can be called by the app or anonymously');
select ok((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname like 'ops\_%' and has_function_privilege('service_role', p.oid, 'execute')) >= 17,
          'the Edge Functions (service role) can call the ops_ functions');
select ok(not has_table_privilege('authenticated', 'public.notifications', 'insert')
          and not has_table_privilege('authenticated', 'public.notifications', 'update')
          and not has_table_privilege('authenticated', 'public.push_subscriptions', 'insert'), 'no direct writes to notification tables');
select is((select count(*)::int from cron.job where jobname like 'ledger-%'), 4, 'four scheduled database jobs');
select ok(exists (select 1 from vault.secrets where name = 'ledger_cron_token')
          and exists (select 1 from ops.service_tokens where name = 'cron'), 'the cron key exists in Vault, its fingerprint in ops');

-- ===================================================================== setup: cards and categories
select pg_temp.login('levi');
select public.add_payment_method('Debit card', public.add_payment_account('levi_debit', 'Levi checking debit', '1234'));
select public.add_payment_method('Physical', public.add_payment_account('parent_credit', 'Parents Visa'));
create temp table t (k text primary key, v uuid);
grant all on t to authenticated;
create function pg_temp.exp(key text, method text, total bigint, bearer text, extra jsonb default '{}') returns uuid language plpgsql as $$
declare i uuid;
begin
  i := public.post_expense(jsonb_build_object('idempotency_key', gen_random_uuid(), 'txn_date', app.today(), 'merchant', key,
         'payment_method_id', (select id from public.payment_methods where nickname = method), 'total_cents', total,
         'lines', jsonb_build_array(jsonb_build_object('amount_cents', total, 'bearer', bearer,
                                                       'category_id', (select min(id) from public.categories)))) || extra);
  insert into t values (key, i) on conflict (k) do update set v = excluded.v;
  return i;
end $$;

-- ===================================================================== event notifications
select pg_temp.exp('Pizza', 'Physical', 2400, 'parents');
select pg_temp.exp('Shoes', 'Physical', 6000, 'parents');
select pg_temp.exp('Gas', 'Physical', 3000, 'parents');
select is((select n from pg_temp.parent_notes()), 0::bigint, 'parents are not notified about each expense (spec §22)');

select pg_temp.login('jeff');
select public.reject_transaction((select v from t where k = 'Pizza'), 'Was this a family dinner?');
select public.approve_transactions(array[(select v from t where k = 'Shoes')]);
select public.approve_transactions(array[(select v from t where k = 'Gas')]);
select is(pg_temp.notes('levi', 'rejected'), 1::bigint, 'Levi is told when a parent sends an expense back');
select is(pg_temp.notes('levi', 'approved'), 1::bigint, 'approvals make one notification a day, not one per item');
select is((select body from public.notifications where kind = 'rejected'), null, 'a parent cannot read Levi''s notifications');
select pg_temp.exp('Gas fix', 'Physical', 2800, 'parents', jsonb_build_object('replaces_id', (select v from t where k = 'Gas'), 'reason', 'pump price'));
select is(pg_temp.notes('levi', 'correction'), 1::bigint, 'Levi is told when a parent corrects his expense');

select pg_temp.login('levi');
select alike((select body from public.notifications where kind = 'rejected'), '%family dinner%', 'Levi sees the reason');
select pg_temp.admin();
update public.transactions set approval = 'approved', approved_at = now() where approval in ('pending', 'rejected');
select pg_temp.login('jeff');
select public.open_settlement(app.today(), 'December');
select is(pg_temp.notes('levi', 'settlement'), 1::bigint, 'Levi is told a settlement was started');
select is(pg_temp.notes('jeff', 'settlement'), 0::bigint, 'the parent who started it is not told');
select pg_temp.login('levi');
select public.confirm_settlement((select id from public.settlement_periods where status = 'open'),
                                 (select fingerprint from public.settlement_summary((select id from public.settlement_periods where status = 'open'))));
select is(pg_temp.notes('jeff', 'settlement'), 1::bigint, 'when Levi confirms, each parent is told it is their turn');
select is(pg_temp.notes('levi', 'settlement'), 1::bigint, 'Levi is not told about his own confirmation');

-- ===================================================================== reminders
select pg_temp.admin();
insert into public.receipts (idempotency_key, source, status) values (gen_random_uuid(), 'camera', 'needs_review'), (gen_random_uuid(), 'camera', 'queued');
-- 2026-12-20 is a Sunday (Levi's default reminder day).
select is(ops.generate_reminders(pg_temp.et('2026-12-20 03:00')), 0, 'no reminders at night');
select ok(ops.generate_reminders(pg_temp.et('2026-12-20 10:00')) >= 1, 'Sunday 10 AM: reminder sent');
select is(pg_temp.notes('levi', 'receipts_weekly'), 1::bigint, 'weekly receipts reminder when receipts are waiting');
select alike((select body from public.notifications where kind = 'receipts_weekly'), 'You have 2 receipts waiting%', 'it says how many');
select ops.generate_reminders(pg_temp.et('2026-12-20 15:00'));
select is(pg_temp.notes('levi', 'receipts_weekly'), 1::bigint, 'only once a week, however often the job runs');
select ops.generate_reminders(pg_temp.et('2026-12-21 10:00'));
select is(pg_temp.notes('levi', 'receipts_weekly'), 1::bigint, 'not on other days');
select ops.generate_reminders(pg_temp.et('2026-12-28 10:00'));
select is(pg_temp.notes('levi', 'month_end'), 1::bigint, 'month-end reminder 3 days before the end (Dec 28)');
select pg_temp.login('levi');
select public.set_reminder_options(1, 5);
select pg_temp.login('jeff');
select throws_ok($$select public.set_reminder_options(2, 2)$$, '42501', null, 'only Levi chooses his reminder day');
select pg_temp.admin();
select ops.generate_reminders(pg_temp.et('2026-12-21 10:00'));
select is(pg_temp.notes('levi', 'receipts_weekly'), 2::bigint, 'Levi can move his reminder to Monday');
-- Parents: monthly approval reminder on the 1st.
select pg_temp.login('levi');
select pg_temp.exp('Movie', 'Physical', 1500, 'parents');
select pg_temp.admin();
select ops.generate_reminders(pg_temp.et('2027-01-01 09:30'));
select ops.generate_reminders(pg_temp.et('2027-01-01 12:30'));
select is(pg_temp.notes('jeff', 'approvals_monthly') + pg_temp.notes('valerie', 'approvals_monthly'), 2::bigint,
          'each parent gets one monthly approval reminder');
-- Overspending: 90% of this month's budget.
select pg_temp.login('levi');
select public.set_monthly_budget(app.month_start(app.today()), 10000);
select pg_temp.exp('Big lunch', 'Debit card', 9200, 'levi');
select pg_temp.admin();
select ops.generate_reminders((app.today() + time '12:00') at time zone 'America/New_York');
select is((select title from public.notifications where kind = 'budget'), '92% of this month''s budget used', 'overspending warning at 90%');
select ops.generate_reminders((app.today() + time '13:00') at time zone 'America/New_York');
select is(pg_temp.notes('levi', 'budget'), 1::bigint, 'once per level per month');
select is(current_setting('request.jwt.claims', true), '', 'reminders leave no borrowed identity behind');

-- ===================================================================== daily checks and alerts
select pg_temp.admin();
delete from public.notifications where kind = 'system';
select is((ops.daily_checks() ->> 'missing_receipt_files')::int, 0, 'clean start: no receipt files missing');
-- Give a receipt a file record that points at nothing in storage.
insert into public.receipt_files (receipt_id, page_no, storage_path, mime, bytes, sha256, original_sha256)
select id, 1, 'nowhere/' || id || '.jpg', 'image/jpeg', 10, repeat('a', 64), repeat('b', 64) from public.receipts limit 1;
select is((ops.daily_checks() ->> 'missing_receipt_files')::int, 1, 'a file record without its stored file is an integrity problem');
select is((select severity from ops.alerts where key = 'integrity-files' and resolved_at is null), 'critical', 'raised as critical');
select ops.daily_checks();
select is((select occurrences from ops.alerts where key = 'integrity-files' and resolved_at is null), 2, 'repeats bump one alert');
select is((select count(*)::int from public.notifications where kind = 'system'), 2, 'each parent gets one phone alert, not one per run');
update public.family_settings set ops_alert_member = '00000000-0000-0000-0000-00000000000b';
select ops.raise_alert('test-only', 'warning', 'Test', null);
select is((select count(*)::int from public.notifications where kind = 'system' and dedupe_key like 'alert-%'), 3,
          'with an alert contact set, only that parent gets new alerts');
insert into ops.heartbeats (source, last_seen) values ('gmail_intake', now() - interval '3 hours');
select ops.daily_checks();
select ok(exists (select 1 from ops.alerts where key = 'stale-gmail-intake' and resolved_at is null), 'stale Gmail job raises an alert');
update ops.heartbeats set last_seen = now() where source = 'gmail_intake';
select ops.daily_checks();
select ok(not exists (select 1 from ops.alerts where key = 'stale-gmail-intake' and resolved_at is null), 'and it clears when the job runs again');
insert into ops.job_runs (job, finished_at, ok) values ('backup_weekly', now() - interval '9 days', true);
select ops.daily_checks();
select ok(exists (select 1 from ops.alerts where key = 'stale-backup' and resolved_at is null), 'overdue weekly backup raises an alert');
select is((ops.daily_checks() ->> 'unbalanced_expenses')::int, 0, 'all expenses add up');

select pg_temp.login('jeff');
select ok(jsonb_array_length(public.system_status() -> 'alerts') >= 3, 'parents see open alerts in the app');
select pg_temp.login('levi');
select is(public.system_status() -> 'alerts', '[]'::jsonb, 'Levi sees system status without the alert details');
select pg_temp.login('stranger');
select throws_ok($$select public.system_status()$$, '42501', null, 'outsiders see nothing');

-- Job failures: transient ones are retried; three in a row alert; verification failures alert at once.
select pg_temp.admin();
select public.ops_record_job('gmail_intake', false, '{}', 'timeout');
select public.ops_record_job('gmail_intake', false, '{}', 'timeout');
select ok(not exists (select 1 from ops.alerts where key = 'job-gmail_intake' and resolved_at is null), 'two failures: no alert yet');
select public.ops_record_job('gmail_intake', false, '{}', 'timeout');
select ok(exists (select 1 from ops.alerts where key = 'job-gmail_intake' and resolved_at is null), 'three in a row: alert');
select public.ops_record_job('gmail_intake', true, '{}', null);
select ok(not exists (select 1 from ops.alerts where key = 'job-gmail_intake' and resolved_at is null), 'a success clears it');
select public.ops_record_job('backup_verify', false, '{}', 'mismatch');
select is((select severity from ops.alerts where key = 'job-backup_verify' and resolved_at is null), 'critical', 'a failed backup check is urgent at once');
select is((select count(*)::int from public.ops_alerts_to_email()), (select count(*)::int from ops.alerts where resolved_at is null), 'all open alerts go to the watchdog email');
select public.ops_alerts_emailed(array(select id from ops.alerts));
select is((select count(*)::int from public.ops_alerts_to_email()), 0, 'then not again for a day');

-- ===================================================================== push bookkeeping
select pg_temp.login('levi');
select public.save_push_subscription('{"endpoint":"https://push.example/a","p256dh":"BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","auth":"AAAAAAAAAAAAAAAAAAAAAA"}');
select public.save_push_subscription('{"endpoint":"https://push.example/b","p256dh":"BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","auth":"AAAAAAAAAAAAAAAAAAAAAA"}');
select throws_ok($$select public.save_push_subscription('{"endpoint":"http://push.example/c","p256dh":"x","auth":"y"}')$$, 'P0001', null, 'only https push addresses');
select pg_temp.admin();
create temp table n as select id from public.notifications where user_id = '00000000-0000-0000-0000-00000000000a' order by id limit 3;
select public.ops_push_result(jsonb_build_object('notification_id', (select min(id) from n), 'results',
  jsonb_build_array(jsonb_build_object('sub_id', (select id from public.push_subscriptions where endpoint like '%/a'), 'status', 201),
                    jsonb_build_object('sub_id', (select id from public.push_subscriptions where endpoint like '%/b'), 'status', 410))));
select is((select push_status from public.notifications where id = (select min(id) from n)), 'sent', 'delivered to one device = sent');
select ok((select disabled_at is not null from public.push_subscriptions where endpoint like '%/b'), 'a device the push service says is gone is switched off');
select public.ops_push_result(jsonb_build_object('notification_id', (select max(id) from n), 'results',
  jsonb_build_array(jsonb_build_object('sub_id', (select id from public.push_subscriptions where endpoint like '%/a'), 'status', 503))));
select ok((select push_status = 'pending' and push_next_at > now() + interval '10 minutes' from public.notifications where id = (select max(id) from n)),
          'a temporary failure waits and retries');
select public.ops_push_result(jsonb_build_object('notification_id', (select max(id) from n), 'results',
  jsonb_build_array(jsonb_build_object('sub_id', (select id from public.push_subscriptions where endpoint like '%/a'), 'status', 0))))
  from generate_series(1, 3);
select is((select push_status from public.notifications where id = (select max(id) from n)), 'failed', 'gives up after 4 tries (still shown in the app)');
update public.push_subscriptions set disabled_at = now();
select public.ops_push_batch(10);
select is((select count(*)::int from public.notifications where push_status = 'pending'), 0, 'no devices left: nothing waits for a push');
select pg_temp.login('levi');
select public.mark_notifications_read();
select is((select count(*)::int from public.notifications where read_at is null), 0, 'Levi marks his notifications read');
select pg_temp.login('jeff');
select ok((select count(*) from public.notifications where read_at is null) > 0, 'that does not touch the parents'' notifications');

-- ===================================================================== keys, email intake and Drive copies
select pg_temp.login('levi');
select throws_ok($$select public.create_apps_script_key()$$, '42501', null, 'Levi cannot create the connection key');
select pg_temp.login('jeff');
select ok(public.create_apps_script_key() ~ '^[0-9a-f]{64}$', 'a parent creates the connection key');
select pg_temp.admin();
select ok(exists (select 1 from public.audit_log where table_name = 'service_tokens' and actor = '00000000-0000-0000-0000-00000000000b'), 'creating a key is audited');
select is(public.ops_sender_member(' LEVI@test.local '), '00000000-0000-0000-0000-00000000000a'::uuid, 'sender matching ignores case and spaces');
select is(public.ops_sender_member('levisledger@gmail.com'), null, 'the intake mailbox itself is not a family member');
select throws_ok($$select public.ops_register_email_receipt('{"source_ref":"gmail:x#att-1","idempotency_key":"00000000-0000-0000-0000-0000000000f1"}')$$,
                 'P0001', 'sender is not a family member', 'emails from outside the family never become receipts');
insert into storage.objects (bucket_id, name, metadata) values
  ('receipts', 'email/00000000-0000-0000-0000-0000000000f1/1.pdf', '{"size": 1234, "mimetype": "application/pdf"}'),
  ('receipts', 'elsewhere/00000000-0000-0000-0000-0000000000f2/1.pdf', '{"size": 1234, "mimetype": "application/pdf"}');
select throws_ok($$select public.ops_register_email_receipt(jsonb_build_object('source_ref', 'gmail:y#att-1', 'member_id', '00000000-0000-0000-0000-00000000000a',
                   'idempotency_key', '00000000-0000-0000-0000-0000000000f2', 'path', 'elsewhere/00000000-0000-0000-0000-0000000000f2/1.pdf',
                   'sha256', repeat('c', 64)))$$, 'P0001', 'file path does not match this email', 'email files must sit in the email folder');
select ok(public.ops_register_email_receipt(jsonb_build_object('source_ref', 'gmail:z#att-1', 'member_id', '00000000-0000-0000-0000-00000000000a',
            'idempotency_key', '00000000-0000-0000-0000-0000000000f1', 'path', 'email/00000000-0000-0000-0000-0000000000f1/1.pdf',
            'sha256', repeat('d', 64), 'subject', 'Fwd: receipt')) ? 'receipt_id', 'a family member''s emailed file becomes a receipt');
select is((select created_by from public.receipts where source_ref = 'gmail:z#att-1'), '00000000-0000-0000-0000-00000000000a'::uuid, 'owned by the sender');
select is((select actor from public.audit_log where table_name = 'receipts' and new_values ->> 'source_ref' = 'gmail:z#att-1'),
          '00000000-0000-0000-0000-00000000000a'::uuid, 'and audited as the sender');
select ok(public.ops_register_email_receipt('{"source_ref":"gmail:z#att-1","member_id":"00000000-0000-0000-0000-00000000000a"}') ? 'repeat',
          'the same email part again is recognised, not added twice');
select ok(public.ops_register_email_receipt(jsonb_build_object('source_ref', 'gmail:w#att-1', 'member_id', '00000000-0000-0000-0000-00000000000b',
            'sha256', repeat('d', 64))) ? 'duplicate_of', 'the same file from another email is a duplicate');
update public.family_settings set email_intake_daily_limit = 1;
select throws_ok($$select public.ops_register_email_receipt(jsonb_build_object('source_ref', 'gmail:v#att-1', 'member_id', '00000000-0000-0000-0000-00000000000a',
                   'sha256', repeat('e', 64), 'check_only', true))$$, 'P0001', 'daily email receipt limit reached; will retry later', 'daily limit protects storage');

select is(public.ops_file_copied((select id from public.receipt_files where storage_path like 'email/%'), 'drive1', repeat('d', 64), 1234), true,
          'a verified Drive copy is recorded');
select is(public.ops_file_copied((select id from public.receipt_files where storage_path like 'nowhere/%'), 'drive2', repeat('0', 64), 10), false,
          'a Drive copy with the wrong fingerprint is refused');
select is((select severity from ops.alerts where key like 'copy-mismatch-%'), 'critical', 'and raises an urgent alert');
select is((select count(*)::int from public.ops_files_to_copy(100)), (select count(*)::int from public.receipt_files) - 1, 'everything else still waits for a copy');

-- Backups: everything needed, nothing secret.
select ok(public.ops_backup_snapshot() -> 'tables' ? 'transactions' and public.ops_backup_snapshot() -> 'tables' ? 'ops.file_copies',
          'the backup holds the ledger and the Drive copy list');
select ok(not (public.ops_backup_snapshot()::text ~ '(token_sha256|private_jwk|ledger_cron_token)'), 'and no keys or secrets');
select is(public.ops_backup_snapshot() -> 'balances', ops.balance_fingerprint(ops.levi_id()), 'with balances to prove a restore');

select * from finish();
rollback;

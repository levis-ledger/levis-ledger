-- Levi's Ledger, Phase 6: email intake, notifications and reminders, monitoring, alerts, backups.
-- Spec: docs/PRODUCT_REQUIREMENTS.md §14, §22, §23, §24. Design: docs/OPERATIONS.md, docs/BACKUP_AND_RECOVERY.md.
-- Additive only: new schema `ops`, new tables and functions, three new settings columns. No money rule changes.
--
-- Who calls what:
--   * The app (signed-in family members): push subscriptions, notification list, system status, connection key.
--   * Edge Functions `ops` and `push` (server side, service role): every ops_* function below. Never anon/authenticated.
--   * pg_cron (inside Postgres): hourly reminders, daily health checks, 15-minute push dispatch.
-- Google Apps Script (levisledger@gmail.com) never talks to Postgres directly; it calls the `ops` Edge Function with a
-- connection key whose SHA-256 is stored here (the key itself is never stored).

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

create schema if not exists ops;
revoke all on schema ops from public, anon, authenticated;

-- ===================================================================== settings
alter table public.family_settings
  add column levi_reminder_dow     int not null default 0 check (levi_reminder_dow between 0 and 6),   -- 0 = Sunday
  add column month_end_reminder_days int not null default 3 check (month_end_reminder_days between 0 and 10),
  add column ops_alert_member      uuid references public.members (user_id) on delete set null,  -- who gets operational alerts in the app (null = all parents)
  add column email_intake_daily_limit int not null default 60 check (email_intake_daily_limit between 1 and 500);

-- Key/value settings that are not family choices (e.g. the Edge Functions address used by pg_cron).
create table ops.config (
  key   text primary key,
  value text not null
);

-- Connection keys. Only the SHA-256 is stored. 'apps_script' is created by a parent in the app; 'cron' is created
-- below and its plain value lives only in Supabase Vault (read by pg_cron, never shown to anyone).
create table ops.service_tokens (
  name         text primary key check (name in ('apps_script', 'cron')),
  token_sha256 text not null check (token_sha256 ~ '^[0-9a-f]{64}$'),
  created_at   timestamptz not null default now(),
  created_by   uuid
);

-- ===================================================================== job history, heartbeats, alerts (spec §23)
create table ops.job_runs (
  id          bigint generated always as identity primary key,
  job         text not null check (length(job) between 1 and 60),
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  ok          boolean,
  detail      jsonb not null default '{}'::jsonb,
  error       text check (length(error) <= 2000)
);
create index job_runs_job on ops.job_runs (job, started_at desc);

create table ops.heartbeats (
  source    text primary key check (length(source) between 1 and 60),
  last_seen timestamptz not null default now(),
  detail    jsonb not null default '{}'::jsonb
);

-- One open alert per key; repeats bump the counter instead of creating noise (avoid alert fatigue).
create table ops.alerts (
  id          bigint generated always as identity primary key,
  key         text not null check (length(key) between 1 and 120),
  severity    text not null check (severity in ('warning', 'critical')),
  title       text not null check (length(title) between 1 and 200),
  detail      text check (length(detail) <= 2000),
  first_seen  timestamptz not null default now(),
  last_seen   timestamptz not null default now(),
  occurrences int not null default 1,
  emailed_at  timestamptz,
  resolved_at timestamptz
);
create unique index alerts_one_open on ops.alerts (key) where resolved_at is null;

-- VAPID key pair for Web Push. Created by the `push` Edge Function on first use; the private key never leaves the server.
create table ops.vapid (
  id          boolean primary key default true check (id),
  public_key  text not null,          -- base64url, uncompressed P-256 point (what browsers need)
  private_jwk jsonb not null,
  created_at  timestamptz not null default now()
);

-- Copies of receipt files in Google Drive (weekly backup / archive, D-006). Removal from Supabase is NOT built:
-- it stays off until Jeff approves it and a second offline copy exists (BACKUP_AND_RECOVERY §3).
create table ops.file_copies (
  file_id       uuid primary key references public.receipt_files,
  drive_file_id text not null check (length(drive_file_id) between 1 and 200),
  sha256        text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  bytes         bigint not null,
  copied_at     timestamptz not null default now()
);

-- Email intake log: every message part the Apps Script sent, with what happened (duplicates, refusals, receipts).
create table ops.email_intake (
  id          bigint generated always as identity primary key,
  source_ref  text not null unique check (length(source_ref) <= 300),
  sender      text not null,
  subject     text,
  outcome     text not null check (outcome in ('receipt', 'duplicate', 'sender_not_allowed', 'rejected')),
  receipt_id  uuid references public.receipts,
  detail      text,
  at          timestamptz not null default now()
);

-- ===================================================================== push subscriptions and notifications (spec §22)
create table public.push_subscriptions (
  id              bigint generated always as identity primary key,
  user_id         uuid not null references public.members (user_id) on delete cascade,
  endpoint        text not null unique check (endpoint ~ '^https://' and length(endpoint) <= 1000),
  p256dh          text not null check (length(p256dh) between 40 and 200),
  auth            text not null check (length(auth) between 10 and 100),
  device_label    text check (length(device_label) <= 120),
  created_at      timestamptz not null default now(),
  last_success_at timestamptz,
  failures        int not null default 0,
  disabled_at     timestamptz
);
create index push_subscriptions_user on public.push_subscriptions (user_id) where disabled_at is null;

create table public.notifications (
  id            bigint generated always as identity primary key,
  user_id       uuid not null references public.members (user_id) on delete cascade,
  kind          text not null check (kind in ('receipts_weekly', 'month_end', 'correction', 'rejected', 'approved',
                                               'settlement', 'budget', 'approvals_monthly', 'system')),
  title         text not null check (length(title) between 1 and 120),
  body          text not null check (length(body) between 1 and 400),
  url           text not null default '/' check (url ~ '^/'),
  dedupe_key    text not null check (length(dedupe_key) between 1 and 120),
  created_at    timestamptz not null default now(),
  read_at       timestamptz,
  push_status   text not null default 'pending' check (push_status in ('pending', 'sent', 'no_device', 'failed', 'skipped')),
  push_attempts int not null default 0,
  push_next_at  timestamptz not null default now(),
  unique (user_id, dedupe_key)
);
create index notifications_user on public.notifications (user_id, created_at desc);
create index notifications_push on public.notifications (push_next_at) where push_status = 'pending';

alter table public.push_subscriptions enable row level security;
alter table public.notifications      enable row level security;
revoke all on public.push_subscriptions, public.notifications from anon, authenticated;
grant select on public.push_subscriptions, public.notifications to authenticated;
create policy push_subscriptions_own on public.push_subscriptions
  for select to authenticated using (user_id = auth.uid() and app.is_member());
create policy notifications_own on public.notifications
  for select to authenticated using (user_id = auth.uid() and app.is_member());

-- ===================================================================== helpers
create or replace function ops.levi_id() returns uuid
  language sql stable security definer set search_path = '' as
$$ select user_id from public.members where role = 'levi' and active $$;

create or replace function ops.parent_ids() returns setof uuid
  language sql stable security definer set search_path = '' as
$$ select user_id from public.members where role = 'parent' and active and app.parental_access_active() $$;

create or replace function ops.now_et() returns timestamp
  language sql stable set search_path = '' as $$ select now() at time zone 'America/New_York' $$;

-- Create a notification once per (person, dedupe key). Returns true when it was new.
create or replace function ops.notify(p_user uuid, p_kind text, p_title text, p_body text, p_url text, p_key text)
  returns boolean
  language plpgsql security definer set search_path = '' as
$$
begin
  if p_user is null then return false; end if;
  insert into public.notifications (user_id, kind, title, body, url, dedupe_key)
  values (p_user, p_kind, left(p_title, 120), left(p_body, 400), coalesce(p_url, '/'), p_key)
  on conflict (user_id, dedupe_key) do nothing;
  return found;
end
$$;

-- Raise (or repeat) an alert. Critical alerts also reach the ops member's phone right away.
create or replace function ops.raise_alert(p_key text, p_severity text, p_title text, p_detail text) returns void
  language plpgsql security definer set search_path = '' as
$$
declare v_id bigint; v_new boolean := false; u uuid;
begin
  update ops.alerts set last_seen = now(), occurrences = occurrences + 1,
                        detail = coalesce(left(p_detail, 2000), detail),
                        severity = case when p_severity = 'critical' then 'critical' else severity end
   where key = p_key and resolved_at is null
  returning id into v_id;
  if v_id is null then
    insert into ops.alerts (key, severity, title, detail) values (p_key, p_severity, left(p_title, 200), left(p_detail, 2000))
    returning id into v_id;
    v_new := true;
  end if;
  if v_new then
    for u in select coalesce((select ops_alert_member from public.family_settings), p) from ops.parent_ids() p
              group by 1 loop
      perform ops.notify(u, 'system', 'Levi''s Ledger needs attention', p_title, '/?tab=setup', 'alert-' || v_id);
    end loop;
  end if;
end
$$;

create or replace function ops.resolve_alert(p_key text) returns void
  language sql security definer set search_path = '' as
$$ update ops.alerts set resolved_at = now() where key = p_key and resolved_at is null $$;

-- Run a function body as a family member (only from server-side jobs), so read-only report functions that
-- check membership can be reused by health checks. The setting is local to the current transaction.
create or replace function ops.act_as(p_user uuid) returns void
  language sql set search_path = '' as
$$ select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true) $$;

create or replace function ops.job_start(p_job text) returns bigint
  language sql security definer set search_path = '' as
$$ insert into ops.job_runs (job) values (p_job) returning id $$;

create or replace function ops.job_finish(p_id bigint, p_ok boolean, p_detail jsonb, p_error text) returns void
  language sql security definer set search_path = '' as
$$ update ops.job_runs set finished_at = now(), ok = p_ok, detail = coalesce(p_detail, '{}'::jsonb), error = left(p_error, 2000)
    where id = p_id $$;

-- ===================================================================== event notifications (triggers)
-- Levi hears about parent corrections, rejections and approvals; everyone hears about settlement steps.
-- Parents are NOT told about each expense (spec §22): they get a monthly reminder instead.
create or replace function ops.on_transaction() returns trigger
  language plpgsql security definer set search_path = '' as
$$
declare v_levi uuid := ops.levi_id(); v_orig_by uuid;
begin
  if v_levi is null then return new; end if;
  if tg_op = 'INSERT' then
    if new.replaces_id is not null and new.created_by is distinct from v_levi then
      select created_by into v_orig_by from public.transactions where id = new.replaces_id;
      perform ops.notify(v_levi, 'correction', 'A parent corrected an expense',
                         format('%s on %s was corrected. Open Activity to see the change.', new.merchant, to_char(new.txn_date, 'Mon FMDD')),
                         '/?tab=activity', 'correction-' || new.id);
    end if;
  elsif new.approval is distinct from old.approval and new.created_by is not distinct from v_levi then
    if new.approval = 'rejected' then
      perform ops.notify(v_levi, 'rejected', 'A parent sent an expense back',
                         format('%s on %s: %s', new.merchant, to_char(new.txn_date, 'Mon FMDD'), coalesce(new.rejection_reason, 'see Activity')),
                         '/?tab=activity', 'rejected-' || new.id || '-' || extract(epoch from now())::bigint);
    elsif new.approval = 'approved' then
      perform ops.notify(v_levi, 'approved', 'Parents approved your expenses',
                         'One or more of your expenses were approved today.', '/?tab=activity',
                         'approved-' || (ops.now_et())::date);
    end if;
  end if;
  return new;
end
$$;
create trigger transactions_notify after insert or update on public.transactions
  for each row execute function ops.on_transaction();

create or replace function ops.on_settlement_period() returns trigger
  language plpgsql security definer set search_path = '' as
$$
declare u uuid;
begin
  if tg_op = 'INSERT' then
    for u in select user_id from public.members where active and user_id is distinct from new.opened_by loop
      perform ops.notify(u, 'settlement', 'A settlement was started',
                         format('"%s" is ready to review and confirm.', new.label), '/?tab=reconcile', 'settlement-open-' || new.id);
    end loop;
  elsif new.status = 'completed' and old.status <> 'completed' then
    for u in select user_id from public.members where active loop
      perform ops.notify(u, 'settlement', 'Settlement completed', format('"%s" is complete.', new.label),
                         '/?tab=reconcile', 'settlement-done-' || new.id);
    end loop;
  end if;
  return new;
end
$$;
create trigger settlement_periods_notify after insert or update on public.settlement_periods
  for each row execute function ops.on_settlement_period();

create or replace function ops.on_settlement_confirmation() returns trigger
  language plpgsql security definer set search_path = '' as
$$
declare u uuid; v_label text; v_who text;
begin
  select label into v_label from public.settlement_periods where id = new.period_id;
  select display_name into v_who from public.members where user_id = new.member_id;
  for u in select user_id from public.members where active and user_id <> new.member_id
                                                  and (new.role = 'parent') <> (role = 'parent') loop
    perform ops.notify(u, 'settlement', 'Your turn to confirm', format('%s confirmed "%s".', coalesce(v_who, 'Someone'), v_label),
                       '/?tab=reconcile', 'settlement-confirm-' || new.id);
  end loop;
  return new;
end
$$;
create trigger settlement_confirmations_notify after insert on public.settlement_confirmations
  for each row execute function ops.on_settlement_confirmation();

-- ===================================================================== scheduled reminders (hourly, idempotent)
-- Weekly receipts (Levi's chosen day), before month end, overspending, and the parents' monthly approval reminder.
-- Only sends between 9 AM and 8 PM Eastern; dedupe keys make repeated runs harmless.
create or replace function ops.generate_reminders(p_now timestamptz default now()) returns int
  language plpgsql security definer set search_path = '' as
$$
declare
  t timestamp := p_now at time zone 'America/New_York';
  d date := t::date;
  s record; v_levi uuid := ops.levi_id(); n int := 0; c int; b record; u uuid; v_days_left int;
begin
  if extract(hour from t) not between 9 and 19 then return 0; end if;
  select * into s from public.family_settings;

  if v_levi is not null then
    -- Weekly: unfinished receipts.
    if extract(dow from d) = s.levi_reminder_dow then
      select count(*) into c from public.receipts
       where status in ('received', 'queued', 'processing', 'extracted', 'needs_review', 'possible_duplicate', 'failed');
      if c > 0 and ops.notify(v_levi, 'receipts_weekly', 'Receipts to finish',
                              format('You have %s receipt%s waiting. A few minutes now keeps month end easy.', c, case when c = 1 then '' else 's' end),
                              '/', 'receipts-week-' || to_char(d, 'IYYY-IW')) then n := n + 1; end if;
    end if;

    -- Before month end.
    v_days_left := (date_trunc('month', d) + interval '1 month - 1 day')::date - d;
    if v_days_left = s.month_end_reminder_days then
      if ops.notify(v_levi, 'month_end', 'Month end is coming',
                    format('%s day%s left in %s. Finish receipts and choose what to do with what''s left.',
                           v_days_left, case when v_days_left = 1 then '' else 's' end, to_char(d, 'FMMonth')),
                    '/?tab=savings', 'month-end-' || to_char(d, 'YYYY-MM')) then n := n + 1; end if;
    end if;

    -- Overspending thresholds (75 / 90 / 100 %), once per level per month.
    perform ops.act_as(v_levi);
    select * into b from public.budget_status(d) limit 1;
    if b.budget_set and coalesce(b.warning_level, 0) >= 75 then
      if ops.notify(v_levi, 'budget',
                    case when b.warning_level >= 100 then 'Over budget this month' else format('%s%% of this month''s budget used', b.used_percent) end,
                    format('$%s left to spend in %s.', to_char(greatest(b.available, 0) / 100.0, 'FM999990.00'), to_char(d, 'FMMonth')),
                    '/?tab=savings', format('budget-%s-%s', b.warning_level, to_char(d, 'YYYY-MM'))) then n := n + 1; end if;
    end if;
    perform set_config('request.jwt.claims', '', true);
  end if;

  -- Parents: one monthly reminder (on the 1st) if anything waits for approval.
  if extract(day from d) = 1 then
    select (select count(*) from public.transactions where status = 'active' and approval = 'pending')
         + (select count(*) from public.family_entries where status = 'active' and approval = 'pending') into c;
    if c > 0 then
      for u in select ops.parent_ids() loop
        if ops.notify(u, 'approvals_monthly', 'Items waiting for your approval',
                      format('%s item%s from Levi need%s a look.', c, case when c = 1 then '' else 's' end, case when c = 1 then 's' else '' end),
                      '/?tab=activity', 'approvals-' || to_char(d, 'YYYY-MM')) then n := n + 1; end if;
      end loop;
    end if;
  end if;
  return n;
end
$$;

-- ===================================================================== daily health checks (spec §23)
-- Storage thresholds, financial integrity, stale Google jobs, backup age, repeated failures. Silent when all is well.
create or replace function ops.daily_checks(p_now timestamptz default now()) returns jsonb
  language plpgsql security definer set search_path = '' as
$$
declare
  v_job bigint := ops.job_start('daily_checks');
  r jsonb := '{}'::jsonb; c int; v_used bigint; v_pct int; v_hb timestamptz; v_last timestamptz;
begin
  -- 1. Receipt storage (1 GB free plan): warn at 70 / 85 / 95 %.
  select coalesce(sum((o.metadata ->> 'size')::bigint), 0) into v_used from storage.objects o where o.bucket_id = 'receipts';
  v_pct := (v_used * 100 / 1073741824)::int;
  r := r || jsonb_build_object('storage_percent', v_pct);
  if v_pct >= 70 then
    perform ops.raise_alert('storage-' || case when v_pct >= 95 then 95 when v_pct >= 85 then 85 else 70 end,
                            case when v_pct >= 95 then 'critical' else 'warning' end,
                            format('Receipt storage is %s%% full', v_pct),
                            'Older receipts can move to the Google Drive archive (needs Jeff''s approval). Nothing has been deleted.');
  else
    perform ops.resolve_alert(k) from unnest(array['storage-70', 'storage-85', 'storage-95']) k;
  end if;

  -- 2. Financial integrity: every active expense's lines add up to its total.
  select count(*) into c from public.transactions t
   where t.status = 'active'
     and t.total_cents <> coalesce((select sum(l.amount_cents) from public.allocation_lines l where l.transaction_id = t.id), 0);
  r := r || jsonb_build_object('unbalanced_expenses', c);
  if c > 0 then
    perform ops.raise_alert('integrity-lines', 'critical', format('%s expense(s) do not add up', c),
                            'An expense''s split lines no longer equal its total. Do not settle until this is checked.');
  else perform ops.resolve_alert('integrity-lines'); end if;

  -- 3. Every stored receipt file still exists in storage with the recorded size.
  select count(*) into c from public.receipt_files f
   where not exists (select 1 from storage.objects o where o.bucket_id = 'receipts' and o.name = f.storage_path
                                                     and (o.metadata ->> 'size')::bigint = f.bytes);
  r := r || jsonb_build_object('missing_receipt_files', c);
  if c > 0 then
    perform ops.raise_alert('integrity-files', 'critical', format('%s receipt file(s) missing or changed', c),
                            'Receipt evidence in storage does not match the records. Restore from the Google Drive copy.');
  else perform ops.resolve_alert('integrity-files'); end if;

  -- 4. Completed settlements still add up (net = difference of the two sides).
  select count(*) into c from public.settlement_periods
   where status = 'completed' and net_cents is distinct from abs(levi_owes_cents - parents_owe_cents);
  r := r || jsonb_build_object('bad_settlements', c);
  if c > 0 then
    perform ops.raise_alert('integrity-settlements', 'critical', format('%s completed settlement(s) do not add up', c), null);
  else perform ops.resolve_alert('integrity-settlements'); end if;

  -- 5. Google Apps Script jobs (only once they have run at least once, so setup isn't nagged).
  select last_seen into v_hb from ops.heartbeats where source = 'gmail_intake';
  if v_hb is not null and v_hb < p_now - interval '2 hours' then
    perform ops.raise_alert('stale-gmail-intake', 'warning', 'Email receipts are not being picked up',
                            format('The Gmail job last ran %s. Check the Apps Script in levisledger@gmail.com.', to_char(v_hb at time zone 'America/New_York', 'Mon DD HH12:MI AM')));
  elsif v_hb is not null then perform ops.resolve_alert('stale-gmail-intake'); end if;

  select max(finished_at) into v_last from ops.job_runs where job = 'backup_weekly' and ok;
  if v_last is not null and v_last < p_now - interval '8 days' then
    perform ops.raise_alert('stale-backup', 'warning', 'The weekly backup is overdue',
                            format('Last good backup: %s.', to_char(v_last at time zone 'America/New_York', 'Mon DD')));
  elsif v_last is not null then perform ops.resolve_alert('stale-backup'); end if;

  -- 6. Push delivery failing for every device of someone.
  select count(*) into c from public.notifications where push_status = 'failed' and created_at > p_now - interval '1 day';
  if c >= 5 then
    perform ops.raise_alert('push-failing', 'warning', 'Phone notifications are failing',
                            format('%s notifications could not be delivered in the last day. They still show in the app.', c));
  end if;

  perform ops.job_finish(v_job, true, r, null);
  insert into ops.heartbeats (source, last_seen, detail) values ('daily_checks', now(), r)
  on conflict (source) do update set last_seen = excluded.last_seen, detail = excluded.detail;
  return r;
exception when others then
  perform ops.job_finish(v_job, false, r, sqlerrm);
  perform ops.raise_alert('daily-checks-error', 'warning', 'The daily health check failed', sqlerrm);
  return r || jsonb_build_object('error', sqlerrm);
end
$$;

-- ===================================================================== app-facing functions
create or replace function public.save_push_subscription(p jsonb) returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  perform app.require_member();
  if coalesce(p ->> 'endpoint', '') !~ '^https://' then perform app.fail('invalid push endpoint'); end if;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, device_label)
  values (auth.uid(), p ->> 'endpoint', p ->> 'p256dh', p ->> 'auth', left(p ->> 'device_label', 120))
  on conflict (endpoint) do update
     set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
         device_label = excluded.device_label, failures = 0, disabled_at = null;
end
$$;

create or replace function public.remove_push_subscription(p_endpoint text) returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  perform app.require_member();
  update public.push_subscriptions set disabled_at = now() where endpoint = p_endpoint and user_id = auth.uid();
end
$$;

create or replace function public.mark_notifications_read(p_ids bigint[] default null) returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  perform app.require_member();
  update public.notifications set read_at = now()
   where user_id = auth.uid() and read_at is null and (p_ids is null or id = any (p_ids));
end
$$;

create or replace function public.set_reminder_options(p_dow int, p_month_end_days int) returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  perform app.require_levi();
  perform app.set_reason('reminder options');
  update public.family_settings set levi_reminder_dow = p_dow, month_end_reminder_days = p_month_end_days;
end
$$;

-- A parent creates the connection key for the Google Apps Script. Shown once; only its fingerprint is kept.
create or replace function public.create_apps_script_key() returns text
  language plpgsql volatile security definer set search_path = '' as
$$
declare k text := encode(extensions.gen_random_bytes(32), 'hex');
begin
  perform app.require_parent();
  insert into ops.service_tokens (name, token_sha256, created_by)
  values ('apps_script', encode(extensions.digest(k, 'sha256'), 'hex'), auth.uid())
  on conflict (name) do update set token_sha256 = excluded.token_sha256, created_at = now(), created_by = excluded.created_by;
  insert into public.audit_log (actor, table_name, row_key, action, reason)
  values (auth.uid(), 'service_tokens', 'apps_script', 'UPDATE', 'Apps Script connection key created (old key stops working)');
  return k;
end
$$;

-- What the family sees under Setup > System health. Parents see alerts; Levi sees the plain status.
create or replace function public.system_status() returns jsonb
  language plpgsql stable security definer set search_path = '' as
$$
begin
  perform app.require_member();
  return jsonb_build_object(
    'apps_script_key_set', exists (select 1 from ops.service_tokens where name = 'apps_script'),
    'gmail_intake_last', (select last_seen from ops.heartbeats where source = 'gmail_intake'),
    'watchdog_last', (select last_seen from ops.heartbeats where source = 'watchdog'),
    'daily_checks_last', (select last_seen from ops.heartbeats where source = 'daily_checks'),
    'backup_last', (select max(finished_at) from ops.job_runs where job = 'backup_weekly' and ok),
    'export_last', (select max(finished_at) from ops.job_runs where job = 'export_monthly' and ok),
    'files_copied', (select count(*) from ops.file_copies),
    'files_total', (select count(*) from public.receipt_files),
    'emails_last_week', (select count(*) from ops.email_intake where outcome = 'receipt' and at > now() - interval '7 days'),
    'alerts', case when app.is_parent() then
      coalesce((select jsonb_agg(jsonb_build_object('severity', severity, 'title', title, 'detail', detail,
                                                    'since', first_seen, 'times', occurrences) order by first_seen desc)
                  from ops.alerts where resolved_at is null), '[]'::jsonb) else '[]'::jsonb end);
end
$$;

-- ===================================================================== server-only functions (Edge Functions)
create or replace function public.ops_check_token(p_name text, p_token text) returns boolean
  language sql stable security definer set search_path = '' as
$$ select exists (select 1 from ops.service_tokens
                   where name = p_name and token_sha256 = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex')) $$;

create or replace function public.ops_heartbeat(p_source text, p_detail jsonb default '{}'::jsonb) returns void
  language sql security definer set search_path = '' as
$$ insert into ops.heartbeats (source, last_seen, detail) values (p_source, now(), coalesce(p_detail, '{}'::jsonb))
   on conflict (source) do update set last_seen = excluded.last_seen, detail = excluded.detail $$;

create or replace function public.ops_record_job(p_job text, p_ok boolean, p_detail jsonb, p_error text) returns void
  language plpgsql security definer set search_path = '' as
$$
declare v bigint := ops.job_start(p_job); v_fail int;
begin
  perform ops.job_finish(v, p_ok, p_detail, p_error);
  if p_ok then
    perform ops.resolve_alert('job-' || p_job);
    return;
  end if;
  -- Transient failures are retried by the caller. Alert after 3 failures in a row (persistent).
  select count(*) into v_fail from (select ok from ops.job_runs where job = p_job order by id desc limit 3) x where not ok;
  if v_fail >= 3 or p_job in ('backup_verify', 'restore_test') then
    perform ops.raise_alert('job-' || p_job, case when p_job in ('backup_verify', 'restore_test') then 'critical' else 'warning' end,
                            format('"%s" keeps failing', replace(p_job, '_', ' ')), p_error);
  end if;
end
$$;

-- Is this email address a family member? Returns the member's id (forwarded receipts belong to the forwarder).
create or replace function public.ops_sender_member(p_email text) returns uuid
  language sql stable security definer set search_path = '' as
$$ select m.user_id from public.members m join auth.users u on u.id = m.user_id
    where m.active and lower(u.email) = lower(trim(p_email)) $$;

-- Register one emailed file (already uploaded by the Edge Function to receipts/email/<key>/...) as an inbox receipt.
-- p: {source_ref, sender, subject, member_id, idempotency_key, path, sha256, bytes, name}
-- Idempotent on source_ref; an identical file already stored is reported as a duplicate, not stored twice.
create or replace function public.ops_register_email_receipt(p jsonb) returns jsonb
  language plpgsql security definer set search_path = '' as
$$
declare
  v_ref text := p ->> 'source_ref'; v_id uuid; v_dup uuid; v_obj record; v_today int; v_limit int;
  v_key uuid := (p ->> 'idempotency_key')::uuid;
begin
  if v_ref is null or length(v_ref) > 300 then perform app.fail('source_ref is required'); end if;
  select receipt_id into v_id from ops.email_intake where source_ref = v_ref;
  if found then return jsonb_build_object('receipt_id', v_id, 'repeat', true); end if;
  if p ->> 'member_id' is null then perform app.fail('sender is not a family member'); end if;

  select f.receipt_id into v_dup from public.receipt_files f where f.original_sha256 = p ->> 'sha256';
  if v_dup is not null then
    insert into ops.email_intake (source_ref, sender, subject, outcome, receipt_id, detail)
    values (v_ref, coalesce(p ->> 'sender', '(unknown)'), left(p ->> 'subject', 300), 'duplicate', v_dup, 'same file already stored');
    return jsonb_build_object('duplicate_of', v_dup);
  end if;

  select count(*) into v_today from ops.email_intake e where e.outcome = 'receipt' and e.at > now() - interval '1 day';
  v_limit := (select email_intake_daily_limit from public.family_settings);
  if v_today >= v_limit then perform app.fail('daily email receipt limit reached; will retry later'); end if;
  if coalesce((p ->> 'check_only')::boolean, false) then return jsonb_build_object('new', true); end if;

  select o.name, (o.metadata ->> 'size')::bigint as size, o.metadata ->> 'mimetype' as mime into v_obj
    from storage.objects o where o.bucket_id = 'receipts' and o.name = p ->> 'path';
  if v_obj.name is null then perform app.fail('file not found in storage'); end if;
  if split_part(p ->> 'path', '/', 1) <> 'email' or split_part(p ->> 'path', '/', 2) <> v_key::text then
    perform app.fail('file path does not match this email');
  end if;

  perform ops.act_as((p ->> 'member_id')::uuid);
  insert into public.receipts (idempotency_key, source, source_ref, status, notes, created_by)
  values (v_key, 'email', v_ref, 'queued',
          left('Emailed: ' || coalesce(nullif(trim(p ->> 'subject'), ''), '(no subject)'), 1000), (p ->> 'member_id')::uuid)
  returning id into v_id;
  insert into public.receipt_files (receipt_id, page_no, storage_path, mime, bytes, sha256, original_sha256, original_bytes,
                                    original_name, created_by)
  values (v_id, 1, v_obj.name, v_obj.mime, v_obj.size, p ->> 'sha256', p ->> 'sha256', v_obj.size,
          left(p ->> 'name', 200), (p ->> 'member_id')::uuid);
  insert into ops.email_intake (source_ref, sender, subject, outcome, receipt_id)
  values (v_ref, coalesce(p ->> 'sender', '(unknown)'), left(p ->> 'subject', 300), 'receipt', v_id);
  perform set_config('request.jwt.claims', '', true);
  return jsonb_build_object('receipt_id', v_id);
end
$$;

create or replace function public.ops_log_email_refusal(p_ref text, p_sender text, p_subject text, p_outcome text, p_detail text)
  returns void
  language sql security definer set search_path = '' as
$$ insert into ops.email_intake (source_ref, sender, subject, outcome, detail)
   values (p_ref, left(p_sender, 300), left(p_subject, 300), p_outcome, left(p_detail, 500))
   on conflict (source_ref) do nothing $$;

-- Everything needed to rebuild the family's data (spec §24): all app tables, member emails (no secrets, no sessions),
-- row counts and an MD5 per table, plus balances computed at backup time so a restore can prove it matches.
create or replace function public.ops_backup_snapshot() returns jsonb
  language plpgsql security definer set search_path = '' as
$$
declare
  t text; rows jsonb; tables jsonb := '{}'::jsonb; counts jsonb := '{}'::jsonb; sums jsonb := '{}'::jsonb;
  v_levi uuid := ops.levi_id();
begin
  -- All app tables, plus the two operations tables needed after a restore (which emails and Drive copies exist).
  -- Not included: connection keys, the push key pair, job history and alerts (secrets or rebuilt automatically).
  for t in select case when n.nspname = 'public' then c.relname else n.nspname || '.' || c.relname end
             from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where c.relkind = 'r' and (n.nspname = 'public' or (n.nspname = 'ops' and c.relname in ('file_copies', 'email_intake')))
            order by 1 loop
    execute format('select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text), ''[]''::jsonb) from %s x',
                   case when t like 'ops.%' then t else 'public.' || quote_ident(t) end) into rows;
    tables := tables || jsonb_build_object(t, rows);
    counts := counts || jsonb_build_object(t, jsonb_array_length(rows));
    sums := sums || jsonb_build_object(t, md5(rows::text));
  end loop;
  return jsonb_build_object(
    'format', 'levis-ledger-backup-1',
    'created_at', now(),
    'migrations', (select coalesce(jsonb_agg(version order by version), '[]'::jsonb) from supabase_migrations.schema_migrations),
    'users', (select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'email', u.email) order by u.email), '[]'::jsonb)
                from auth.users u where u.id in (select user_id from public.members)),
    'tables', tables, 'row_counts', counts, 'table_md5', sums,
    'balances', ops.balance_fingerprint(v_levi));
end
$$;

-- Balances as the app shows them; used by backups and the restore test to prove the books match.
create or replace function ops.balance_fingerprint(p_member uuid) returns jsonb
  language plpgsql security definer set search_path = '' as
$$
declare r jsonb;
begin
  if p_member is null then return '{}'::jsonb; end if;
  perform ops.act_as(p_member);
  select jsonb_build_object(
    'family', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from public.family_balances() x),
    'friends', (select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text), '[]') from public.friend_balances() x),
    'funds', (select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text), '[]') from public.fund_balances() x),
    'savings', (select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text), '[]') from public.savings_balances() x))
    into r;
  perform set_config('request.jwt.claims', '', true);
  return r;
end
$$;

-- Receipt files that have no verified Drive copy yet (oldest first).
create or replace function public.ops_files_to_copy(p_limit int default 25)
  returns table (file_id uuid, storage_path text, sha256 text, bytes bigint, mime text, created_at timestamptz)
  language sql stable security definer set search_path = '' as
$$ select f.id, f.storage_path, f.sha256, f.bytes, f.mime, f.created_at from public.receipt_files f
    where not exists (select 1 from ops.file_copies c where c.file_id = f.id)
    order by f.created_at, f.id limit least(greatest(p_limit, 1), 100) $$;

-- Record a verified Drive copy. The Apps Script read the file back and hashed it; it must match what we stored.
create or replace function public.ops_file_copied(p_file uuid, p_drive_id text, p_sha256 text, p_bytes bigint) returns boolean
  language plpgsql security definer set search_path = '' as
$$
declare v_expected text;
begin
  select sha256 into v_expected from public.receipt_files where id = p_file;
  if v_expected is null then perform app.fail('unknown receipt file'); end if;
  if v_expected <> lower(p_sha256) then
    perform ops.raise_alert('copy-mismatch-' || p_file, 'critical', 'A receipt copy in Google Drive did not match',
                            format('File %s: the Drive copy''s fingerprint differs from the original. The copy was not accepted.', p_file));
    return false;
  end if;
  insert into ops.file_copies (file_id, drive_file_id, sha256, bytes) values (p_file, p_drive_id, lower(p_sha256), p_bytes)
  on conflict (file_id) do update set drive_file_id = excluded.drive_file_id, copied_at = now();
  return true;
end
$$;

-- Open alerts for the watchdog email: new ones, and still-open ones once a day.
create or replace function public.ops_alerts_to_email() returns table (id bigint, severity text, title text, detail text, first_seen timestamptz, occurrences int)
  language sql stable security definer set search_path = '' as
$$ select id, severity, title, detail, first_seen, occurrences from ops.alerts
    where resolved_at is null and (emailed_at is null or emailed_at < now() - interval '23 hours')
    order by severity desc, first_seen $$;

create or replace function public.ops_alerts_emailed(p_ids bigint[]) returns void
  language sql security definer set search_path = '' as
$$ update ops.alerts set emailed_at = now() where id = any (p_ids) $$;

-- Push queue: pending notifications (waking hours only, 8 AM to 9 PM Eastern) with their devices.
create or replace function public.ops_push_batch(p_limit int default 50, p_only_user uuid default null) returns jsonb
  language plpgsql security definer set search_path = '' as
$$
declare h int := extract(hour from ops.now_et()); v_ids bigint[];
begin
  -- Nothing to deliver to: mark so it isn't retried (still visible in the app).
  update public.notifications n set push_status = 'no_device'
   where n.push_status = 'pending'
     and not exists (select 1 from public.push_subscriptions s where s.user_id = n.user_id and s.disabled_at is null);
  -- Too old to be useful as a push.
  update public.notifications set push_status = 'skipped' where push_status = 'pending' and created_at < now() - interval '3 days';
  if (h < 8 or h >= 21) and p_only_user is null then return '[]'::jsonb; end if;
  -- Claim the batch for 2 minutes so two dispatchers never send the same notification twice.
  with c as (select id from public.notifications where push_status = 'pending' and push_next_at <= now()
                                                  and (p_only_user is null or user_id = p_only_user)
              order by id limit least(greatest(p_limit, 1), 200) for update skip locked),
       u as (update public.notifications n set push_next_at = now() + interval '2 minutes' from c where n.id = c.id
             returning n.id)
  select array_agg(id) into v_ids from u;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', n.id, 'title', n.title, 'body', n.body, 'url', n.url, 'kind', n.kind,
             'subs', (select jsonb_agg(jsonb_build_object('id', s.id, 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth))
                        from public.push_subscriptions s where s.user_id = n.user_id and s.disabled_at is null)) order by n.id)
      from public.notifications n where n.id = any (v_ids)), '[]'::jsonb);
end
$$;

-- "Send me a test" from Setup: a notification for the caller only (no dedupe across tests).
create or replace function public.ops_test_notification(p_user uuid) returns bigint
  language sql security definer set search_path = '' as
$$ insert into public.notifications (user_id, kind, title, body, url, dedupe_key)
   select p_user, 'system', 'Test notification', 'Notifications are working on this device.', '/?tab=setup',
          'test-' || extract(epoch from clock_timestamp())::text
    where exists (select 1 from public.members where user_id = p_user and active)
   returning id $$;

-- Result of one push: per device outcome. Gone devices (404/410) are switched off; others retry with backoff.
-- p: {notification_id, results: [{sub_id, status}]}
create or replace function public.ops_push_result(p jsonb) returns void
  language plpgsql security definer set search_path = '' as
$$
declare x jsonb; v_ok boolean := false; v_n bigint := (p ->> 'notification_id')::bigint; v_att int;
begin
  for x in select j from jsonb_array_elements(coalesce(p -> 'results', '[]')) j loop
    if (x ->> 'status')::int between 200 and 299 then
      v_ok := true;
      update public.push_subscriptions set last_success_at = now(), failures = 0 where id = (x ->> 'sub_id')::bigint;
    elsif (x ->> 'status')::int in (404, 410) then
      update public.push_subscriptions set disabled_at = now() where id = (x ->> 'sub_id')::bigint;
    else
      update public.push_subscriptions set failures = failures + 1,
             disabled_at = case when failures + 1 >= 10 then now() end
       where id = (x ->> 'sub_id')::bigint;
    end if;
  end loop;
  update public.notifications set push_attempts = push_attempts + 1 where id = v_n returning push_attempts into v_att;
  if v_ok then
    update public.notifications set push_status = 'sent' where id = v_n;
  elsif not exists (select 1 from public.push_subscriptions s join public.notifications n on n.user_id = s.user_id
                     where n.id = v_n and s.disabled_at is null) then
    update public.notifications set push_status = 'no_device' where id = v_n;
  elsif v_att >= 4 then
    update public.notifications set push_status = 'failed' where id = v_n;
  else
    update public.notifications set push_next_at = now() + (interval '5 minutes' * power(3, v_att)) where id = v_n;
  end if;
end
$$;

create or replace function public.ops_vapid() returns jsonb
  language sql stable security definer set search_path = '' as
$$ select jsonb_build_object('public_key', public_key, 'private_jwk', private_jwk) from ops.vapid $$;

create or replace function public.ops_save_vapid(p_public text, p_private jsonb) returns jsonb
  language sql security definer set search_path = '' as
$$ insert into ops.vapid (public_key, private_jwk) values (p_public, p_private) on conflict (id) do nothing;
   select jsonb_build_object('public_key', public_key, 'private_jwk', private_jwk) from ops.vapid $$;

-- What the watchdog needs in one call.
create or replace function public.ops_watchdog_status() returns jsonb
  language sql stable security definer set search_path = '' as
$$ select jsonb_build_object(
     'now', now(),
     'daily_checks_last', (select last_seen from ops.heartbeats where source = 'daily_checks'),
     'cron_jobs_failed_24h', (select count(*) from cron.job_run_details d where d.status = 'failed' and d.start_time > now() - interval '1 day'),
     'storage_percent', (select (coalesce(sum((o.metadata ->> 'size')::bigint), 0) * 100 / 1073741824)::int
                           from storage.objects o where o.bucket_id = 'receipts')) $$;

-- ===================================================================== grants
revoke all on all functions in schema ops from public, anon, authenticated;
do $$
declare f text;
begin
  foreach f in array array[
    'public.save_push_subscription(jsonb)', 'public.remove_push_subscription(text)',
    'public.mark_notifications_read(bigint[])', 'public.set_reminder_options(int, int)',
    'public.create_apps_script_key()', 'public.system_status()'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  foreach f in array array[
    'public.ops_check_token(text, text)', 'public.ops_heartbeat(text, jsonb)', 'public.ops_record_job(text, boolean, jsonb, text)',
    'public.ops_sender_member(text)', 'public.ops_register_email_receipt(jsonb)',
    'public.ops_log_email_refusal(text, text, text, text, text)', 'public.ops_backup_snapshot()',
    'public.ops_files_to_copy(int)', 'public.ops_test_notification(uuid)', 'public.ops_file_copied(uuid, text, text, bigint)', 'public.ops_alerts_to_email()',
    'public.ops_alerts_emailed(bigint[])', 'public.ops_push_batch(int, uuid)', 'public.ops_push_result(jsonb)',
    'public.ops_vapid()', 'public.ops_save_vapid(text, jsonb)', 'public.ops_watchdog_status()'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

-- ===================================================================== schedules (pg_cron, times in UTC)
-- The cron key: random, its plain value kept only in Vault, its fingerprint in ops.service_tokens.
do $$
declare k text := encode(extensions.gen_random_bytes(32), 'hex');
begin
  if not exists (select 1 from vault.secrets where name = 'ledger_cron_token') then
    perform vault.create_secret(k, 'ledger_cron_token', 'Lets pg_cron call the push Edge Function');
    insert into ops.service_tokens (name, token_sha256) values ('cron', encode(extensions.digest(k, 'sha256'), 'hex'))
    on conflict (name) do update set token_sha256 = excluded.token_sha256, created_at = now();
  end if;
end $$;

-- Calls the push Edge Function. Does nothing until ops.config 'functions_url' is set (after deployment).
create or replace function ops.dispatch_push() returns bigint
  language plpgsql security definer set search_path = '' as
$$
declare v_url text := (select value from ops.config where key = 'functions_url');
        v_token text := (select decrypted_secret from vault.decrypted_secrets where name = 'ledger_cron_token');
begin
  if v_url is null or v_token is null then return null; end if;
  if not exists (select 1 from public.notifications where push_status = 'pending' and push_next_at <= now()) then return 0; end if;
  return net.http_post(url := v_url || '/push', body := '{"action":"dispatch"}'::jsonb,
                       headers := jsonb_build_object('Content-Type', 'application/json', 'x-ledger-token', v_token),
                       timeout_milliseconds := 30000);
end
$$;
revoke all on function ops.dispatch_push() from public, anon, authenticated;

select cron.schedule('ledger-reminders', '5 * * * *', $$select ops.generate_reminders()$$);
select cron.schedule('ledger-daily-checks', '15 11 * * *', $$select ops.daily_checks()$$);   -- about 6-7 AM Eastern
select cron.schedule('ledger-push', '*/10 * * * *', $$select ops.dispatch_push()$$);
-- Keep pg_cron and pg_net history small (they are free-plan database space).
select cron.schedule('ledger-tidy', '30 10 * * 0',
  $$delete from cron.job_run_details where end_time < now() - interval '14 days';
    delete from ops.job_runs where started_at < now() - interval '400 days' and ok$$);

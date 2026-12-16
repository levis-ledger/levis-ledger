-- Levi's Ledger, Phase 1 foundation: family members, roles, age-18 rule, audit log, private receipt storage.
-- Spec: docs/PRODUCT_REQUIREMENTS.md §5, §13, §26. Decisions: docs/DECISIONS.md.

create schema if not exists app;
revoke all on schema app from public;
grant usage on schema app to authenticated;

-- ---------------------------------------------------------------- members
create type public.member_role as enum ('levi', 'parent');

create table public.members (
  user_id      uuid primary key references auth.users (id) on delete restrict,
  role         public.member_role not null,
  display_name text not null check (length(trim(display_name)) between 1 and 60),
  active       boolean not null default true,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
-- Exactly one Levi account.
create unique index members_one_levi on public.members (role) where role = 'levi';
comment on table public.members is 'Invite-only app members. Rows are created by the administrator (service role) only.';

-- ------------------------------------------------------- family settings (single row)
create table public.family_settings (
  id                          boolean primary key default true check (id),
  levi_age18_date             date,          -- null until supplied at onboarding
  parental_access_renewed_at  timestamptz,   -- set only when Levi explicitly renews (spec §5)
  parental_access_renewed_by  uuid references auth.users (id),
  timezone                    text not null default 'America/New_York' check (timezone = 'America/New_York'),
  updated_at                  timestamptz not null default now()
);
insert into public.family_settings default values;

-- ------------------------------------------------------- role helpers (server-side truth)
create or replace function app.today() returns date
  language sql stable set search_path = '' as
$$ select (now() at time zone 'America/New_York')::date $$;

create or replace function app.current_role() returns public.member_role
  language sql stable security definer set search_path = '' as
$$ select m.role from public.members m where m.user_id = auth.uid() and m.active $$;

create or replace function app.parental_access_active() returns boolean
  language sql stable security definer set search_path = '' as
$$
  select coalesce(
    (select s.levi_age18_date is null            -- not yet set: onboarding pending
         or app.today() < s.levi_age18_date
         or s.parental_access_renewed_at is not null
       from public.family_settings s),
    false)
$$;

create or replace function app.is_levi() returns boolean
  language sql stable security definer set search_path = '' as
$$ select coalesce(app.current_role() = 'levi', false) $$;

create or replace function app.is_parent() returns boolean
  language sql stable security definer set search_path = '' as
$$ select coalesce(app.current_role() = 'parent', false) and app.parental_access_active() $$;

create or replace function app.is_member() returns boolean
  language sql stable security definer set search_path = '' as
$$ select app.is_levi() or app.is_parent() $$;

revoke all on all functions in schema app from public;
grant execute on all functions in schema app to authenticated;

-- ------------------------------------------------------- audit log (append-only)
create table public.audit_log (
  id          bigint generated always as identity primary key,
  at          timestamptz not null default now(),
  actor       uuid,                 -- auth.uid(); null for administrator/system
  table_name  text not null,
  row_key     text not null,
  action      text not null check (action in ('INSERT', 'UPDATE', 'DELETE')),
  old_values  jsonb,
  new_values  jsonb,
  reason      text
);
create index audit_log_table_row on public.audit_log (table_name, row_key);

create or replace function app.audit_trigger() returns trigger
  language plpgsql security definer set search_path = '' as
$$
declare
  k text;
begin
  k := coalesce(
         to_jsonb(coalesce(new, old)) ->> 'id',
         to_jsonb(coalesce(new, old)) ->> 'user_id',
         'singleton');
  insert into public.audit_log (actor, table_name, row_key, action, old_values, new_values, reason)
  values (auth.uid(), tg_table_name, k, tg_op,
          case when tg_op <> 'INSERT' then to_jsonb(old) end,
          case when tg_op <> 'DELETE' then to_jsonb(new) end,
          nullif(current_setting('app.change_reason', true), ''));
  return coalesce(new, old);
end
$$;

create or replace function app.touch_updated_at() returns trigger
  language plpgsql set search_path = '' as
$$ begin new.updated_at := now(); return new; end $$;

create or replace function app.forbid_change() returns trigger
  language plpgsql set search_path = '' as
$$ begin raise exception 'audit_log is append-only'; end $$;

create trigger audit_log_immutable before update or delete on public.audit_log
  for each row execute function app.forbid_change();
create trigger members_audit after insert or update or delete on public.members
  for each row execute function app.audit_trigger();
create trigger members_touch before update on public.members
  for each row execute function app.touch_updated_at();
create trigger family_settings_audit after insert or update or delete on public.family_settings
  for each row execute function app.audit_trigger();
create trigger family_settings_touch before update on public.family_settings
  for each row execute function app.touch_updated_at();

-- ------------------------------------------------------- row-level security
alter table public.members          enable row level security;
alter table public.family_settings  enable row level security;
alter table public.audit_log        enable row level security;

-- Table privileges: read-only to signed-in users; all writes go through administrator or vetted functions.
revoke all on public.members, public.family_settings, public.audit_log from anon, authenticated;
grant select on public.members, public.family_settings, public.audit_log to authenticated;

create policy members_read on public.members
  for select to authenticated using (app.is_member());
create policy settings_read on public.family_settings
  for select to authenticated using (app.is_member());
create policy audit_read on public.audit_log
  for select to authenticated using (app.is_member());

-- Levi alone may renew parental access after 18 (spec §5).
create or replace function public.renew_parental_access() returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  if not app.is_levi() then
    raise exception 'only Levi can renew parental access' using errcode = '42501';
  end if;
  perform set_config('app.change_reason', 'Levi renewed parental access', true);
  update public.family_settings
     set parental_access_renewed_at = now(), parental_access_renewed_by = auth.uid();
end
$$;
revoke all on function public.renew_parental_access() from public, anon;
grant execute on function public.renew_parental_access() to authenticated;

-- Who am I? Used by the app shell.
create or replace function public.whoami() returns table (role public.member_role, display_name text, parental_access_active boolean)
  language sql stable security definer set search_path = '' as
$$
  select m.role, m.display_name, app.parental_access_active()
    from public.members m
   where m.user_id = auth.uid() and m.active
$$;
revoke all on function public.whoami() from public, anon;
grant execute on function public.whoami() to authenticated;

-- ------------------------------------------------------- private receipt storage (spec §13)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('receipts', 'receipts', false, 15728640,  -- 15 MB
        array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf'])
on conflict (id) do nothing;

-- Members may read and add receipt files. Nobody may overwrite or delete through the API (never silently delete).
create policy receipts_read on storage.objects
  for select to authenticated using (bucket_id = 'receipts' and app.is_member());
create policy receipts_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'receipts' and app.is_member()
              and (storage.foldername(name))[1] = auth.uid()::text);

-- Phase 1 gate: authentication and authorization (spec §29 phase 1, §30 security).
begin;
create extension if not exists pgtap with schema extensions;
select plan(29);

-- Test users
insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-00000000000a', 'levi@test.local',    'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000b', 'jeff@test.local',    'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000c', 'valerie@test.local', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000d', 'stranger@test.local','authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000e', 'second@test.local',  'authenticated', 'authenticated');
insert into public.members (user_id, role, display_name) values
  ('00000000-0000-0000-0000-00000000000a', 'levi',   'Levi'),
  ('00000000-0000-0000-0000-00000000000b', 'parent', 'Jeff'),
  ('00000000-0000-0000-0000-00000000000c', 'parent', 'Valerie');

create function pg_temp.login(uid uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true),
         set_config('role', 'authenticated', true);
$$;
create function pg_temp.logout() returns void language sql as $$
  select set_config('request.jwt.claims', '', true), set_config('role', 'anon', true);
$$;

-- RLS is on for every public table
select is((select count(*)::int from pg_tables where schemaname = 'public' and not rowsecurity), 0,
          'every public table has row-level security');

-- Only one Levi
select throws_ok($$ insert into public.members values ('00000000-0000-0000-0000-00000000000e','levi','Other') $$,
                 '23505', null, 'a second Levi account is rejected');

-- Anonymous
select pg_temp.logout();
select throws_ok('select * from public.members', '42501', null, 'anonymous cannot read members');
select throws_ok('select * from public.audit_log', '42501', null, 'anonymous cannot read audit log');
select is((select count(*)::int from storage.objects where bucket_id = 'receipts'), 0, 'anonymous sees no receipts');

-- Stranger (signed in, not invited)
select pg_temp.login('00000000-0000-0000-0000-00000000000d');
select is((select count(*)::int from public.members), 0, 'stranger sees no members');
select is((select count(*)::int from public.family_settings), 0, 'stranger sees no settings');
select is((select count(*)::int from public.audit_log), 0, 'stranger sees no audit history');
select is((select count(*)::int from public.whoami()), 0, 'stranger has no role');
select throws_ok($$ insert into storage.objects (bucket_id, name, owner) values ('receipts', '00000000-0000-0000-0000-00000000000d/x.jpg', '00000000-0000-0000-0000-00000000000d') $$,
                 '42501', null, 'stranger cannot upload a receipt');

-- Levi
select pg_temp.login('00000000-0000-0000-0000-00000000000a');
select is((select count(*)::int from public.members), 3, 'Levi sees the family');
select is((select role::text from public.whoami()), 'levi', 'Levi is recognised as Levi');
select throws_ok($$ update public.members set role = 'parent' where user_id = auth.uid() $$,
                 '42501', null, 'Levi cannot change his own role');
select throws_ok($$ insert into public.members values ('00000000-0000-0000-0000-00000000000d','parent','Stranger') $$,
                 '42501', null, 'Levi cannot invite members');
select throws_ok($$ update public.family_settings set levi_age18_date = '2099-01-01' $$,
                 '42501', null, 'Levi cannot edit settings directly');
select lives_ok($$ insert into storage.objects (bucket_id, name, owner) values ('receipts', '00000000-0000-0000-0000-00000000000a/r1.jpg', '00000000-0000-0000-0000-00000000000a') $$,
                'Levi can upload a receipt into his own folder');
select throws_ok($$ insert into storage.objects (bucket_id, name, owner) values ('receipts', '00000000-0000-0000-0000-00000000000b/r2.jpg', '00000000-0000-0000-0000-00000000000a') $$,
                 '42501', null, 'Levi cannot upload into someone else''s folder');

-- Parent
select pg_temp.login('00000000-0000-0000-0000-00000000000c');
select is((select role::text from public.whoami()), 'parent', 'Valerie is recognised as a parent');
select is((select count(*)::int from storage.objects where bucket_id = 'receipts'), 1, 'a parent can see Levi''s receipt');
select throws_ok($$ select public.renew_parental_access() $$, '42501', null, 'a parent cannot renew their own access');
select throws_ok($$ delete from public.audit_log $$, '42501', null, 'a parent cannot delete audit history');

-- Nobody can delete or overwrite receipt files through the API: no UPDATE/DELETE policy may exist for the bucket
select pg_temp.logout();
reset role;
select is((select count(*)::int from pg_policies where schemaname = 'storage' and tablename = 'objects'
             and cmd in ('UPDATE', 'DELETE', 'ALL') and coalesce(qual, '') || coalesce(with_check, '') like '%receipts%'), 0,
          'no policy allows updating or deleting receipt files');

-- Audit log is append-only even for the administrator
select ok((select count(*) from public.audit_log where table_name = 'members') >= 3, 'member changes are audited');
select throws_ok($$ delete from public.audit_log $$, 'P0001', 'audit_log is append-only', 'audit log rows cannot be deleted, even by admin');

-- Age-18 transition (spec §5): parental access ends server-side unless Levi renews
update public.family_settings set levi_age18_date = app.today();
select pg_temp.login('00000000-0000-0000-0000-00000000000b');
select is((select count(*)::int from public.members), 0, 'after Levi turns 18 a parent sees nothing');
select is((select count(*)::int from storage.objects where bucket_id = 'receipts'), 0, 'after 18 a parent cannot see receipts');
select pg_temp.login('00000000-0000-0000-0000-00000000000a');
select is((select count(*)::int from public.members), 3, 'after 18 Levi keeps full access');
select lives_ok($$ select public.renew_parental_access() $$, 'Levi can renew parental access');
select pg_temp.login('00000000-0000-0000-0000-00000000000b');
select is((select count(*)::int from public.members), 3, 'after renewal parents can see again');

select * from finish();
rollback;

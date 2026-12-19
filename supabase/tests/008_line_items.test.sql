-- Item allocations on expense lines (D-014): display-only record of which receipt items went to which person.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-00000000000a', 'levi@test.local', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000b', 'jeff@test.local', 'authenticated', 'authenticated');
insert into public.members (user_id, role, display_name) values
  ('00000000-0000-0000-0000-00000000000a', 'levi',   'Levi'),
  ('00000000-0000-0000-0000-00000000000b', 'parent', 'Jeff');

create function pg_temp.login(who text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub',
           case who when 'levi' then '00000000-0000-0000-0000-00000000000a' else '00000000-0000-0000-0000-00000000000b' end,
           'role', 'authenticated')::text, true),
         set_config('role', 'authenticated', true);
$$;
create function pg_temp.cat(n text) returns bigint language sql as $$ select id from public.categories where name ilike n || '%' $$;
create temp table ids (k text primary key, v uuid);
grant all on ids to authenticated;

select pg_temp.login('levi');
select public.add_payment_method('Physical', public.add_payment_account('parent_credit', 'Parents Visa'));

-- Split by item: Levi's snacks, parents' school supplies, one junk entry that is dropped.
insert into ids values ('split', public.post_expense(jsonb_build_object(
  'idempotency_key', gen_random_uuid(), 'txn_date', '2026-03-04', 'merchant', 'Target',
  'payment_method_id', (select id from public.payment_methods where nickname = 'Physical'), 'total_cents', 3000,
  'lines', jsonb_build_array(
    jsonb_build_object('amount_cents', 1000, 'bearer', 'levi', 'category_id', pg_temp.cat('Restaurants'), 'description', 'Levi',
      'items', jsonb_build_array(jsonb_build_object('description', '  Chips ', 'amount_cents', 450, 'quantity', 2),
                                 jsonb_build_object('description', 'Soda', 'amount_cents', 500),
                                 jsonb_build_object('description', '', 'amount_cents', 50),
                                 jsonb_build_object('description', 'Bad price', 'amount_cents', 'abc'))),
    jsonb_build_object('amount_cents', 2000, 'bearer', 'parents', 'category_id', pg_temp.cat('Clothing'), 'description', 'School',
      'items', jsonb_build_array(jsonb_build_object('description', 'Notebooks', 'amount_cents', 1850)))))));

select is((select approval::text from public.transactions where id = (select v from ids where k = 'split')), 'pending',
          'a split with a parents line still waits for approval (items change nothing)');
select is((select items from public.allocation_lines where transaction_id = (select v from ids where k = 'split') and line_no = 1),
          '[{"description":"Chips","amount_cents":450,"quantity":2},{"description":"Soda","amount_cents":500}]'::jsonb,
          'Levi''s items are kept, trimmed, in order; malformed ones are dropped');
select is((select items -> 0 ->> 'description' from public.allocation_lines
            where transaction_id = (select v from ids where k = 'split') and line_no = 2), 'Notebooks',
          'the parents line keeps its own items');

-- Without items (manual entry, equal split): the column stays empty and nothing else changes.
insert into ids values ('plain', public.post_expense(jsonb_build_object(
  'idempotency_key', gen_random_uuid(), 'txn_date', '2026-03-05', 'merchant', 'Gas',
  'payment_method_id', (select id from public.payment_methods where nickname = 'Physical'), 'total_cents', 4000,
  'lines', jsonb_build_array(jsonb_build_object('amount_cents', 4000, 'bearer', 'levi', 'category_id', pg_temp.cat('Restaurants'))))));
select is((select items from public.allocation_lines where transaction_id = (select v from ids where k = 'plain')), null,
          'no items given: column is empty');

-- A list with only junk stores nothing rather than an empty array (the column check would refuse []).
select lives_ok($$ select public.post_expense(jsonb_build_object(
  'idempotency_key', gen_random_uuid(), 'txn_date', '2026-03-06', 'merchant', 'Junk',
  'payment_method_id', (select id from public.payment_methods where nickname = 'Physical'), 'total_cents', 100,
  'lines', jsonb_build_array(jsonb_build_object('amount_cents', 100, 'bearer', 'levi', 'category_id', pg_temp.cat('Restaurants'),
    'items', jsonb_build_array(jsonb_build_object('description', '', 'amount_cents', 1)))))) $$,
  'an items list with nothing usable does not block the expense');
select is((select l.items from public.allocation_lines l join public.transactions t on t.id = l.transaction_id where t.merchant = 'Junk'),
          null, 'and stores nothing');
select lives_ok($$ select public.post_expense(jsonb_build_object(
  'idempotency_key', gen_random_uuid(), 'txn_date', '2026-03-06', 'merchant', 'Odd',
  'payment_method_id', (select id from public.payment_methods where nickname = 'Physical'), 'total_cents', 100,
  'lines', jsonb_build_array(jsonb_build_object('amount_cents', 100, 'bearer', 'levi', 'category_id', pg_temp.cat('Restaurants'),
    'items', 'not a list')))) $$, 'items that are not a list are ignored');

-- Parents read it in the approval queue; Levi cannot change it afterwards.
select pg_temp.login('jeff');
select is((select jsonb_array_length(items) from public.allocation_lines
            where transaction_id = (select v from ids where k = 'split') and line_no = 1), 2, 'a parent can see the item list');
select pg_temp.login('levi');
select throws_ok($$ update public.allocation_lines set items = null where true $$, '42501', null,
                 'Levi cannot edit item lists after saving');
reset role;
select is(app.clean_line_items((select jsonb_agg(jsonb_build_object('description', 'x' || g, 'amount_cents', g))
                                  from generate_series(1, 250) g)) -> 199 ->> 'description', 'x200',
          'lists are capped at 200 items');
select is(jsonb_array_length(app.clean_line_items((select jsonb_agg(jsonb_build_object('description', 'x', 'amount_cents', 1))
                                  from generate_series(1, 250) g))), 200, 'exactly 200');

select * from finish();
rollback;

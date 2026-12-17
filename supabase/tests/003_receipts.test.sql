-- Phase 3: receipt capture, inbox states, extraction checks, duplicates, confirmation and splitting into the ledger.
-- Spec §12, §13, §15, §16, §30 "Receipt". Rules: docs/FINANCIAL_MODEL.md §13.
begin;
-- Rules here predate the 1/3rd Monthly Savings hold (D-013); it is tested in 007_monthly_hold.test.sql.
update public.family_settings set hold_one_third = false where id;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, aud, role) values
  ('00000000-0000-0000-0000-00000000000a', 'levi@test.local',    'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000b', 'jeff@test.local',    'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-00000000000d', 'stranger@test.local','authenticated', 'authenticated');
insert into public.members (user_id, role, display_name) values
  ('00000000-0000-0000-0000-00000000000a', 'levi',   'Levi'),
  ('00000000-0000-0000-0000-00000000000b', 'parent', 'Jeff');

create temp table ids (k text primary key, v uuid);
grant all on ids to authenticated;

create function pg_temp.uid(who text) returns uuid language sql as $$
  select (case who when 'levi' then '00000000-0000-0000-0000-00000000000a' when 'jeff' then '00000000-0000-0000-0000-00000000000b'
                   else '00000000-0000-0000-0000-00000000000d' end)::uuid $$;
create function pg_temp.login(who text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', pg_temp.uid(who), 'role', 'authenticated')::text, true),
         set_config('role', 'authenticated', true);
$$;
create function pg_temp.id(key text) returns uuid language sql as $$ select v from ids where k = key $$;
create function pg_temp.keep(key text, val uuid) returns uuid language sql as $$
  insert into ids values (key, val) on conflict (k) do update set v = excluded.v returning v $$;
create function pg_temp.cat(n text) returns bigint language sql as $$ select id from public.categories where name ilike n || '%' $$;
create function pg_temp.pm(n text) returns bigint language sql as $$ select id from public.payment_methods where nickname = n $$;
create function pg_temp.fr(n text) returns bigint language sql as $$ select id from public.friends where name = n $$;
create function pg_temp.sha(s text) returns text language sql as $$ select encode(extensions.digest(s, 'sha256'), 'hex') $$;
-- Pretend the phone uploaded a file: a storage object owned by `who` under who/<capture key>/<n>.jpg
create function pg_temp.obj(who text, capture text, n int, size bigint default 240000, mime text default 'image/jpeg') returns text
  language sql security definer as $$
  insert into storage.objects (bucket_id, name, owner_id, metadata)
  values ('receipts', pg_temp.uid(who)::text || '/' || pg_temp.id(capture)::text || '/' || n || '.jpg', pg_temp.uid(who)::text,
          jsonb_build_object('size', size, 'mimetype', mime))
  returning name $$;
-- register a capture made by `who` with one file whose original fingerprint is sha(fp)
create function pg_temp.capture(key text, who text, fp text) returns jsonb language plpgsql as $$
declare res jsonb;
begin
  perform pg_temp.keep(key, gen_random_uuid());
  res := public.register_receipt(jsonb_build_object('idempotency_key', pg_temp.id(key), 'source', 'camera',
           'files', jsonb_build_array(jsonb_build_object('path', pg_temp.obj(who, key, 1), 'sha256', pg_temp.sha(fp || 'c'),
                                                         'original_sha256', pg_temp.sha(fp), 'original_bytes', 3100000,
                                                         'name', 'IMG_0001.HEIC'))));
  if res ? 'receipt_id' then perform pg_temp.keep(key || '.r', (res ->> 'receipt_id')::uuid); end if;
  return res;
end $$;
create function pg_temp.rid(key text) returns uuid language sql as $$ select pg_temp.id(key || '.r') $$;
create function pg_temp.st(key text) returns text language sql as $$ select status::text from public.receipts where id = pg_temp.rid(key) $$;
create function pg_temp.codes(f jsonb) returns text language sql as $$
  select coalesce(string_agg(x ->> 'code', ',' order by x ->> 'code'), '') from jsonb_array_elements(public.receipt_issues(f)) x $$;
create function pg_temp.fields(merchant text, d text, total bigint, extra jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_object('merchant', merchant, 'date', d, 'total_cents', total) || extra $$;

grant execute on all functions in schema pg_temp to authenticated;

-- ================================================================= setup
select pg_temp.login('levi');
select public.add_payment_method('Debit card', public.add_payment_account('levi_debit', 'Levi checking debit', '1234'));
select public.add_payment_method('Physical', public.add_payment_account('parent_credit', 'Parents Visa', '9876'));
select public.add_friend('Sam'); select public.add_friend('Alex'); select public.add_friend('Jordan');

-- ================================================================= capture and storage (spec §12, §13)
select ok(pg_temp.capture('c1', 'levi', 'photo-1') ? 'receipt_id', 'Levi registers a photographed receipt after uploading it');
select is(pg_temp.st('c1'), 'queued', 'a new receipt waits in the inbox to be read');
select results_eq($$ select bytes, mime, page_no from public.receipt_files where receipt_id = pg_temp.rid('c1') $$,
                  $$ values (240000::bigint, 'image/jpeg'::text, 1) $$,
                  'size and type are taken from storage, not from what the phone claims');
select is((public.register_receipt(jsonb_build_object('idempotency_key', pg_temp.id('c1'), 'source', 'camera',
             'files', '[]'::jsonb)) ->> 'receipt_id')::uuid, pg_temp.rid('c1'),
          'sending the same capture again (dropped connection) returns the same receipt');
select is((pg_temp.capture('c1b', 'levi', 'photo-1') ->> 'duplicate_of')::uuid, pg_temp.rid('c1'),
          'exact duplicate: the same photo again is recognised by its fingerprint');
select is((select count(*)::int from public.receipts), 1, '...and nothing new is created');
select is(public.receipt_for_file(pg_temp.sha('photo-1')), pg_temp.rid('c1'), 'the phone can check a fingerprint before uploading');

select pg_temp.keep('c2', gen_random_uuid());
select throws_ok($$ select public.register_receipt(jsonb_build_object('idempotency_key', pg_temp.id('c2'), 'source', 'camera',
           'files', jsonb_build_array(jsonb_build_object('path', 'nope/missing.jpg', 'sha256', pg_temp.sha('x'),
                                                         'original_sha256', pg_temp.sha('x'))))) $$,
                 'P0001', 'file not found in storage: upload it first', 'an interrupted upload (no file stored) cannot be registered');
select is((select count(*)::int from public.receipts), 1, '...and leaves no half-made receipt');
select pg_temp.keep('c3', gen_random_uuid());
select throws_ok($$ select public.register_receipt(jsonb_build_object('idempotency_key', pg_temp.id('c3'), 'source', 'camera',
           'files', jsonb_build_array(jsonb_build_object('path', pg_temp.obj('jeff', 'c3', 1), 'sha256', pg_temp.sha('y'),
                                                         'original_sha256', pg_temp.sha('y'))))) $$,
                 'P0001', 'file belongs to someone else', 'Levi cannot claim a file someone else uploaded');
select pg_temp.keep('c4', gen_random_uuid());
select throws_ok($$ select public.register_receipt(jsonb_build_object('idempotency_key', gen_random_uuid(), 'source', 'camera',
           'files', jsonb_build_array(jsonb_build_object('path', pg_temp.obj('levi', 'c4', 1), 'sha256', pg_temp.sha('z'),
                                                         'original_sha256', pg_temp.sha('z'))))) $$,
                 'P0001', 'file path does not match this capture', 'a file stored for a different capture is refused');
select throws_ok($$ select public.register_receipt(jsonb_build_object('idempotency_key', gen_random_uuid(), 'source', 'email',
           'files', '[]'::jsonb)) $$, 'P0001', 'source must be camera or upload', 'email intake does not use this path');
select throws_ok($$ insert into public.receipts (idempotency_key, source) values (gen_random_uuid(), 'camera') $$, '42501', null,
                 'nobody writes receipt tables directly');
select throws_ok($$ update public.receipts set status = 'posted' $$, '42501', null, '...or changes a status directly');

select pg_temp.login('stranger');
select is((select count(*)::int from public.receipt_inbox), 0, 'an outsider sees no receipts');
select is((select count(*)::int from public.receipt_files), 0, '...and no files');
select throws_ok($$ select pg_temp.capture('s1', 'stranger', 'photo-s') $$, '42501', null, 'an outsider cannot add receipts');
select throws_ok($$ select public.claim_receipt(pg_temp.rid('c1')) $$, '42501', null, '...or read them');

-- ================================================================= reading: claim, lease, failure, retry
select pg_temp.login('levi');
select ok(public.claim_receipt(pg_temp.rid('c1')), 'the phone claims the receipt to read it');
select ok(not public.claim_receipt(pg_temp.rid('c1')), 'a second device cannot read it at the same time');
reset role;
update public.receipts set lease_until = now() - interval '1 minute' where id = pg_temp.rid('c1');
select pg_temp.login('levi');
select ok(public.claim_receipt(pg_temp.rid('c1')), 'a reading abandoned for 10 minutes can be picked up again');
select ok(public.claim_receipt(pg_temp.rid('c1')) is false, '(still leased)');
select lives_ok($$ select public.fail_receipt(pg_temp.rid('c1'), 'photo too blurry') $$, 'a failed reading is recorded');
select results_eq($$ select state, status_detail from public.receipt_inbox where id = pg_temp.rid('c1') $$,
                  $$ values ('failed'::text, 'photo too blurry'::text) $$, 'failed receipts stay visible in the inbox, with the reason');
select ok(not public.claim_receipt(pg_temp.rid('c1')), 'a failed receipt is not re-read automatically');
select lives_ok($$ select public.retry_receipt(pg_temp.rid('c1')) $$, 'a person can ask for another try');
select is(pg_temp.st('c1'), 'queued', '...which puts it back in the queue');
reset role;
update public.receipts set attempts = 3 where id = pg_temp.rid('c1');
select pg_temp.login('levi');
select ok(not public.claim_receipt(pg_temp.rid('c1')), 'automatic attempts stop after 3 (bounded retry)');
select lives_ok($$ select public.retry_receipt(pg_temp.rid('c1')) $$, '...until a person retries');

-- ================================================================= arithmetic and completeness checks (never invent amounts)
select is(pg_temp.codes(pg_temp.fields('Target', '2026-12-10', 2140, '{"subtotal_cents":2000,"tax_cents":140}')), '',
          'subtotal + tax = total: no issues');
select is(pg_temp.codes(pg_temp.fields('Target', '2026-12-10', 2150, '{"subtotal_cents":2000,"tax_cents":140}')), 'subtotal_vs_total',
          'a total that does not add up is flagged');
select is(pg_temp.codes(pg_temp.fields('Target', '2026-12-10', 2140,
            '{"subtotal_cents":2000,"tax_cents":140,"items":[{"description":"A","amount_cents":1500},{"description":"B","amount_cents":400}]}')),
          'items_vs_subtotal', 'items that do not add up to the subtotal are flagged');
select is(pg_temp.codes(pg_temp.fields('Olive Garden', '2026-12-10', 5480,
            '{"subtotal_cents":4500,"tax_cents":330,"tip_cents":900,"discount_cents":250}')), '',
          'tip and discount are part of the arithmetic');
select is(pg_temp.codes(pg_temp.fields('Shell', '2026-12-10', 4000,
            '{"items":[{"description":"Unleaded","amount_cents":4000}]}')), '', 'items with no subtotal are checked against the total');
select is(pg_temp.codes(pg_temp.fields(null, null, null)), 'date_missing,merchant_missing,total_missing',
          'missing store, date and total are each flagged (nothing is guessed)');
select is(pg_temp.codes(pg_temp.fields('X Store', '2099-01-01', 100)), 'date_future', 'a future date is flagged');
select is(pg_temp.codes(pg_temp.fields('X Store', '2026-13-45', 100)), 'date_missing', 'an impossible date counts as missing');
select is(pg_temp.codes(pg_temp.fields('X Store', '2026-12-01', 100, '{"items":[{"description":"?"}]}')), 'item_amount_missing',
          'an item without a price is flagged');

select is(public.save_extraction(pg_temp.rid('c1'), 'ocr', 'tesseract.js 7', 'CHICK-FIL-A #01234 ...', 71,
            pg_temp.fields('CHICK-FIL-A #01234', '2026-12-10', 1187, '{"subtotal_cents":1100,"tax_cents":87,"receipt_number":"A-5521"}')) ->> 'status',
          'extracted', 'a clean reading is ready to confirm');
select results_eq($$ select tier, engine, confidence, raw_text from public.receipt_extractions where receipt_id = pg_temp.rid('c1') $$,
                  $$ values ('ocr'::text, 'tesseract.js 7'::text, 71, 'CHICK-FIL-A #01234 ...'::text) $$,
                  'OCR text, confidence and provenance are kept');
select throws_ok($$ select public.save_extraction(pg_temp.rid('c1'), 'ocr', 'x', null, null, '{"total_cents": 11.87}') $$,
                 'P0001', 'amounts must be whole cents', 'fractional cents are refused');
select throws_ok($$ select public.save_extraction(pg_temp.rid('c1'), 'ocr', 'x', null, null, '{"total_cents": "11.87"}') $$,
                 'P0001', 'amounts must be numbers of cents', 'text amounts are refused');
select throws_ok($$ select public.save_extraction(pg_temp.rid('c1'), 'person', 'x', null, null, '{}') $$,
                 'P0001', 'a person confirms by posting the receipt', 'a person confirms by posting, not by a reading');

-- ================================================================= heuristic duplicates (flagged, never discarded)
select pg_temp.capture('c5', 'levi', 'photo-5');   -- the same receipt photographed again: different file, same content
select is(public.save_extraction(pg_temp.rid('c5'), 'ocr', 'tesseract.js 7', null, 60,
            pg_temp.fields('Chick-fil-A', '2026-12-10', 1187)) ->> 'status',
          'possible_duplicate', 'same store, date and total as another receipt is flagged as a possible duplicate');
select results_eq($$ select kind, id from public.receipt_duplicates(pg_temp.rid('c5')) $$,
                  $$ values ('receipt'::text, pg_temp.rid('c1')) $$, '...pointing at the other receipt');
select is((select count(*)::int from public.receipts where status <> 'dismissed'), 2, '...and both are kept');
select throws_ok($$ select public.post_receipt(pg_temp.rid('c5'), '{}') $$, 'P0001', 'check the possible duplicate first',
                 'a possible duplicate cannot be posted until a person decides');
select pg_temp.capture('c6', 'levi', 'photo-6');
select is(public.save_extraction(pg_temp.rid('c6'), 'ocr', 'tesseract.js 7', null, 60,
            pg_temp.fields('CFA', '2026-12-12', 1187, '{"receipt_number":"a5521"}')) ->> 'status',
          'possible_duplicate', 'same receipt number and total is a possible duplicate even if the store reads differently');
select lives_ok($$ select public.clear_duplicate(pg_temp.rid('c6')) $$, 'a person can say "not a duplicate"');
select is(pg_temp.st('c6'), 'extracted', '...and it is ready to confirm');
select is(public.save_extraction(pg_temp.rid('c6'), 'ocr', 'again', null, 60,
            pg_temp.fields('CFA', '2026-12-12', 1187, '{"receipt_number":"a5521"}')) ->> 'status',
          'extracted', '...and it is not flagged again on a later reading');
select lives_ok($$ select public.dismiss_receipt(pg_temp.rid('c5'), 'duplicate photo') $$, 'the real duplicate is set aside with a reason');
select results_eq($$ select state, status_detail from public.receipt_inbox where id = pg_temp.rid('c5') $$,
                  $$ values ('dismissed'::text, 'duplicate photo'::text) $$, '...and is still visible, never deleted');
select throws_ok($$ select public.dismiss_receipt(pg_temp.rid('c6'), ' ') $$, 'P0001', 'a reason is required', 'dismissing needs a reason');
select lives_ok($$ select public.restore_receipt(pg_temp.rid('c5')) $$, 'a dismissed receipt can be restored');
select is(pg_temp.st('c5'), 'extracted', '...to where it was (duplicate of a dismissed-and-restored pair is rechecked on the next reading)');
select lives_ok($$ select public.dismiss_receipt(pg_temp.rid('c5'), 'duplicate photo') $$, '(set aside again)');

-- ================================================================= confirming a receipt (spec §16 restaurant example, tip added)
-- $90.00 restaurant bill on the parent card; Levi adds a $10.00 tip on the signed slip, so $100.00 is posted.
-- Levi's food $25.00 (parents cover), friends' food $75.00 (Levi treats).
select pg_temp.capture('r1', 'levi', 'photo-r1');
select is(public.save_extraction(pg_temp.rid('r1'), 'ocr', 'tesseract.js 7', null, 80,
            pg_temp.fields('Olive Garden', '2026-12-11', 9000,
              '{"subtotal_cents":8400,"tax_cents":600,"items":[{"description":"Pasta","amount_cents":2100},{"description":"Steak","amount_cents":6300}]}')) ->> 'status',
          'extracted', 'restaurant receipt read');
select throws_ok($$ select public.post_receipt(pg_temp.rid('r1'), jsonb_build_object('idempotency_key', gen_random_uuid(),
           'txn_date', '2026-12-11', 'merchant', 'Olive Garden', 'payment_method_id', pg_temp.pm('Physical'), 'total_cents', 10000,
           'lines', jsonb_build_array(
              jsonb_build_object('amount_cents', 2500, 'bearer', 'parents', 'category_id', pg_temp.cat('Restaurants')),
              jsonb_build_object('amount_cents', 7400, 'bearer', 'friend_treated', 'category_id', pg_temp.cat('Meals'))))) $$,
                 'P0001', null, 'parts that do not add up to the total are refused');
select is(pg_temp.st('r1'), 'extracted', '...and the receipt is untouched (all or nothing)');
select pg_temp.keep('r1.k', gen_random_uuid());
select lives_ok($$ select pg_temp.keep('r1.t', public.post_receipt(pg_temp.rid('r1'), jsonb_build_object('idempotency_key', pg_temp.id('r1.k'),
           'txn_date', '2026-12-11', 'merchant', 'Olive Garden', 'payment_method_id', pg_temp.pm('Physical'), 'total_cents', 10000,
           'notes', 'tip $10.00 added',
           'lines', jsonb_build_array(
              jsonb_build_object('amount_cents', 2500, 'bearer', 'parents', 'category_id', pg_temp.cat('Restaurants'), 'description', 'Levi''s food'),
              jsonb_build_object('amount_cents', 7500, 'bearer', 'friend_treated', 'category_id', pg_temp.cat('Meals'), 'description', 'Sam and Alex'))))) $$,
                'Levi confirms the receipt with the tip added and the bill split');
select results_eq($$ select state, posted_total_cents, (fields ->> 'total_cents')::bigint from public.receipt_inbox where id = pg_temp.rid('r1') $$,
                  $$ values ('awaiting_approval'::text, 10000::bigint, 9000::bigint) $$,
                  'posted $100.00 (with tip); the receipt''s own reading ($90.00) is kept as evidence; waiting for a parent');
select results_eq($$ select effect, sum(amount_cents)::bigint from public.ledger_effects where source_id = pg_temp.id('r1.t') group by effect order by effect $$,
                  $$ values ('levi_owes_parents'::text, 7500::bigint), ('parent_covered', 2500::bigint), ('personal_expense', 7500::bigint) $$,
                  'spec §16: parents cover $25; Levi owes parents $75 and it is his personal expense');
select is(public.post_receipt(pg_temp.rid('r1'), jsonb_build_object('idempotency_key', pg_temp.id('r1.k'))), pg_temp.id('r1.t'),
          'confirming twice (retry) returns the same expense, no double posting');
select throws_ok($$ select public.post_receipt(pg_temp.rid('r1'), jsonb_build_object('idempotency_key', gen_random_uuid())) $$,
                 'P0001', 'this receipt is already posted', 'a receipt can only become one expense');
select throws_ok($$ select public.dismiss_receipt(pg_temp.rid('r1'), 'oops') $$, 'P0001', null, 'a posted receipt cannot be set aside');
select is((select count(*)::int from public.transactions where status = 'active'), 1, 'exactly one expense exists');
select results_eq($$ select display_name, category_id, source from public.merchant_rules where match_key = 'olivegarden' $$,
                  $$ values ('Olive Garden'::text, pg_temp.cat('Meals'), 'learned'::text) $$,
                  'tier 2 learns the store''s category from what Levi confirmed (largest part)');

select pg_temp.login('jeff');
select is(public.approve_transactions(array[pg_temp.id('r1.t')]), 1, 'Jeff approves');
select is((select state from public.receipt_inbox where id = pg_temp.rid('r1')), 'completed', 'the receipt is now completed');
select lives_ok($$ select public.set_merchant_rule('Olive Garden', 'Olive Garden', pg_temp.cat('Restaurants')) $$, 'a person sets a rule');
select pg_temp.login('levi');

-- correction of the posted expense: the receipt follows the new version and needs approval again
select lives_ok($$ select pg_temp.keep('r1.t2', public.post_expense(jsonb_build_object('idempotency_key', gen_random_uuid(),
           'replaces_id', pg_temp.id('r1.t'), 'reason', 'Jordan will pay me back',
           'txn_date', '2026-12-11', 'merchant', 'Olive Garden', 'payment_method_id', pg_temp.pm('Physical'), 'total_cents', 10000,
           'lines', jsonb_build_array(
              jsonb_build_object('amount_cents', 2500, 'bearer', 'parents', 'category_id', pg_temp.cat('Restaurants')),
              jsonb_build_object('amount_cents', 5000, 'bearer', 'friend_treated', 'category_id', pg_temp.cat('Meals')),
              jsonb_build_object('amount_cents', 2500, 'bearer', 'friend_repay', 'friend_id', pg_temp.fr('Jordan'), 'category_id', pg_temp.cat('Meals')))))) $$,
                'Levi corrects the split later');
select results_eq($$ select transaction_id, state from public.receipt_inbox where id = pg_temp.rid('r1') $$,
                  $$ values (pg_temp.id('r1.t2'), 'awaiting_approval'::text) $$,
                  'the receipt points at the corrected expense, which needs approval again');
select is((select source from public.merchant_rules where match_key = 'olivegarden'), 'manual', 'a person''s rule is kept');
select pg_temp.capture('r2', 'levi', 'photo-r2');
select public.save_extraction(pg_temp.rid('r2'), 'ocr', 'x', null, 80, pg_temp.fields('Olive Garden', '2026-12-14', 3000));
select lives_ok($$ select public.post_receipt(pg_temp.rid('r2'), jsonb_build_object('idempotency_key', gen_random_uuid(),
           'txn_date', '2026-12-14', 'merchant', 'Olive Garden', 'payment_method_id', pg_temp.pm('Debit card'), 'total_cents', 3000,
           'lines', jsonb_build_array(jsonb_build_object('amount_cents', 3000, 'bearer', 'friend_treated', 'category_id', pg_temp.cat('Meals'))))) $$,
                'another confirmed receipt from the same store');
select results_eq($$ select category_id, source from public.merchant_rules where match_key = 'olivegarden' $$,
                  $$ values (pg_temp.cat('Restaurants'), 'manual'::text) $$, 'learning never overrides a rule a person set');
select is((select state from public.receipt_inbox where id = pg_temp.rid('r2')), 'completed', 'personal debit purchase needs no approval');

-- ================================================================= receipt for an expense typed in earlier (missing receipt matched)
select lives_ok($$ select pg_temp.keep('m1', public.post_expense(jsonb_build_object('idempotency_key', gen_random_uuid(),
           'txn_date', '2026-12-13', 'merchant', 'Shell', 'payment_method_id', pg_temp.pm('Physical'), 'total_cents', 4210,
           'lines', jsonb_build_array(jsonb_build_object('amount_cents', 4210, 'bearer', 'parents', 'category_id', pg_temp.cat('Gas')))))) $$,
                'Levi types in a gas purchase without the receipt');
select pg_temp.capture('m1r', 'levi', 'photo-m1');
select is(public.save_extraction(pg_temp.rid('m1r'), 'ocr', 'x', null, 70, pg_temp.fields('SHELL OIL 5741', '2026-12-13', 4210)) ->> 'status',
          'possible_duplicate', 'the receipt photographed later matches the typed-in expense');
select results_eq($$ select kind, id from public.receipt_duplicates(pg_temp.rid('m1r')) $$,
                  $$ values ('expense'::text, pg_temp.id('m1')) $$, '...which is offered as the match');
select lives_ok($$ select public.link_receipt(pg_temp.rid('m1r'), pg_temp.id('m1')) $$, 'Levi attaches the receipt to that expense');
select is((select count(*)::int from public.transactions where merchant = 'Shell'), 1, '...without creating a second expense');
select is((select state from public.receipt_inbox where id = pg_temp.rid('m1r')), 'awaiting_approval', '...and it follows the expense''s approval');
select pg_temp.capture('m2r', 'levi', 'photo-m2');
select throws_ok($$ select public.link_receipt(pg_temp.rid('m2r'), pg_temp.id('m1')) $$, 'P0001', 'that expense already has a receipt',
                 'an expense can have only one receipt');

-- ================================================================= rejection shows in the inbox
select pg_temp.login('jeff');
select lives_ok($$ select public.reject_transaction(pg_temp.id('m1'), 'that was the family car, use Vehicle') $$, 'Jeff rejects');
select is((select state from public.receipt_inbox where id = pg_temp.rid('m1r')), 'rejected', 'the receipt shows as rejected for Levi to fix');

-- ================================================================= history is permanent
reset role;
select throws_ok($$ delete from public.receipt_files $$, null, null, 'receipt files cannot be deleted, even by the administrator');
select throws_ok($$ update public.receipt_extractions set fields = '{}' $$, null, null, 'readings cannot be edited');
select throws_ok($$ delete from public.receipt_extractions $$, null, null, '...or deleted');
select ok((select count(*) from public.audit_log where table_name = 'receipts') >= 10, 'every receipt status change is audited');
select ok((select count(*) from public.audit_log where table_name = 'receipts' and reason = 'duplicate photo') >= 1, '...with the reason');
select pg_temp.login('levi');
select results_eq($$ select used_bytes, warning_level from public.receipt_storage_usage() $$,
                  $$ values ((select sum((metadata ->> 'size')::bigint) from storage.objects where bucket_id = 'receipts')::bigint, 0) $$,
                  'storage use is measured against the 1 GB free quota');

select * from finish();
rollback;

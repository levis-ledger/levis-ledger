-- Levi's Ledger, Phase 3: receipt capture, inbox, extraction history, duplicate checks, merchant rules.
-- Spec: docs/PRODUCT_REQUIREMENTS.md §12, §13, §15, §16. Rules: docs/FINANCIAL_MODEL.md §13.
-- A receipt is EVIDENCE. It never creates a money record by itself: only post_receipt (a person confirming)
-- creates an expense, and it does so through public.post_expense, so every Phase 2 money rule still applies.

-- ===================================================================== inbox states (spec §12)
-- queued: stored, waiting to be read.     processing: a device is reading it (10-minute lease).
-- extracted: read, all checks pass, ready to confirm.   needs_review: read, something is missing or doesn't add up.
-- possible_duplicate: looks like a receipt or expense already recorded.   failed: could not be read (still visible).
-- posted: confirmed into the ledger (the inbox view shows awaiting_approval / completed from the expense).
-- dismissed: set aside by a person, with a reason. Never deleted. received: reserved for email intake (Phase 6).
create type public.receipt_status as enum
  ('received', 'queued', 'processing', 'extracted', 'needs_review', 'possible_duplicate', 'failed', 'posted', 'dismissed');

create table public.receipts (
  id                uuid primary key default gen_random_uuid(),
  idempotency_key   uuid not null unique,
  source            text not null check (source in ('camera', 'upload', 'email')),
  source_ref        text unique check (length(source_ref) <= 300),  -- e.g. email Message-ID (Phase 6)
  status            public.receipt_status not null default 'queued',
  status_detail     text check (length(status_detail) <= 500),
  attempts          int not null default 0 check (attempts >= 0),
  lease_until       timestamptz,
  duplicate_cleared boolean not null default false,               -- a person said "not a duplicate"
  transaction_id    uuid unique references public.transactions,   -- the expense this receipt became (or was matched to)
  notes             text check (length(notes) <= 1000),
  created_by        uuid,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index receipts_open on public.receipts (status) where status not in ('posted', 'dismissed');

-- Stored evidence files. Photos are compressed on the phone before upload (ARCHITECTURE §5); original_sha256 is the
-- fingerprint of the file as captured, so the same photo or PDF can never be stored twice (exact duplicate rule).
create table public.receipt_files (
  id              uuid primary key default gen_random_uuid(),
  receipt_id      uuid not null references public.receipts,
  page_no         int not null check (page_no between 1 and 20),
  storage_path    text not null unique,
  mime            text not null check (mime in ('image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf')),
  bytes           bigint not null check (bytes > 0),
  sha256          text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  original_sha256 text not null check (original_sha256 ~ '^[0-9a-f]{64}$'),
  original_bytes  bigint check (original_bytes > 0),
  original_name   text check (length(original_name) <= 200),
  created_by      uuid,
  created_at      timestamptz not null default now(),
  unique (receipt_id, page_no)
);
create unique index receipt_files_original on public.receipt_files (original_sha256);

-- Every reading of a receipt is kept: OCR text, confidence, who/what produced it (spec §12 provenance).
-- fields: {merchant, date (YYYY-MM-DD), time, receipt_number, card_last4,
--          items: [{description, quantity, amount_cents, taxable}], subtotal_cents, tax_cents, tip_cents,
--          fees_cents, discount_cents, total_cents}   (all amounts integer cents, null when not found)
create table public.receipt_extractions (
  id          bigint generated always as identity primary key,
  receipt_id  uuid not null references public.receipts,
  tier        text not null check (tier in ('ocr', 'pdf_text', 'email_text', 'rules', 'ai', 'person')),
  engine      text not null check (length(engine) between 1 and 80),
  raw_text    text check (length(raw_text) <= 30000),
  confidence  int check (confidence between 0 and 100),
  fields      jsonb not null,
  issues      jsonb not null default '[]',
  created_by  uuid,
  created_at  timestamptz not null default now()
);
create index receipt_extractions_receipt on public.receipt_extractions (receipt_id, id desc);

-- Tier 2 rules: merchant name -> tidy name and category. 'manual' rules are set by a person and are never
-- overwritten by 'learned' rules (spec §15: inference never overrides explicit rules).
create table public.merchant_rules (
  id           bigint generated always as identity primary key,
  match_key    text not null unique check (match_key ~ '^[a-z0-9]{3,40}$'),
  display_name text not null check (length(trim(display_name)) between 1 and 120),
  category_id  bigint not null references public.categories,
  source       text not null check (source in ('manual', 'learned')),
  updated_by   uuid,
  updated_at   timestamptz not null default now()
);

select app.protect('public.receipts', null, true);
select app.protect('public.receipt_files', array[]::text[]);
select app.protect('public.receipt_extractions', array[]::text[]);
select app.protect('public.merchant_rules', null, true);

do $$
declare t text;
begin
  foreach t in array array['receipts', 'receipt_files', 'receipt_extractions', 'merchant_rules'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('create policy %I on public.%I for select to authenticated using (app.is_member())', t || '_read', t);
  end loop;
end $$;

-- ===================================================================== helpers
-- Comparable merchant key: lower case letters and digits only. "Chick-fil-A #1234" -> "chickfila1234".
create or replace function app.merchant_key(m text) returns text
  language sql immutable set search_path = '' as
$$ select nullif(left(regexp_replace(lower(coalesce(m, '')), '[^a-z0-9]', '', 'g'), 40), '') $$;

-- Two merchant names match when one key starts with the other (at least 4 characters).
create or replace function app.merchant_match(a text, b text) returns boolean
  language sql immutable set search_path = '' as
$$
  select case when app.merchant_key(a) is null or app.merchant_key(b) is null then null
              else least(length(app.merchant_key(a)), length(app.merchant_key(b))) >= 4
                   and (starts_with(app.merchant_key(a), app.merchant_key(b)) or starts_with(app.merchant_key(b), app.merchant_key(a)))
         end
$$;

create or replace function app.jcents(f jsonb, k text) returns bigint
  language sql immutable set search_path = '' as
$$ select case when jsonb_typeof(f -> k) = 'number' then (f ->> k)::numeric::bigint end $$;

-- Arithmetic and completeness checks on extracted fields (spec §12: validate arithmetic, flag discrepancies,
-- never invent amounts). Returns a list of {code, message}. The app shows the same checks (src/lib/receiptChecks.ts).
create or replace function public.receipt_issues(f jsonb) returns jsonb
  language plpgsql immutable set search_path = '' as
$$
declare
  out jsonb := '[]';
  items_sum bigint; n_items int; bad_items int;
  sub bigint := app.jcents(f, 'subtotal_cents');
  tax bigint := coalesce(app.jcents(f, 'tax_cents'), 0);
  tip bigint := coalesce(app.jcents(f, 'tip_cents'), 0);
  fees bigint := coalesce(app.jcents(f, 'fees_cents'), 0);
  disc bigint := coalesce(app.jcents(f, 'discount_cents'), 0);
  tot bigint := app.jcents(f, 'total_cents');
  d date;
begin
  if f is null or jsonb_typeof(f) <> 'object' then
    return '[{"code":"unreadable","message":"Nothing could be read from this receipt."}]';
  end if;
  if app.merchant_key(f ->> 'merchant') is null then
    out := out || '[{"code":"merchant_missing","message":"Store or merchant name is missing."}]';
  end if;
  begin
    d := nullif(f ->> 'date', '')::date;
  exception when others then
    d := null;
  end;
  if d is null then
    out := out || '[{"code":"date_missing","message":"Purchase date is missing."}]';
  elsif d > (now() at time zone 'America/New_York')::date + 1 then
    out := out || '[{"code":"date_future","message":"Purchase date is in the future."}]';
  end if;
  if tot is null then
    out := out || '[{"code":"total_missing","message":"Total is missing."}]';
  elsif tot <= 0 then
    out := out || '[{"code":"total_not_positive","message":"Total is zero or negative. Refunds are entered as corrections."}]';
  end if;

  if jsonb_typeof(f -> 'items') = 'array' then
    select count(*), coalesce(sum(app.jcents(x, 'amount_cents')), 0),
           count(*) filter (where app.jcents(x, 'amount_cents') is null)
      into n_items, items_sum, bad_items
      from jsonb_array_elements(f -> 'items') x;
    if bad_items > 0 then
      out := out || '[{"code":"item_amount_missing","message":"An item line has no price."}]';
    end if;
    if n_items > 0 and bad_items = 0 and sub is not null and items_sum <> sub then
      out := out || jsonb_build_array(jsonb_build_object('code', 'items_vs_subtotal',
               'message', format('Items add up to %s but the subtotal says %s.', to_char(items_sum / 100.0, 'FM999999990.00'),
                                 to_char(sub / 100.0, 'FM999999990.00'))));
    end if;
    if n_items > 0 and bad_items = 0 and sub is null and tot is not null and items_sum + tax + tip + fees - disc <> tot then
      out := out || jsonb_build_array(jsonb_build_object('code', 'items_vs_total',
               'message', format('Items plus tax, tip and fees come to %s but the total says %s.',
                                 to_char((items_sum + tax + tip + fees - disc) / 100.0, 'FM999999990.00'),
                                 to_char(tot / 100.0, 'FM999999990.00'))));
    end if;
  end if;
  if sub is not null and tot is not null and sub + tax + tip + fees - disc <> tot then
    out := out || jsonb_build_array(jsonb_build_object('code', 'subtotal_vs_total',
             'message', format('Subtotal plus tax, tip and fees comes to %s but the total says %s.',
                               to_char((sub + tax + tip + fees - disc) / 100.0, 'FM999999990.00'),
                               to_char(tot / 100.0, 'FM999999990.00'))));
  end if;
  if least(coalesce(sub, 0), tax, tip, fees, disc) < 0 then
    out := out || '[{"code":"negative_amount","message":"An amount on the receipt is negative."}]';
  end if;
  return out;
end
$$;

create or replace function app.latest_fields(p_receipt uuid) returns jsonb
  language sql stable security definer set search_path = '' as
$$ select fields from public.receipt_extractions where receipt_id = p_receipt order by id desc limit 1 $$;

-- The expense a receipt currently stands for: follows corrections (replacement chain) to the newest version.
create or replace function app.current_transaction(p_id uuid) returns uuid
  language plpgsql stable security definer set search_path = '' as
$$
declare cur uuid := p_id; nxt uuid; hops int := 0;
begin
  if p_id is null then return null; end if;
  loop
    select id into nxt from public.transactions where replaces_id = cur;
    exit when nxt is null or hops > 100;
    cur := nxt; hops := hops + 1;
  end loop;
  return cur;
end
$$;

-- Heuristic duplicates (spec §12): flagged, never discarded. Compares with other receipts and with expenses
-- already in the ledger (for example one Levi typed in by hand before photographing the receipt).
create or replace function public.receipt_duplicates(p_receipt uuid)
  returns table (kind text, id uuid, merchant text, txn_date date, total_cents bigint, reason text)
  language plpgsql stable security definer set search_path = '' as
$$
declare
  f jsonb; tot bigint; d date; m text; rn text;
begin
  perform app.require_member();
  f := app.latest_fields(p_receipt);
  tot := app.jcents(f, 'total_cents');
  if tot is null then return; end if;
  begin d := nullif(f ->> 'date', '')::date; exception when others then d := null; end;
  m := f ->> 'merchant';
  rn := nullif(regexp_replace(lower(coalesce(f ->> 'receipt_number', '')), '[^a-z0-9]', '', 'g'), '');

  return query
  select 'receipt'::text, r.id, o.fields ->> 'merchant',
         case when (o.fields ->> 'date') ~ '^\d{4}-\d{2}-\d{2}$' then (o.fields ->> 'date')::date end,
         app.jcents(o.fields, 'total_cents'),
         case when rn is not null and rn = nullif(regexp_replace(lower(coalesce(o.fields ->> 'receipt_number', '')), '[^a-z0-9]', '', 'g'), '')
              then 'same receipt number and total'
              else 'same total, date and store' end
    from public.receipts r
    cross join lateral (select e.fields from public.receipt_extractions e where e.receipt_id = r.id order by e.id desc limit 1) o
   where r.id <> p_receipt and r.status <> 'dismissed'
     and app.jcents(o.fields, 'total_cents') = tot
     and ((rn is not null and rn = nullif(regexp_replace(lower(coalesce(o.fields ->> 'receipt_number', '')), '[^a-z0-9]', '', 'g'), ''))
          or (d is not null and (o.fields ->> 'date') ~ '^\d{4}-\d{2}-\d{2}$'
              and abs((o.fields ->> 'date')::date - d) <= 1
              and coalesce(app.merchant_match(m, o.fields ->> 'merchant'), true)));

  return query
  select 'expense'::text, t.id, t.merchant, t.txn_date, t.total_cents, 'same total, date and store as an expense already entered'
    from public.transactions t
   where t.status = 'active' and d is not null
     and t.total_cents = tot and abs(t.txn_date - d) <= 3
     and coalesce(app.merchant_match(m, t.merchant), true)
     and not exists (select 1 from public.receipts r2               -- already has a receipt (listed above if it matches)
                      where r2.transaction_id is not null and app.current_transaction(r2.transaction_id) = t.id);
end
$$;

-- ===================================================================== capture
-- Called after the phone has uploaded the files to the private bucket. Checks each file really exists in storage,
-- belongs to the caller, and has the size and type claimed (spec §26: never trust client metadata).
-- p: {idempotency_key, source: camera|upload, notes?, files: [{path, sha256, original_sha256, original_bytes?, name?}]}
-- Returns {receipt_id} or, when a file was already stored, {duplicate_of} without creating anything.
create or replace function public.register_receipt(p jsonb) returns jsonb
  language plpgsql security definer set search_path = '' as
$$
declare
  v_key uuid := (p ->> 'idempotency_key')::uuid;
  v_id uuid; v_dup uuid; v_obj record; x jsonb; n int := 0;
begin
  perform app.require_member();
  if v_key is null then perform app.fail('idempotency_key is required'); end if;
  select id into v_id from public.receipts where idempotency_key = v_key;
  if v_id is not null then return jsonb_build_object('receipt_id', v_id); end if;   -- retry of the same capture

  if coalesce(p ->> 'source', '') not in ('camera', 'upload') then perform app.fail('source must be camera or upload'); end if;
  if jsonb_typeof(p -> 'files') <> 'array' or jsonb_array_length(p -> 'files') not between 1 and 20 then
    perform app.fail('a receipt needs 1 to 20 files');
  end if;
  select f.receipt_id into v_dup
    from public.receipt_files f
   where f.original_sha256 in (select e ->> 'original_sha256' from jsonb_array_elements(p -> 'files') e)
   limit 1;
  if v_dup is not null then return jsonb_build_object('duplicate_of', v_dup); end if;
  if (select count(distinct e ->> 'original_sha256') from jsonb_array_elements(p -> 'files') e) <> jsonb_array_length(p -> 'files') then
    perform app.fail('the same file was added twice');
  end if;

  insert into public.receipts (idempotency_key, source, notes, created_by)
  values (v_key, p ->> 'source', nullif(trim(p ->> 'notes'), ''), auth.uid())
  returning id into v_id;

  for x in select j from jsonb_array_elements(p -> 'files') j loop
    n := n + 1;
    select o.name, o.owner_id, (o.metadata ->> 'size')::bigint as size, o.metadata ->> 'mimetype' as mime
      into v_obj
      from storage.objects o
     where o.bucket_id = 'receipts' and o.name = x ->> 'path';
    if v_obj.name is null then perform app.fail('file not found in storage: upload it first'); end if;
    if v_obj.owner_id is distinct from auth.uid()::text then perform app.fail('file belongs to someone else'); end if;
    if split_part(x ->> 'path', '/', 2) <> v_key::text then perform app.fail('file path does not match this capture'); end if;
    insert into public.receipt_files (receipt_id, page_no, storage_path, mime, bytes, sha256, original_sha256, original_bytes,
                                      original_name, created_by)
    values (v_id, n, x ->> 'path', v_obj.mime, v_obj.size, x ->> 'sha256', x ->> 'original_sha256',
            (x ->> 'original_bytes')::bigint, left(x ->> 'name', 200), auth.uid());
  end loop;
  return jsonb_build_object('receipt_id', v_id);
end
$$;

-- Lets the phone skip uploading a file that is already stored.
create or replace function public.receipt_for_file(p_original_sha256 text) returns uuid
  language sql stable security definer set search_path = '' as
$$ select receipt_id from public.receipt_files where original_sha256 = p_original_sha256 and app.is_member() $$;

-- ===================================================================== reading (tier 1 OCR / tier 2 rules run on the phone)
-- Claim a receipt for reading. Only one device reads it at a time; a reading abandoned for 10 minutes can be retried.
-- After 3 failed attempts it stays 'failed' until a person retries it or enters it by hand.
create or replace function public.claim_receipt(p_receipt uuid) returns boolean
  language plpgsql security definer set search_path = '' as
$$
begin
  perform app.require_member();
  update public.receipts
     set status = 'processing', lease_until = now() + interval '10 minutes', attempts = attempts + 1
   where id = p_receipt
     and (status in ('queued', 'received') or (status = 'processing' and lease_until < now()))
     and attempts < 3;
  return found;
end
$$;

-- Store a reading and move the receipt to extracted / needs_review / possible_duplicate. Works whether or not the
-- receipt was claimed (a person can re-read or correct a receipt at any time before it is posted).
create or replace function public.save_extraction(p_receipt uuid, p_tier text, p_engine text, p_raw_text text,
                                                  p_confidence int, p_fields jsonb) returns jsonb
  language plpgsql security definer set search_path = '' as
$$
declare
  v_status public.receipt_status; v_cleared boolean; v_issues jsonb; v_new public.receipt_status; v_dups jsonb;
begin
  perform app.require_member();
  if p_tier = 'person' then perform app.fail('a person confirms by posting the receipt'); end if;
  select status, duplicate_cleared into v_status, v_cleared from public.receipts where id = p_receipt for update;
  if v_status is null then perform app.fail('receipt not found'); end if;
  if v_status in ('posted', 'dismissed') then perform app.fail('this receipt is already ' || v_status); end if;
  if jsonb_typeof(p_fields) <> 'object' then perform app.fail('fields must be an object'); end if;
  if exists (select 1 from jsonb_each(p_fields) e
              where e.key like '%\_cents' and jsonb_typeof(e.value) not in ('number', 'null')) then
    perform app.fail('amounts must be numbers of cents');
  end if;
  if exists (select 1 from jsonb_each(p_fields) e
              where e.key like '%\_cents' and jsonb_typeof(e.value) = 'number'
                and ((e.value)::numeric <> trunc((e.value)::numeric) or abs((e.value)::numeric) > 100000000)) then
    perform app.fail('amounts must be whole cents');
  end if;

  v_issues := public.receipt_issues(p_fields);
  insert into public.receipt_extractions (receipt_id, tier, engine, raw_text, confidence, fields, issues, created_by)
  values (p_receipt, p_tier, p_engine, p_raw_text, p_confidence, p_fields, v_issues, auth.uid());

  select coalesce(jsonb_agg(to_jsonb(d)), '[]') into v_dups from public.receipt_duplicates(p_receipt) d;
  v_new := case when jsonb_array_length(v_dups) > 0 and not v_cleared then 'possible_duplicate'
                when jsonb_array_length(v_issues) > 0 then 'needs_review'
                else 'extracted' end;
  perform app.set_reason('read by ' || p_tier || ' (' || p_engine || ')');
  update public.receipts set status = v_new, lease_until = null, status_detail = null where id = p_receipt;
  return jsonb_build_object('status', v_new, 'issues', v_issues, 'duplicates', v_dups);
end
$$;

create or replace function public.fail_receipt(p_receipt uuid, p_detail text) returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  perform app.require_member();
  perform app.set_reason('reading failed');
  update public.receipts set status = 'failed', lease_until = null, status_detail = left(coalesce(p_detail, 'could not be read'), 500)
   where id = p_receipt and status not in ('posted', 'dismissed');
  if not found then perform app.fail('receipt not found or already finished'); end if;
end
$$;

-- A person asks for another automatic reading (resets the attempt counter).
create or replace function public.retry_receipt(p_receipt uuid) returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  perform app.require_member();
  perform app.set_reason('retry requested');
  update public.receipts set status = 'queued', attempts = 0, lease_until = null, status_detail = null
   where id = p_receipt and status not in ('posted', 'dismissed');
  if not found then perform app.fail('receipt not found or already finished'); end if;
end
$$;

-- "Not a duplicate": keep it and stop flagging.
create or replace function public.clear_duplicate(p_receipt uuid) returns void
  language plpgsql security definer set search_path = '' as
$$
declare f jsonb;
begin
  perform app.require_member();
  f := app.latest_fields(p_receipt);
  perform app.set_reason('marked not a duplicate');
  update public.receipts
     set duplicate_cleared = true,
         status = case when status = 'possible_duplicate'
                       then case when jsonb_array_length(public.receipt_issues(f)) > 0 then 'needs_review' else 'extracted' end::public.receipt_status
                       else status end
   where id = p_receipt and status not in ('posted', 'dismissed');
  if not found then perform app.fail('receipt not found or already finished'); end if;
end
$$;

-- Set aside (duplicate, not a receipt, photo by mistake). Nothing is deleted; it can be restored.
create or replace function public.dismiss_receipt(p_receipt uuid, p_reason text) returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  perform app.require_member();
  if nullif(trim(p_reason), '') is null then perform app.fail('a reason is required'); end if;
  perform app.set_reason(p_reason);
  update public.receipts set status = 'dismissed', status_detail = left(p_reason, 500), lease_until = null
   where id = p_receipt and status <> 'posted';
  if not found then perform app.fail('receipt not found, or already posted (correct or void the expense instead)'); end if;
end
$$;

create or replace function public.restore_receipt(p_receipt uuid) returns void
  language plpgsql security definer set search_path = '' as
$$
declare f jsonb;
begin
  perform app.require_member();
  f := app.latest_fields(p_receipt);
  perform app.set_reason('restored');
  update public.receipts
     set status = case when f is null then 'queued'
                       when jsonb_array_length(public.receipt_issues(f)) > 0 then 'needs_review'
                       else 'extracted' end::public.receipt_status,
         status_detail = null, attempts = 0
   where id = p_receipt and status = 'dismissed';
  if not found then perform app.fail('only a dismissed receipt can be restored'); end if;
end
$$;

-- ===================================================================== confirming
-- A person confirms the receipt: the expense is posted through post_expense (all money rules apply) and linked,
-- in one atomic step. p_expense is exactly what post_expense takes. The final total may differ from the receipt
-- (for example a tip added on the signed slip); the receipt's reading is kept unchanged as evidence.
create or replace function public.post_receipt(p_receipt uuid, p_expense jsonb) returns uuid
  language plpgsql security definer set search_path = '' as
$$
declare
  r record; v_txn uuid; v_key text; v_cat bigint; v_name text;
begin
  perform app.require_member();
  select * into r from public.receipts where id = p_receipt for update;
  if r.id is null then perform app.fail('receipt not found'); end if;
  if r.status = 'posted' then
    -- Same confirmation sent twice (e.g. a retry after a dropped connection) returns the same expense.
    if r.transaction_id = (select id from public.transactions where idempotency_key = (p_expense ->> 'idempotency_key')::uuid) then
      return r.transaction_id;
    end if;
    perform app.fail('this receipt is already posted');
  end if;
  if r.status = 'dismissed' then perform app.fail('this receipt was set aside; restore it first'); end if;
  if r.status = 'possible_duplicate' then perform app.fail('check the possible duplicate first'); end if;
  if p_expense ? 'replaces_id' then perform app.fail('corrections are made on the expense, not the receipt'); end if;

  v_txn := public.post_expense(p_expense);
  perform app.set_reason('receipt confirmed');
  update public.receipts set status = 'posted', transaction_id = v_txn, lease_until = null, status_detail = null
   where id = p_receipt;

  -- Tier 2 learning: remember merchant -> category from what the person confirmed, unless a person set a rule.
  v_key := app.merchant_key(p_expense ->> 'merchant');
  if v_key is not null and length(v_key) >= 3 then
    select l.category_id into v_cat from public.allocation_lines l where l.transaction_id = v_txn
     order by abs(l.amount_cents) desc, l.line_no limit 1;
    v_name := trim(p_expense ->> 'merchant');
    insert into public.merchant_rules (match_key, display_name, category_id, source, updated_by)
    values (v_key, left(v_name, 120), v_cat, 'learned', auth.uid())
    on conflict (match_key) do update
       set display_name = excluded.display_name, category_id = excluded.category_id, updated_by = excluded.updated_by
     where public.merchant_rules.source = 'learned';
  end if;
  return v_txn;
end
$$;

-- Attach a receipt to an expense that is already in the ledger (typed in by hand earlier). Nothing new is posted.
create or replace function public.link_receipt(p_receipt uuid, p_transaction uuid) returns void
  language plpgsql security definer set search_path = '' as
$$
declare v_txn uuid := app.current_transaction(p_transaction);
begin
  perform app.require_member();
  if not exists (select 1 from public.transactions where id = v_txn and status = 'active') then
    perform app.fail('expense not found or void');
  end if;
  if exists (select 1 from public.receipts where transaction_id = v_txn) then
    perform app.fail('that expense already has a receipt');
  end if;
  perform app.set_reason('receipt matched to an existing expense');
  update public.receipts set status = 'posted', transaction_id = v_txn, lease_until = null, status_detail = null
   where id = p_receipt and status not in ('posted', 'dismissed');
  if not found then perform app.fail('receipt not found or already finished'); end if;
end
$$;

-- ===================================================================== merchant rules (tier 2)
create or replace function public.set_merchant_rule(p_merchant text, p_display_name text, p_category bigint) returns void
  language plpgsql security definer set search_path = '' as
$$
declare v_key text := app.merchant_key(p_merchant);
begin
  perform app.require_member();
  if v_key is null or length(v_key) < 3 then perform app.fail('merchant name is too short'); end if;
  if not exists (select 1 from public.categories where id = p_category and active) then perform app.fail('category not found'); end if;
  insert into public.merchant_rules (match_key, display_name, category_id, source, updated_by)
  values (v_key, trim(coalesce(nullif(trim(p_display_name), ''), p_merchant)), p_category, 'manual', auth.uid())
  on conflict (match_key) do update
     set display_name = excluded.display_name, category_id = excluded.category_id, source = 'manual', updated_by = excluded.updated_by;
end
$$;

-- ===================================================================== inbox view
create view public.receipt_inbox with (security_invoker = true) as
select r.id, r.source, r.status, r.status_detail, r.attempts, r.duplicate_cleared, r.notes, r.created_by, r.created_at,
       r.updated_at,
       case when r.status <> 'posted' then r.status::text
            when t.status = 'void' then 'void'
            when t.approval = 'pending' then 'awaiting_approval'
            when t.approval = 'rejected' then 'rejected'
            else 'completed' end as state,
       ct.id as transaction_id, t.approval, t.total_cents as posted_total_cents, t.txn_date as posted_date,
       coalesce(t.merchant, x.fields ->> 'merchant') as merchant,
       x.fields, x.issues, x.tier, x.engine, x.confidence,
       (select count(*) from public.receipt_files f where f.receipt_id = r.id)::int as file_count
  from public.receipts r
  left join lateral (select app.current_transaction(r.transaction_id) as id) ct on true
  left join public.transactions t on t.id = ct.id
  left join lateral (select e.fields, e.issues, e.tier, e.engine, e.confidence from public.receipt_extractions e
                      where e.receipt_id = r.id order by e.id desc limit 1) x on true;
grant select on public.receipt_inbox to authenticated;

-- ===================================================================== storage capacity (spec §13: warn at 70/85/95%)
create or replace function public.receipt_storage_usage()
  returns table (used_bytes bigint, quota_bytes bigint, used_percent int, warning_level int)
  language sql stable security definer set search_path = '' as
$$
  with u as (select coalesce(sum((o.metadata ->> 'size')::bigint), 0)::bigint b from storage.objects o where o.bucket_id = 'receipts')
  select u.b, 1073741824::bigint, (u.b * 100 / 1073741824)::int,
         case when u.b * 100 >= 95::bigint * 1073741824 then 95 when u.b * 100 >= 85::bigint * 1073741824 then 85
              when u.b * 100 >= 70::bigint * 1073741824 then 70 else 0 end
    from u
   where app.is_member()
$$;

-- ===================================================================== grants: signed-in users call functions; each checks the role itself
do $$
declare f text;
begin
  foreach f in array array[
    'public.receipt_issues(jsonb)', 'public.receipt_duplicates(uuid)', 'public.register_receipt(jsonb)',
    'public.receipt_for_file(text)', 'public.claim_receipt(uuid)',
    'public.save_extraction(uuid, text, text, text, int, jsonb)', 'public.fail_receipt(uuid, text)',
    'public.retry_receipt(uuid)', 'public.clear_duplicate(uuid)', 'public.dismiss_receipt(uuid, text)',
    'public.restore_receipt(uuid)', 'public.post_receipt(uuid, jsonb)', 'public.link_receipt(uuid, uuid)',
    'public.set_merchant_rule(text, text, bigint)', 'public.receipt_storage_usage()'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
revoke all on function app.merchant_key(text), app.merchant_match(text, text), app.jcents(jsonb, text),
                       app.latest_fields(uuid), app.current_transaction(uuid) from public;
grant execute on function app.merchant_key(text), app.merchant_match(text, text), app.jcents(jsonb, text),
                          app.latest_fields(uuid), app.current_transaction(uuid) to authenticated;

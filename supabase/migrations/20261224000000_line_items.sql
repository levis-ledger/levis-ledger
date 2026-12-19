-- Item allocations: when a receipt is split "by item", remember which receipt items went to each line, so parents can
-- check in the approval queue that each item was given to the right person (Jeff, 2026-12-19, D-014).
-- Display-only: the items never change any amount, balance, approval or budget rule. Lines still carry the amounts.
-- Additive: one nullable column, one helper, and post_expense re-created with exactly one change (it stores the
-- optional "items" list of each line). Existing rows are untouched (items stays null).

alter table public.allocation_lines
  add column items jsonb check (items is null or (jsonb_typeof(items) = 'array' and jsonb_array_length(items) between 1 and 200));

comment on column public.allocation_lines.items is
  'Receipt items assigned to this line: [{description, amount_cents, quantity?}]. Display only; amounts come from amount_cents.';

-- Keeps only well-formed items (text description up to 120 characters, whole-cent price) and caps the list at 200.
-- Anything else in the list is dropped rather than refusing the expense: it is a convenience record, not money.
create or replace function app.clean_line_items(p jsonb) returns jsonb
  language sql immutable set search_path = '' as
$$
  select case when jsonb_typeof(p) <> 'array' then null else (
    select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
             'description', left(trim(i ->> 'description'), 120),
             'amount_cents', (i ->> 'amount_cents')::bigint,
             'quantity', case when jsonb_typeof(i -> 'quantity') = 'number' then (i ->> 'quantity')::numeric end))
           order by n)
      from jsonb_array_elements(p) with ordinality e(i, n)
     where n <= 200
       and jsonb_typeof(i) = 'object'
       and nullif(trim(i ->> 'description'), '') is not null
       and jsonb_typeof(i -> 'amount_cents') = 'number'
       and (i ->> 'amount_cents') ~ '^-?[0-9]{1,12}$')
  end
$$;
revoke all on function app.clean_line_items(jsonb) from public;

create or replace function public.post_expense(p jsonb) returns uuid
  language plpgsql security definer set search_path = '' as
$$
declare
  v_id uuid; v_key uuid := (p ->> 'idempotency_key')::uuid;
  v_total bigint := (p ->> 'total_cents')::bigint;
  v_acct bigint; v_kind public.payment_kind; v_payer text;
  v_sum bigint; v_n int; v_needs boolean; v_scope text; v_approval public.approval_status;
  v_old uuid := (p ->> 'replaces_id')::uuid;
  r record;
begin
  perform app.require_member();
  if v_key is null then perform app.fail('idempotency_key is required'); end if;
  select id into v_id from public.transactions where idempotency_key = v_key;
  if v_id is not null then return v_id; end if;          -- same submission again: no duplicate

  if v_total is null or v_total = 0 then perform app.fail('total must be a non-zero number of cents'); end if;
  if nullif(p ->> 'txn_date', '') is null then perform app.fail('date is required'); end if;

  select m.account_id, a.kind into v_acct, v_kind
    from public.payment_methods m join public.payment_accounts a on a.id = m.account_id
   where m.id = (p ->> 'payment_method_id')::bigint and m.active and a.active;
  if v_acct is null then perform app.fail('payment method not found or inactive'); end if;
  v_payer := case when v_kind = 'parent_credit' then 'parents' else 'levi' end;

  if jsonb_typeof(p -> 'lines') <> 'array' or jsonb_array_length(p -> 'lines') = 0 then
    perform app.fail('at least one allocation line is required');
  end if;
  select sum((x ->> 'amount_cents')::bigint), count(*) into v_sum, v_n from jsonb_array_elements(p -> 'lines') x;
  if v_sum is distinct from v_total then
    perform app.fail(format('allocation lines add up to %s cents but the total is %s cents', v_sum, v_total));
  end if;
  if exists (select 1 from jsonb_array_elements(p -> 'lines') x
              where (x ->> 'amount_cents')::bigint is null or (x ->> 'amount_cents')::bigint = 0
                 or sign((x ->> 'amount_cents')::bigint) <> sign(v_total)) then
    perform app.fail('every line must be non-zero and have the same sign as the total (refund lines are negative)');
  end if;

  -- Replacement (correction): void the old record in the same atomic step.
  if v_old is not null then
    if nullif(trim(p ->> 'reason'), '') is null then perform app.fail('a reason is required for a correction'); end if;
    perform app.set_reason(p ->> 'reason');
    update public.transactions
       set status = 'void', void_reason = 'replaced: ' || (p ->> 'reason'), voided_by = auth.uid(), voided_at = now()
     where id = v_old and status = 'active';
    if not found then perform app.fail('the record being corrected is not active'); end if;
  end if;

  select approval_scope into v_scope from public.family_settings;
  v_needs := v_scope = 'all_expenses' or v_payer = 'parents'
             or exists (select 1 from jsonb_array_elements(p -> 'lines') x where x ->> 'bearer' = 'parents');
  v_approval := case when not v_needs then 'not_required'
                     when app.is_parent() then 'approved'      -- a parent entering it is that parent's approval
                     else 'pending' end;

  insert into public.transactions (idempotency_key, txn_date, merchant, description, payment_method_id, account_id, payer,
                                   total_cents, notes, replaces_id, approval, approved_by, approved_at, created_by)
  values (v_key, (p ->> 'txn_date')::date, trim(p ->> 'merchant'), p ->> 'description', (p ->> 'payment_method_id')::bigint,
          v_acct, v_payer, v_total, p ->> 'notes', v_old, v_approval,
          case when v_approval = 'approved' then auth.uid() end,
          case when v_approval = 'approved' then now() end, auth.uid())
  returning id into v_id;

  for r in select x, n from jsonb_array_elements(p -> 'lines') with ordinality e(x, n) loop
    if (r.x ->> 'category_id') is null
       or not exists (select 1 from public.categories c where c.id = (r.x ->> 'category_id')::bigint and c.active) then
      perform app.fail('each line needs an active category');
    end if;
    if (r.x ->> 'fund_id') is not null
       and not exists (select 1 from public.funds f where f.id = (r.x ->> 'fund_id')::bigint and f.status = 'open') then
      perform app.fail('fund not found or closed');
    end if;
    insert into public.allocation_lines (transaction_id, line_no, description, amount_cents, bearer, friend_id, category_id, fund_id, items)
    values (v_id, r.n, r.x ->> 'description', (r.x ->> 'amount_cents')::bigint, (r.x ->> 'bearer')::public.bearer,
            (r.x ->> 'friend_id')::bigint, (r.x ->> 'category_id')::bigint, (r.x ->> 'fund_id')::bigint,
            app.clean_line_items(r.x -> 'items'));
  end loop;

  -- A fund can never go below zero: spend beyond the reserve must be put on another line (spec §11).
  if exists (select 1 from public.allocation_lines l where l.transaction_id = v_id and l.fund_id is not null
              and app.fund_balance(l.fund_id) < 0) then
    perform app.fail('this purchase is more than the fund holds; put the excess on a separate line');
  end if;
  return v_id;
end
$$;

-- Phase 7 fix: four settings functions updated the single family_settings row without a WHERE clause. Supabase runs
-- API requests with the pg_safeupdate extension, which refuses such updates ("UPDATE requires a WHERE clause"), so
-- these failed when called from the app (database tests run without that extension and missed it).
-- Same signatures, same permissions, same rules; only "where id" is added. No data changes.

create or replace function public.renew_parental_access() returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  if not app.is_levi() then
    raise exception 'only Levi can renew parental access' using errcode = '42501';
  end if;
  perform set_config('app.change_reason', 'Levi renewed parental access', true);
  update public.family_settings
     set parental_access_renewed_at = now(), parental_access_renewed_by = auth.uid()
   where id;
end
$$;

create or replace function public.set_approval_scope(p_scope text) returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  perform app.require_parent();
  update public.family_settings set approval_scope = p_scope where id;
end
$$;

create or replace function public.set_finance_options(p_investments_count boolean, p_account_balances boolean) returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  perform app.require_member();
  update public.family_settings
     set investments_count_toward_target = coalesce(p_investments_count, investments_count_toward_target),
         account_balances_enabled = coalesce(p_account_balances, account_balances_enabled)
   where id;
end
$$;

create or replace function public.set_reminder_options(p_dow int, p_month_end_days int) returns void
  language plpgsql security definer set search_path = '' as
$$
begin
  perform app.require_levi();
  perform app.set_reason('reminder options');
  update public.family_settings set levi_reminder_dow = p_dow, month_end_reminder_days = p_month_end_days where id;
end
$$;

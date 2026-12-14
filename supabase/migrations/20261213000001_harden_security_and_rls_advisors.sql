-- SiteTrac Security & Performance Advisor Hardening
-- Resolves Supabase linter warnings:
--   1. 0028_anon_security_definer_function_executable
--   2. 0029_authenticated_security_definer_function_executable
--   3. 0003_auth_rls_initplan (6 tables)

-- 1. Lock down auth.users trigger function: neither PUBLIC, anon, nor authenticated should execute it directly.
revoke all on function public.handle_new_user_quota() from public, anon, authenticated;

-- 2. Switch get_my_ai_quota() to SECURITY INVOKER (authenticated already has SELECT + owner RLS on user_quotas & ai_usage_logs)
--    and revoke PUBLIC/anon execute so only authenticated sessions can call it.
create or replace function public.get_my_ai_quota()
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_plan text := 'free';
  v_monthly_limit int := 300;
  v_per_min_limit int := 12;
  v_monthly_used int := 0;
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;

  select plan, monthly_ai_limit, per_minute_ai_limit
    into v_plan, v_monthly_limit, v_per_min_limit
  from public.user_quotas
  where user_id = v_uid;

  if not found then
    v_plan := 'free';
    v_monthly_limit := 300;
    v_per_min_limit := 12;
  end if;

  select count(*)::int
    into v_monthly_used
  from public.ai_usage_logs
  where user_id = v_uid
    and blocked = false
    and created_at >= date_trunc('month', now());

  return jsonb_build_object(
    'plan', v_plan,
    'monthlyLimit', v_monthly_limit,
    'monthlyUsed', v_monthly_used,
    'perMinuteLimit', v_per_min_limit
  );
end;
$$;

revoke all on function public.get_my_ai_quota() from public, anon;
grant execute on function public.get_my_ai_quota() to authenticated;

-- 3. Cache auth.uid() once per statement via (select auth.uid()) in all 6 RLS policies (fixes auth_rls_initplan).
drop policy if exists "site_trips_owner_all" on public.site_trips;
create policy "site_trips_owner_all" on public.site_trips
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "bookings_owner_all" on public.bookings;
create policy "bookings_owner_all" on public.bookings
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "expenses_owner_all" on public.expenses;
create policy "expenses_owner_all" on public.expenses
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "documents_owner_all" on public.documents;
create policy "documents_owner_all" on public.documents
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "user_quotas_owner_select" on public.user_quotas;
create policy "user_quotas_owner_select" on public.user_quotas
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "ai_usage_logs_owner_select" on public.ai_usage_logs;
create policy "ai_usage_logs_owner_select" on public.ai_usage_logs
  for select to authenticated
  using ((select auth.uid()) = user_id);

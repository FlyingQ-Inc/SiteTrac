-- Grant explicit table & sequence privileges to authenticated and service_role
-- (Row-Level Security policies from 20261203000001 remain strictly enforced for authenticated users)

grant usage on schema public to authenticated, service_role;

grant select, insert, update, delete on table public.site_trips to authenticated;
grant select, insert, update, delete on table public.bookings to authenticated;
grant select, insert, update, delete on table public.expenses to authenticated;
grant select, insert, update, delete on table public.documents to authenticated;

grant select on table public.user_quotas to authenticated;
grant select on table public.ai_usage_logs to authenticated;

grant all on table public.site_trips to service_role;
grant all on table public.bookings to service_role;
grant all on table public.expenses to service_role;
grant all on table public.documents to service_role;
grant all on table public.user_quotas to service_role;
grant all on table public.ai_usage_logs to service_role;
grant usage, select on all sequences in schema public to service_role;

-- Backfill default quota rows for any users created before or outside the trigger
insert into public.user_quotas (user_id)
select id from auth.users
on conflict (user_id) do nothing;

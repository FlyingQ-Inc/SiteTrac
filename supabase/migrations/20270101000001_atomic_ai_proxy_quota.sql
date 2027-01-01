-- Atomic per-user quota reservation for interactive ai-proxy calls (fixes TOCTOU race
-- and caps blocked-request spam under the same advisory lock as reserve_inbound_ai).

create or replace function public.reserve_ai_proxy_quota(
  p_user_id uuid,
  p_task text,
  p_model text,
  p_input_bytes int,
  p_blocked boolean default false
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  quota public.user_quotas;
  now_utc timestamptz := statement_timestamp();
  per_min_limit int;
  month_limit int;
  minute_total int;
  minute_allowed int;
  month_allowed int;
  usage_id bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended('ai_quota:' || p_user_id::text, 0));
  select * into quota from public.user_quotas where user_id = p_user_id;

  per_min_limit := coalesce(quota.per_minute_ai_limit, 12);
  month_limit := coalesce(quota.monthly_ai_limit, 300);

  -- Cap total requests per minute (including blocked) to prevent DB log flooding.
  select count(*) into minute_total
  from public.ai_usage_logs
  where user_id = p_user_id
    and created_at >= now_utc - interval '1 minute';

  if minute_total >= (per_min_limit * 2) then
    return jsonb_build_object(
      'allowed', false,
      'reason', 'rate_limit',
      'per_minute_limit', per_min_limit,
      'monthly_limit', month_limit
    );
  end if;

  if p_blocked then
    insert into public.ai_usage_logs (user_id, task, model, input_bytes, output_tokens, blocked)
    values (p_user_id, p_task, p_model, p_input_bytes, 0, true)
    returning id into usage_id;
    return jsonb_build_object(
      'allowed', true,
      'usage_id', usage_id,
      'per_minute_limit', per_min_limit,
      'monthly_limit', month_limit
    );
  end if;

  select count(*) into minute_allowed
  from public.ai_usage_logs
  where user_id = p_user_id
    and not blocked
    and created_at >= now_utc - interval '1 minute';

  if minute_allowed >= per_min_limit then
    return jsonb_build_object(
      'allowed', false,
      'reason', 'rate_limit',
      'per_minute_limit', per_min_limit,
      'monthly_limit', month_limit
    );
  end if;

  select count(*) into month_allowed
  from public.ai_usage_logs
  where user_id = p_user_id
    and not blocked
    and created_at >= (date_trunc('month', now_utc at time zone 'UTC') at time zone 'UTC');

  if month_allowed >= month_limit then
    return jsonb_build_object(
      'allowed', false,
      'reason', 'monthly_quota',
      'monthly_used', month_allowed,
      'monthly_limit', month_limit,
      'per_minute_limit', per_min_limit
    );
  end if;

  insert into public.ai_usage_logs (user_id, task, model, input_bytes, output_tokens, blocked)
  values (p_user_id, p_task, p_model, p_input_bytes, 0, false)
  returning id into usage_id;

  return jsonb_build_object(
    'allowed', true,
    'usage_id', usage_id,
    'monthly_used', month_allowed + 1,
    'monthly_limit', month_limit,
    'per_minute_limit', per_min_limit
  );
end;
$$;

revoke all on function public.reserve_ai_proxy_quota(uuid, text, text, int, boolean)
  from public, anon, authenticated;
grant execute on function public.reserve_ai_proxy_quota(uuid, text, text, int, boolean)
  to service_role;

-- Keep app_releases metadata aligned with v1.3.2 (versionCode 8)
insert into public.app_releases (platform, latest_version, latest_version_code, min_required_version_code, release_notes, download_url)
values
  (
    'android',
    '1.3.2',
    8,
    1,
    'Beta rescue & polish: offline receipt capture + tap-to-zoom, direct Capture sheet, 1-screen onboarding, Home confirmation copy, safe Export Report flow, Light Mode contrast fix, and fixed @flyingqmail.com forwarding & refund math.',
    'https://play.google.com/store/apps/details?id=com.flyingq.sitetrac.app'
  ),
  (
    'web',
    '1.3.2',
    8,
    1,
    'Beta rescue & polish: offline receipt capture + tap-to-zoom, direct Capture sheet, 1-screen onboarding, Home confirmation copy, safe Export Report flow, Light Mode contrast fix, and fixed @flyingqmail.com forwarding & refund math.',
    'https://flyingq-inc.github.io/SiteTrac/'
  )
on conflict (platform) do update set
  latest_version = excluded.latest_version,
  latest_version_code = excluded.latest_version_code,
  release_notes = excluded.release_notes,
  download_url = excluded.download_url,
  updated_at = now();

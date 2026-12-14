create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

create table public.user_inbound_aliases (
  user_id uuid primary key references auth.users(id) on delete cascade,
  token text not null unique check (token ~ '^r_[0-9a-f]{24}$'),
  enabled boolean not null default true,
  allowed_senders text[] not null default '{}',
  gmail_confirm_code text,
  gmail_confirm_url text,
  gmail_confirm_received_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.inbound_email_events (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  from_domain text,
  subject_preview text,
  status text not null,
  expense_id text,
  booking_id text,
  detail text,
  created_at timestamptz not null default now()
);

create index inbound_email_events_user_created_idx
  on public.inbound_email_events (user_id, created_at desc);
-- For completed deliveries, detail is a digest used only for idempotency.
create unique index inbound_email_events_delivery_idx
  on public.inbound_email_events (user_id, detail)
  where status in ('imported', 'ignored');

create table public.app_releases (
  platform text primary key check (platform in ('web', 'android')),
  latest_version text not null,
  latest_version_code int not null,
  min_required_version_code int not null default 1,
  release_notes text not null default '',
  download_url text,
  updated_at timestamptz not null default now()
);

alter table public.user_inbound_aliases enable row level security;
alter table public.inbound_email_events enable row level security;
alter table public.app_releases enable row level security;

create policy inbound_alias_owner_select on public.user_inbound_aliases
  for select to authenticated using ((select auth.uid()) = user_id);
create policy inbound_alias_owner_insert on public.user_inbound_aliases
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy inbound_alias_owner_update on public.user_inbound_aliases
  for update to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy inbound_email_events_owner_select on public.inbound_email_events
  for select to authenticated using ((select auth.uid()) = user_id);

create policy app_releases_public_select on public.app_releases
  for select to anon, authenticated using (true);

revoke all on public.user_inbound_aliases, public.inbound_email_events, public.app_releases
  from public, anon, authenticated;
revoke all on sequence public.inbound_email_events_id_seq from public, anon, authenticated;
grant select, insert, update on public.user_inbound_aliases to authenticated;
grant select on public.inbound_email_events to authenticated;
grant select on public.app_releases to anon, authenticated;
grant all on public.user_inbound_aliases, public.inbound_email_events, public.app_releases to service_role;
grant usage, select on all sequences in schema public to service_role;
grant select on public.site_trips, public.user_quotas to service_role;
grant select, insert, update on public.ai_usage_logs to service_role;
grant insert on public.documents, public.bookings, public.expenses to service_role;

insert into public.app_releases (platform, latest_version, latest_version_code, min_required_version_code, release_notes, download_url)
values
  ('web', '1.3.0', 6, 1, 'Zero-OAuth receipt forwarding, onboarding tour, show password, and update notifications', 'https://flyingq-inc.github.io/SiteTrac/'),
  ('android', '1.3.0', 6, 1, 'Zero-OAuth receipt forwarding, onboarding tour, show password, and update notifications', 'https://play.google.com/store/apps/details?id=com.flyingq.sitetrac.app')
on conflict (platform) do update set
  latest_version = excluded.latest_version,
  latest_version_code = excluded.latest_version_code,
  min_required_version_code = excluded.min_required_version_code,
  release_notes = excluded.release_notes,
  download_url = excluded.download_url,
  updated_at = now();

alter table public.expenses
  add column if not exists review_kind text,
  add column if not exists match_confidence numeric(4,2),
  add column if not exists match_reasons jsonb,
  add column if not exists match_candidates jsonb,
  add column if not exists assigned_by text,
  add column if not exists submitted_at timestamptz;
alter table public.site_trips add column if not exists last_exported_at timestamptz;

-- Only the database can choose an alias_row. An authenticated user cannot claim a retired token.
create function public.prepare_inbound_alias()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    new.token := 'r_' || encode(extensions.gen_random_bytes(12), 'hex');
  elsif new.token is distinct from old.token then
    new.token := 'r_' || encode(extensions.gen_random_bytes(12), 'hex');
    new.gmail_confirm_code := null;
    new.gmail_confirm_url := null;
    new.gmail_confirm_received_at := null;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

create trigger prepare_inbound_alias
before insert or update on public.user_inbound_aliases
for each row execute function public.prepare_inbound_alias();

create function public.get_or_create_my_inbound_alias()
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  owner_id uuid := (select auth.uid());
  alias_row public.user_inbound_aliases;
begin
  if owner_id is null then raise insufficient_privilege; end if;
  insert into public.user_inbound_aliases (user_id) values (owner_id)
    on conflict (user_id) do nothing;
  select * into strict alias_row from public.user_inbound_aliases where user_id = owner_id;
  return jsonb_build_object(
    'token', alias_row.token,
    'address', alias_row.token || '@in.flyingqforge.com',
    'enabled', alias_row.enabled,
    'allowedSenders', alias_row.allowed_senders,
    'gmailConfirmCode', alias_row.gmail_confirm_code,
    'gmailConfirmUrl', alias_row.gmail_confirm_url,
    'gmailConfirmReceivedAt', alias_row.gmail_confirm_received_at
  );
end;
$$;

create function public.rotate_my_inbound_alias()
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
begin
  if (select auth.uid()) is null then raise insufficient_privilege; end if;
  -- The trigger replaces the marker with a new token and clears confirmation data.
  update public.user_inbound_aliases set token = '' where user_id = (select auth.uid());
  return public.get_or_create_my_inbound_alias();
end;
$$;

revoke all on function public.prepare_inbound_alias() from public, anon, authenticated;
revoke all on function public.get_or_create_my_inbound_alias(), public.rotate_my_inbound_alias()
  from public, anon, authenticated, service_role;
grant execute on function public.get_or_create_my_inbound_alias(), public.rotate_my_inbound_alias() to authenticated;

-- Serialize inbound quota checks per account and reserve a charge before calling Gemini.
create function public.reserve_inbound_ai(p_user_id uuid, p_model text, p_input_bytes int)
returns bigint
language plpgsql
security invoker
set search_path = public
as $$
declare
  quota public.user_quotas;
  now_utc timestamptz := statement_timestamp();
  usage_id bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended('inbound:' || p_user_id::text, 0));
  select * into quota from public.user_quotas where user_id = p_user_id;
  if (select count(*) from public.ai_usage_logs
      where user_id = p_user_id and not blocked and created_at >= now_utc - interval '1 minute')
        >= coalesce(quota.per_minute_ai_limit, 12)
     or (select count(*) from public.ai_usage_logs
      where user_id = p_user_id and not blocked
        and created_at >= (date_trunc('month', now_utc at time zone 'UTC') at time zone 'UTC'))
        >= coalesce(quota.monthly_ai_limit, 300) then
    return null;
  end if;
  insert into public.ai_usage_logs (user_id, task, model, input_bytes)
    values (p_user_id, 'inbound_email', p_model, p_input_bytes)
    returning id into usage_id;
  return usage_id;
end;
$$;

-- Commit records and the deduplication event together, after blobs are in private storage.
create function public.finish_inbound_email(
  p_user_id uuid, p_token text, p_digest text, p_domain text, p_subject text,
  p_expense jsonb, p_booking jsonb, p_documents jsonb
)
returns text
language plpgsql
security invoker
set search_path = public
as $$
declare
  expense_id text := p_expense->>'id';
  booking_id text := p_booking->>'id';
begin
  perform pg_advisory_xact_lock(hashtextextended('inbound:' || p_user_id::text, 0));
  perform 1 from public.user_inbound_aliases
    where user_id = p_user_id and token = p_token and enabled for share;
  if not found then return 'invalid_recipient'; end if;

  if exists (select 1 from public.inbound_email_events
      where user_id = p_user_id and detail = p_digest and status in ('imported', 'ignored')) then
    return 'duplicate';
  end if;

  insert into public.documents (user_id, id, site_trip_id, kind, filename, mime_type, sha256, size_bytes, created_at, updated_at)
    select p_user_id, d.id, d.site_trip_id, d.kind, d.filename, d.mime_type, d.sha256, d.size_bytes, now(), now()
    from jsonb_populate_recordset(null::public.documents, p_documents) d;

  if p_booking is not null then
    insert into public.bookings (user_id, id, site_trip_id, type, status, confirmation_code, vendor,
        start_at, end_at, timezone, estimated_cost, currency, details, source_email_ids, created_at, updated_at)
      select p_user_id, b.id, b.site_trip_id, b.type, b.status, b.confirmation_code, b.vendor,
        b.start_at, b.end_at, b.timezone, b.estimated_cost, b.currency, b.details, jsonb_build_array(p_digest), now(), now()
      from jsonb_populate_record(null::public.bookings, p_booking) b;
  end if;

  if p_expense is not null then
    insert into public.expenses (user_id, id, site_trip_id, booking_id, entry_type, category, vendor,
        date, amount, tax, currency, input_method, review_status, review_reason, review_kind,
        receipt_document_id, source_email_id, match_confidence, match_reasons, match_candidates,
        assigned_by, created_at, updated_at)
      select p_user_id, e.id, e.site_trip_id, e.booking_id, e.entry_type, e.category, e.vendor,
        e.date, e.amount, e.tax, e.currency, e.input_method, e.review_status, e.review_reason, e.review_kind,
        e.receipt_document_id, p_digest, e.match_confidence, e.match_reasons, e.match_candidates,
        e.assigned_by, now(), now()
      from jsonb_populate_record(null::public.expenses, p_expense) e;
  end if;

  insert into public.inbound_email_events (user_id, from_domain, subject_preview, status, expense_id, booking_id, detail)
    values (p_user_id, p_domain, p_subject,
      case when p_expense is not null or p_booking is not null then 'imported' else 'ignored' end,
      expense_id, booking_id, p_digest);
  return case when p_expense is not null or p_booking is not null then 'imported' else 'ignored' end;
end;
$$;

revoke all on function public.reserve_inbound_ai(uuid, text, int),
  public.finish_inbound_email(uuid, text, text, text, text, jsonb, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.reserve_inbound_ai(uuid, text, int),
  public.finish_inbound_email(uuid, text, text, text, text, jsonb, jsonb, jsonb)
  to service_role;

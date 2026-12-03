-- SiteTrac Tier 2 Cloud Schema: Multi-Device Sync, Receipt Storage, Auth & AI Quotas
-- All user data tables enforce strict Row-Level Security (RLS) scoped to auth.uid().

-- 1. Projects (SiteTrips)
create table if not exists public.site_trips (
  user_id uuid not null references auth.users(id) on delete cascade,
  id text not null,
  site_name text not null,
  client_name text,
  job_code text,
  location text,
  budget numeric(12, 2),
  start_date text not null,
  end_date text not null,
  status text not null,
  notes text not null default '',
  checklist jsonb not null default '[]'::jsonb,
  is_demo boolean not null default false,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  deleted_at timestamptz,
  primary key (user_id, id)
);

create index if not exists idx_site_trips_user_updated
  on public.site_trips (user_id, updated_at desc);

-- 2. Travel Bookings & Revision History
create table if not exists public.bookings (
  user_id uuid not null references auth.users(id) on delete cascade,
  id text not null,
  site_trip_id text not null,
  type text not null,
  status text not null,
  confirmation_code text not null,
  vendor text not null,
  start_at text not null,
  end_at text not null,
  timezone text,
  estimated_cost numeric(12, 2),
  currency text not null default 'USD',
  notes text,
  details jsonb not null default '{}'::jsonb,
  google_calendar_event_id text,
  source_email_ids jsonb not null default '[]'::jsonb,
  revisions jsonb not null default '[]'::jsonb,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  deleted_at timestamptz,
  primary key (user_id, id)
);

create index if not exists idx_bookings_user_updated
  on public.bookings (user_id, updated_at desc);

-- 3. Expenses / Project Costs
create table if not exists public.expenses (
  user_id uuid not null references auth.users(id) on delete cascade,
  id text not null,
  site_trip_id text not null,
  booking_id text,
  entry_type text not null,
  category text not null,
  vendor text not null,
  date text not null,
  amount numeric(12, 2) not null,
  tax numeric(12, 2),
  currency text not null default 'USD',
  payment_source text,
  billable boolean,
  markup_percent numeric(6, 2),
  mileage_miles numeric(10, 2),
  mileage_rate numeric(8, 4),
  per_diem_days numeric(8, 2),
  per_diem_rate numeric(10, 2),
  input_method text not null,
  review_status text not null,
  review_reason text,
  receipt_document_id text,
  source_email_id text,
  notes text,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  deleted_at timestamptz,
  primary key (user_id, id)
);

create index if not exists idx_expenses_user_updated
  on public.expenses (user_id, updated_at desc);

-- 4. Documents Metadata (blobs live in private Storage bucket 'receipts' keyed by user_id/sha256)
create table if not exists public.documents (
  user_id uuid not null references auth.users(id) on delete cascade,
  id text not null,
  site_trip_id text not null,
  kind text not null,
  filename text not null,
  mime_type text not null,
  sha256 text not null,
  size_bytes bigint not null,
  notes text,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  deleted_at timestamptz,
  primary key (user_id, id)
);

create index if not exists idx_documents_user_updated
  on public.documents (user_id, updated_at desc);

-- 5. Server-Enforced AI Quotas & Usage Audit Log (read-only to users, written only by service_role)
create table if not exists public.user_quotas (
  user_id uuid primary key references auth.users(id) on delete cascade,
  plan text not null default 'free',
  monthly_ai_limit int not null default 300,
  per_minute_ai_limit int not null default 12,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.ai_usage_logs (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  task text not null,
  model text not null,
  input_bytes int not null default 0,
  output_tokens int not null default 0,
  blocked boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists idx_ai_usage_user_created
  on public.ai_usage_logs (user_id, created_at desc);

-- Auto-provision default quota row whenever a new user signs up
create or replace function public.handle_new_user_quota()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.user_quotas (user_id)
  values (new.id)
  on conflict (user_id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created_quota on auth.users;
create trigger on_auth_user_created_quota
  after insert on auth.users
  for each row execute procedure public.handle_new_user_quota();

-- Read-only helper RPC for the signed-in user to check their current AI quota in Settings
create or replace function public.get_my_ai_quota()
returns jsonb
language plpgsql
security definer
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

grant execute on function public.get_my_ai_quota() to authenticated;

-- 6. Row-Level Security (RLS)
alter table public.site_trips enable row level security;
alter table public.bookings enable row level security;
alter table public.expenses enable row level security;
alter table public.documents enable row level security;
alter table public.user_quotas enable row level security;
alter table public.ai_usage_logs enable row level security;

drop policy if exists "site_trips_owner_all" on public.site_trips;
create policy "site_trips_owner_all" on public.site_trips
  for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "bookings_owner_all" on public.bookings;
create policy "bookings_owner_all" on public.bookings
  for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "expenses_owner_all" on public.expenses;
create policy "expenses_owner_all" on public.expenses
  for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "documents_owner_all" on public.documents;
create policy "documents_owner_all" on public.documents
  for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Users can read their own quota & logs, NEVER insert/update/delete them
drop policy if exists "user_quotas_owner_select" on public.user_quotas;
create policy "user_quotas_owner_select" on public.user_quotas
  for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "ai_usage_logs_owner_select" on public.ai_usage_logs;
create policy "ai_usage_logs_owner_select" on public.ai_usage_logs
  for select to authenticated
  using (auth.uid() = user_id);

-- 7. Private Storage Bucket for Receipts, Folios & Spreadsheets
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'receipts',
  'receipts',
  false,
  10485760, -- 10 MB max per file
  array[
    'application/pdf',
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/heic',
    'text/csv',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/octet-stream'
  ]
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "receipts_owner_select" on storage.objects;
create policy "receipts_owner_select" on storage.objects
  for select to authenticated
  using (bucket_id = 'receipts' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "receipts_owner_insert" on storage.objects;
create policy "receipts_owner_insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'receipts' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "receipts_owner_update" on storage.objects;
create policy "receipts_owner_update" on storage.objects
  for update to authenticated
  using (bucket_id = 'receipts' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'receipts' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "receipts_owner_delete" on storage.objects;
create policy "receipts_owner_delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'receipts' and (storage.foldername(name))[1] = auth.uid()::text);

-- Switch SiteTrac inbound email forwarding domain to dedicated Cloudflare zone flyingqmail.com
-- Keeps flyingqforge.com Google Workspace apex MX completely untouched.

create or replace function public.get_or_create_my_inbound_alias()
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
    'address', alias_row.token || '@flyingqmail.com',
    'enabled', alias_row.enabled,
    'allowedSenders', alias_row.allowed_senders,
    'gmailConfirmCode', alias_row.gmail_confirm_code,
    'gmailConfirmUrl', alias_row.gmail_confirm_url,
    'gmailConfirmReceivedAt', alias_row.gmail_confirm_received_at
  );
end;
$$;

revoke all on function public.get_or_create_my_inbound_alias() from public, anon, authenticated, service_role;
grant execute on function public.get_or_create_my_inbound_alias() to authenticated;

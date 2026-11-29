-- Vibe Pay consult is an entitlement attestation, not a bank payment receipt.
-- Keep this source separate from trials, invitations and manually reviewed sales.
-- Two separate products: Plus (full weekly digests) and Pro (weekly + topic
-- tracking). Each product has its own entitlement row and expiry column.
begin;

alter table public.account_memberships add column vibe_weekly_expires_at timestamptz,
  add column vibe_topic_expires_at timestamptz;
create table public.vibe_pay_settings (
  singleton boolean primary key default true check(singleton),
  enabled boolean not null default false,
  sync_secret_hash bytea,
  check(not enabled or sync_secret_hash is not null)
);
insert into public.vibe_pay_settings(singleton) values(true);
create table public.vibe_pay_products (
  product_id text primary key,
  plan text not null unique,
  check((product_id='DIRECT_5deb1754176f3999b21113e04ae0eedc' and plan='weekly')
    or (product_id='DIRECT_08595680b4623f9d982ce509c8ceadfb' and plan='topic'))
);
insert into public.vibe_pay_products(product_id,plan) values
  ('DIRECT_5deb1754176f3999b21113e04ae0eedc','weekly'),
  ('DIRECT_08595680b4623f9d982ce509c8ceadfb','topic');

create table public.vibe_pay_entitlements (
  owner_id uuid not null references auth.users(id) on delete restrict,
  product_id text not null references public.vibe_pay_products(product_id),
  decision text not null check(decision in ('ALLOW','PURCHASE_REQUIRED','DENY')),
  valid_from timestamptz,
  valid_until timestamptz,
  last_checked_at timestamptz not null,
  last_request_id uuid not null,
  fulfilled_at timestamptz,
  trace_id text,
  primary key(owner_id,product_id),
  check((decision='ALLOW' and valid_from is not null and valid_until>valid_from and fulfilled_at is not null)
    or (decision<>'ALLOW' and valid_from is null and valid_until is null and fulfilled_at is null))
);
create table public.vibe_pay_checks (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete restrict,
  product_id text not null references public.vibe_pay_products(product_id),
  decision text not null check(decision in ('ALLOW','PURCHASE_REQUIRED','DENY')),
  valid_from timestamptz,
  valid_until timestamptz,
  checked_at timestamptz not null,
  fulfilled_at timestamptz,
  trace_id text,
  check((decision='ALLOW' and valid_from is not null and valid_until>valid_from and fulfilled_at is not null)
    or (decision<>'ALLOW' and valid_from is null and valid_until is null and fulfilled_at is null))
);
create index vibe_pay_checks_owner on public.vibe_pay_checks(owner_id,checked_at desc,id);
-- Private request records enforce exact replay semantics without making the
-- human-facing state-change history grow on every unchanged status refresh.
create table public.vibe_pay_sync_requests (
  id uuid primary key,
  owner_id uuid not null references auth.users(id) on delete restrict,
  product_id text not null references public.vibe_pay_products(product_id),
  observed_at timestamptz not null,
  decision text not null,
  valid_from timestamptz,
  valid_until timestamptz,
  trace_id text
);
alter table public.vibe_pay_settings enable row level security;
alter table public.vibe_pay_products enable row level security;
alter table public.vibe_pay_entitlements enable row level security;
alter table public.vibe_pay_checks enable row level security;
alter table public.vibe_pay_sync_requests enable row level security;
revoke all on public.vibe_pay_settings,public.vibe_pay_products,public.vibe_pay_entitlements,public.vibe_pay_checks,public.vibe_pay_sync_requests from public,anon,authenticated;
grant select,insert,update,delete on public.vibe_pay_settings,public.vibe_pay_products,public.vibe_pay_entitlements,public.vibe_pay_checks,public.vibe_pay_sync_requests to service_role;

create function public.get_vibe_pay_status() returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('enabled',s.enabled and s.sync_secret_hash is not null
      and coalesce((select enabled from public.commerce_settings where singleton),false),
    'products',(select coalesce(jsonb_agg(jsonb_build_object('product_id',p.product_id,'plan',p.plan) order by p.plan),'[]'::jsonb)
      from public.vibe_pay_products p))
  from public.vibe_pay_settings s where singleton;
$$;

create function public.sync_my_vibe_pay_entitlement(
  p_sync_token text,p_product_id text,p_observed_at timestamptz,p_request_id uuid,p_decision text,
  p_valid_from timestamptz default null,p_valid_until timestamptz default null,p_trace_id text default null
) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  account_id uuid:=auth.uid(); settings public.vibe_pay_settings%rowtype; product public.vibe_pay_products%rowtype;
  previous public.vibe_pay_entitlements%rowtype; replay public.vibe_pay_sync_requests%rowtype;
  current_time_value timestamptz:=clock_timestamp(); delivery_at timestamptz;
  state_changed boolean;
begin
  if account_id is null or not exists(select 1 from auth.users where id=account_id and email_confirmed_at is not null) then
    raise insufficient_privilege using message='Verified account required'; end if;
  select * into settings from public.vibe_pay_settings where singleton for share;
  if settings.singleton is null or not settings.enabled or settings.sync_secret_hash is null
    or not exists(select 1 from public.commerce_settings where singleton and enabled) then
    raise exception 'Vibe Pay sync disabled'; end if;
  if p_sync_token is null or char_length(p_sync_token)>1024
    or extensions.digest(p_sync_token,'sha256') is distinct from settings.sync_secret_hash then
    raise insufficient_privilege using message='Invalid Vibe Pay sync credential'; end if;
  select * into product from public.vibe_pay_products where product_id=p_product_id;
  if product.product_id is null then raise invalid_parameter_value using message='Unknown Vibe Pay product'; end if;
  if p_request_id is null or p_observed_at is null or p_observed_at<current_time_value-interval '5 minutes'
    or p_observed_at>current_time_value+interval '1 minute'
    or p_decision is null or p_decision not in ('ALLOW','PURCHASE_REQUIRED','DENY')
    or char_length(coalesce(p_trace_id,''))>128 then
    raise invalid_parameter_value using message='Invalid Vibe Pay observation'; end if;
  if p_decision='ALLOW' then
    if p_valid_from is null or p_valid_until is null or p_valid_from>current_time_value+interval '30 seconds' or p_valid_until<=current_time_value
      or p_valid_until<=p_valid_from or p_valid_until>p_valid_from+interval '370 days' then
      raise invalid_parameter_value using message='Invalid current duration entitlement'; end if;
  elsif p_valid_from is not null or p_valid_until is not null then
    raise invalid_parameter_value using message='Non-ALLOW observation must not contain an entitlement window';
  end if;

  -- Serialize with the existing tracking/manual-grant account lock order.
  insert into public.account_memberships(user_id) values(account_id) on conflict(user_id) do nothing;
  perform 1 from public.account_memberships where user_id=account_id for update;
  select * into previous from public.vibe_pay_entitlements where owner_id=account_id and product_id=product.product_id for update;
  select * into replay from public.vibe_pay_sync_requests where id=p_request_id;
  if found and (replay.owner_id<>account_id or replay.product_id<>product.product_id or replay.observed_at is distinct from p_observed_at
    or replay.decision is distinct from p_decision or replay.valid_from is distinct from p_valid_from
    or replay.valid_until is distinct from p_valid_until or replay.trace_id is distinct from p_trace_id) then
    raise invalid_parameter_value using message='Vibe Pay request id conflicts with recorded observation'; end if;
  if previous.owner_id is not null and p_observed_at<previous.last_checked_at then
    return jsonb_build_object('saved',false,'stale',true,'fulfilled_at',previous.fulfilled_at,'expires_at',previous.valid_until);
  end if;
  if previous.owner_id is not null and p_observed_at=previous.last_checked_at
    and (previous.decision is distinct from p_decision or previous.valid_from is distinct from p_valid_from
      or previous.valid_until is distinct from p_valid_until) then
    raise invalid_parameter_value using message='Conflicting Vibe Pay observations at the same time'; end if;
  state_changed:=previous.owner_id is null or previous.decision is distinct from p_decision
    or previous.valid_from is distinct from p_valid_from or previous.valid_until is distinct from p_valid_until;
  delivery_at:=case when p_decision='ALLOW' then case when state_changed then current_time_value else previous.fulfilled_at end else null end;

  insert into public.vibe_pay_sync_requests(id,owner_id,product_id,observed_at,decision,valid_from,valid_until,trace_id)
    values(p_request_id,account_id,product.product_id,p_observed_at,p_decision,p_valid_from,p_valid_until,p_trace_id) on conflict(id) do nothing;
  if not found then
    -- Recheck after the unique constraint waits for a concurrent caller using
    -- the same request ID on a different account lock.
    select * into replay from public.vibe_pay_sync_requests where id=p_request_id;
    if replay.owner_id<>account_id or replay.product_id<>product.product_id or replay.observed_at is distinct from p_observed_at
      or replay.decision is distinct from p_decision or replay.valid_from is distinct from p_valid_from
      or replay.valid_until is distinct from p_valid_until or replay.trace_id is distinct from p_trace_id then
      raise invalid_parameter_value using message='Vibe Pay request id conflicts with recorded observation'; end if;
  end if;
  if product.plan='topic' then
    update public.account_memberships set vibe_topic_expires_at=case when p_decision='ALLOW' then p_valid_until else null end where user_id=account_id;
  else
    update public.account_memberships set vibe_weekly_expires_at=case when p_decision='ALLOW' then p_valid_until else null end where user_id=account_id;
  end if;
  if not found then raise exception 'Vibe Pay entitlement delivery failed'; end if;
  insert into public.vibe_pay_entitlements(owner_id,product_id,decision,valid_from,valid_until,last_checked_at,last_request_id,fulfilled_at,trace_id)
    values(account_id,product.product_id,p_decision,p_valid_from,p_valid_until,p_observed_at,p_request_id,delivery_at,p_trace_id)
    on conflict(owner_id,product_id) do update set decision=excluded.decision,
      valid_from=excluded.valid_from,valid_until=excluded.valid_until,last_checked_at=excluded.last_checked_at,
      last_request_id=excluded.last_request_id,fulfilled_at=excluded.fulfilled_at,trace_id=excluded.trace_id;
  if state_changed then
    insert into public.vibe_pay_checks(owner_id,product_id,decision,valid_from,valid_until,checked_at,fulfilled_at,trace_id)
      values(account_id,product.product_id,p_decision,p_valid_from,p_valid_until,p_observed_at,delivery_at,p_trace_id);
  end if;
  return jsonb_build_object('saved',true,'stale',false,'fulfilled_at',delivery_at,
    'expires_at',case when p_decision='ALLOW' then p_valid_until else null end);
end;
$$;

create function public.list_vibe_pay_checks(p_admin boolean default false,p_query text default '',p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb; total integer;
begin
  if auth.uid() is null then raise insufficient_privilege; end if;
  if p_admin and not public.is_membership_payment_admin() then raise insufficient_privilege; end if;
  if p_admin is null or p_query is null or char_length(p_query)>120 or p_offset is null or p_offset<0 or p_offset>1000000 then
    raise invalid_parameter_value using message='Invalid Vibe Pay history query'; end if;
  select count(*) into total from public.vibe_pay_checks c join auth.users u on u.id=c.owner_id
    where ((p_admin and public.is_membership_payment_admin()) or c.owner_id=auth.uid())
      and (p_query='' or position(lower(p_query) in lower(c.id::text||' '||c.owner_id::text||' '||c.product_id||' '||coalesce(c.trace_id,'')||' '||case when p_admin then u.email else '' end))>0);
  select coalesce(jsonb_agg(to_jsonb(r) order by r.checked_at desc,r.id),'[]'::jsonb) into result from (
    select c.id,c.owner_id as account_id,case when p_admin then u.email else null end as account_email,
      c.product_id,p.plan,c.decision,c.valid_from,c.valid_until,c.checked_at,c.fulfilled_at,c.trace_id
    from public.vibe_pay_checks c join auth.users u on u.id=c.owner_id join public.vibe_pay_products p on p.product_id=c.product_id
    where ((p_admin and public.is_membership_payment_admin()) or c.owner_id=auth.uid())
      and (p_query='' or position(lower(p_query) in lower(c.id::text||' '||c.owner_id::text||' '||c.product_id||' '||coalesce(c.trace_id,'')||' '||case when p_admin then u.email else '' end))>0)
    order by c.checked_at desc,c.id limit 50 offset p_offset) r;
  return jsonb_build_object('rows',result,'total',total);
end;
$$;

-- Update only the six existing entitlement readers. Preserve their existing
-- bodies and grants; abort if the known expressions have drifted. Pro counts
-- for topic and weekly access; Plus counts for weekly access only.
do $$
declare signature text; definition text; patched text;
begin
  foreach signature in array array[
    'public.get_membership_summary()',
    'public.can_read_full_weekly_digests()',
    'public.list_my_topic_tracking()',
    'public.set_topic_tracking(text,boolean)',
    'public.list_due_topic_tracking(text,integer)',
    'public.save_topic_tracking_result(text,uuid,bigint,timestamptz,jsonb,text)'
  ] loop
    definition:=pg_get_functiondef(signature::regprocedure);
    patched:=replace(definition,'greatest(member.topic_expires_at, member.trial_expires_at)',
      'greatest(member.topic_expires_at, member.trial_expires_at, member.vibe_topic_expires_at)');
    patched:=replace(patched,'greatest(member.topic_expires_at,member.trial_expires_at)',
      'greatest(member.topic_expires_at,member.trial_expires_at,member.vibe_topic_expires_at)');
    patched:=replace(patched,'greatest(m.topic_expires_at,m.trial_expires_at)',
      'greatest(m.topic_expires_at,m.trial_expires_at,m.vibe_topic_expires_at)');
    patched:=replace(patched,'greatest(m.weekly_expires_at,m.topic_expires_at,m.trial_expires_at)',
      'greatest(m.weekly_expires_at,m.topic_expires_at,m.trial_expires_at,m.vibe_weekly_expires_at,m.vibe_topic_expires_at)');
    patched:=replace(patched,'elsif member.weekly_expires_at > now() then',
      'elsif greatest(member.weekly_expires_at, member.vibe_weekly_expires_at) > now() then');
    patched:=replace(patched,'ends_at := member.weekly_expires_at;',
      'ends_at := greatest(member.weekly_expires_at, member.vibe_weekly_expires_at);');
    if patched=definition then raise exception 'Vibe Pay entitlement reader did not match expected definition: %',signature; end if;
    execute patched;
  end loop;
  if position('member.vibe_weekly_expires_at' in pg_get_functiondef('public.get_membership_summary()'::regprocedure))=0
    or position('m.vibe_weekly_expires_at' in pg_get_functiondef('public.can_read_full_weekly_digests()'::regprocedure))=0 then
    raise exception 'Vibe Pay Plus entitlement was not wired into the weekly readers';
  end if;
end;
$$;

revoke all on function public.get_vibe_pay_status(),public.sync_my_vibe_pay_entitlement(text,text,timestamptz,uuid,text,timestamptz,timestamptz,text),public.list_vibe_pay_checks(boolean,text,integer) from public,anon,authenticated;
grant execute on function public.get_vibe_pay_status() to anon,authenticated;
grant execute on function public.sync_my_vibe_pay_entitlement(text,text,timestamptz,uuid,text,timestamptz,timestamptz,text),public.list_vibe_pay_checks(boolean,text,integer) to authenticated;
notify pgrst,'reload schema';
commit;

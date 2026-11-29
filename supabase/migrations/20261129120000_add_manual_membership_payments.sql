-- Manual QR payments: a claim never grants access. Only a verified allowlisted
-- reviewer can settle an order after checking their own payment-provider ledger.
begin;
create table public.membership_payment_settings (
  singleton boolean primary key default true check(singleton),
  enabled boolean not null default false
);
insert into public.membership_payment_settings values(true,false);
create table public.membership_payment_admins (
  email text primary key check(email=lower(email))
);
create table public.membership_payment_requests (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete restrict,
  plan text not null check(plan in ('weekly','topic')),
  amount_cents integer not null,
  channel text not null check(channel in ('alipay','wechat')),
  status text not null default 'awaiting_payment' check(status in ('awaiting_payment','submitted','approved','rejected','cancelled')),
  claimed_reference text,
  verified_reference text,
  note text not null default '',
  created_at timestamptz not null default now(),
  submitted_at timestamptz,
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id) on delete restrict,
  paid_at timestamptz,
  previous_expires_at timestamptz,
  benefit_starts_at timestamptz,
  benefit_ends_at timestamptz,
  fulfilled_at timestamptz,
  check((plan='weekly' and amount_cents=599) or (plan='topic' and amount_cents=999)),
  check(status<>'approved' or (verified_reference is not null and reviewed_at is not null and reviewed_by is not null
    and paid_at is not null and fulfilled_at is not null and benefit_starts_at is not null and benefit_ends_at>benefit_starts_at))
);
create unique index membership_payment_verified_once on public.membership_payment_requests(channel,verified_reference) where verified_reference is not null;
create index membership_payment_owner on public.membership_payment_requests(owner_id,created_at desc);
alter table public.membership_payment_settings enable row level security;
alter table public.membership_payment_admins enable row level security;
alter table public.membership_payment_requests enable row level security;
revoke all on public.membership_payment_settings,public.membership_payment_admins,public.membership_payment_requests from public,anon,authenticated;
grant select,insert,update,delete on public.membership_payment_settings,public.membership_payment_admins,public.membership_payment_requests to service_role;

create function public.is_membership_payment_admin() returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from auth.users u join public.membership_payment_admins a on a.email=lower(u.email)
    where u.id=auth.uid() and u.email_confirmed_at is not null);
$$;
create function public.get_membership_payment_status() returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('enabled',
    coalesce((select enabled from public.membership_payment_settings where singleton),false)
    and coalesce((select enabled from public.commerce_settings where singleton),false)
    and exists(select 1 from auth.users u join public.membership_payment_admins a on a.email=lower(u.email) where u.email_confirmed_at is not null),
    'admin',public.is_membership_payment_admin());
$$;

create function public.create_membership_payment(p_plan text,p_channel text) returns uuid
language plpgsql security definer set search_path='' as $$
declare account_id uuid:=auth.uid(); result uuid;
begin
  if account_id is null or not exists(select 1 from auth.users where id=account_id and email_confirmed_at is not null) then
    raise insufficient_privilege using message='Verified account required'; end if;
  if not (public.get_membership_payment_status()->>'enabled')::boolean then raise exception 'Manual payments disabled'; end if;
  if p_plan not in ('weekly','topic') or p_channel not in ('alipay','wechat') or p_plan is null or p_channel is null then
    raise exception 'Invalid plan or channel'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('ece-pay:'||account_id::text,0));
  select id into result from public.membership_payment_requests where owner_id=account_id and plan=p_plan and channel=p_channel
    and status in ('awaiting_payment','submitted') order by created_at desc limit 1;
  if result is not null then return result; end if;
  if (select count(*) from public.membership_payment_requests where owner_id=account_id and status in ('awaiting_payment','submitted'))>=3
    or (select count(*) from public.membership_payment_requests where owner_id=account_id and created_at>now()-interval '1 day')>=10 then
    raise exception 'Too many payment requests'; end if;
  insert into public.membership_payment_requests(owner_id,plan,amount_cents,channel)
    values(account_id,p_plan,case when p_plan='weekly' then 599 else 999 end,p_channel) returning id into result;
  return result;
end;
$$;

create function public.list_membership_payments(p_admin boolean default false,p_query text default '',p_status text default '',p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb; total integer;
begin
  if auth.uid() is null then raise insufficient_privilege; end if;
  if p_admin and not public.is_membership_payment_admin() then raise insufficient_privilege; end if;
  if p_offset is null or p_offset<0 or p_offset>1000000 or p_query is null or char_length(p_query)>120
    or p_status is null or p_status not in ('','awaiting_payment','submitted','approved','rejected','cancelled') then raise exception 'Invalid search'; end if;
  select count(*) into total from public.membership_payment_requests p join auth.users u on u.id=p.owner_id
    where ((p_admin and public.is_membership_payment_admin()) or p.owner_id=auth.uid()) and (p_status='' or p.status=p_status)
      and (p_query='' or position(lower(p_query) in lower(p.id::text||' '||coalesce(p.claimed_reference,'')||' '||coalesce(p.verified_reference,'')||' '||case when p_admin then u.email else '' end))>0);
  select coalesce(jsonb_agg(to_jsonb(r) order by r.created_at desc,r.id),'[]'::jsonb) into result from (
    select p.id,p.plan,p.amount_cents,p.channel,p.status,p.claimed_reference,p.verified_reference,p.note,p.created_at,p.submitted_at,p.reviewed_at,p.paid_at,
      p.previous_expires_at,p.benefit_starts_at,p.benefit_ends_at,p.fulfilled_at,
      case when p_admin then reviewer.email else null end as reviewer_email,
      case when p_admin then u.email else null end as account_email
    from public.membership_payment_requests p join auth.users u on u.id=p.owner_id
    left join auth.users reviewer on reviewer.id=p.reviewed_by
    where ((p_admin and public.is_membership_payment_admin()) or p.owner_id=auth.uid()) and (p_status='' or p.status=p_status)
      and (p_query='' or position(lower(p_query) in lower(p.id::text||' '||coalesce(p.claimed_reference,'')||' '||coalesce(p.verified_reference,'')||' '||case when p_admin then u.email else '' end))>0)
    order by p.created_at desc,p.id limit 50 offset p_offset) r;
  return jsonb_build_object('rows',result,'total',total);
end;
$$;

create function public.submit_membership_payment(p_request_id uuid,p_reference text) returns void
language plpgsql security definer set search_path='' as $$
declare payment public.membership_payment_requests%rowtype;
begin
  if auth.uid() is null or not exists(select 1 from auth.users where id=auth.uid() and email_confirmed_at is not null) then raise insufficient_privilege; end if;
  select * into payment from public.membership_payment_requests where id=p_request_id and owner_id=auth.uid() for update;
  if not found then raise insufficient_privilege; end if;
  if p_reference is null or btrim(p_reference)!~'^[A-Za-z0-9_-]{6,80}$' then raise exception 'Invalid transaction reference'; end if;
  if payment.status='submitted' and payment.claimed_reference=btrim(p_reference) then return; end if;
  if payment.status<>'awaiting_payment' then raise exception 'Payment request is closed'; end if;
  update public.membership_payment_requests set claimed_reference=btrim(p_reference),submitted_at=now(),status='submitted' where id=p_request_id;
end;
$$;

create function public.cancel_membership_payment(p_request_id uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is null then raise insufficient_privilege; end if;
  update public.membership_payment_requests set status='cancelled' where id=p_request_id and owner_id=auth.uid() and status='awaiting_payment';
  if not found then raise exception 'Only your unpaid request can be cancelled'; end if;
end;
$$;

-- This helper is unreachable from clients. Both approval and a later qualifying
-- topic save can award the first-paid referral credit, exactly once.
create function public.reward_first_paid_membership_referral(p_invitee uuid) returns void
language plpgsql security definer set search_path='' as $$
declare invitation public.membership_referrals%rowtype;
begin
  if not exists(select 1 from public.commerce_settings where singleton and enabled and referral_enabled) then return; end if;
  select * into invitation from public.membership_referrals where invitee_id=p_invitee for update;
  if not found or invitation.inviter_id is null or invitation.qualified_at is null or invitation.first_paid_reward_at is not null then return; end if;
  if not exists(select 1 from public.membership_payment_requests where owner_id=p_invitee and status='approved') then return; end if;
  perform 1 from public.account_memberships where user_id=invitation.inviter_id for update;
  if not found then return; end if;
  insert into public.membership_events(event_key,user_id,kind,details)
    values('referral_credit:'||p_invitee::text,invitation.inviter_id,'referral_credit',jsonb_build_object('invitee',p_invitee))
    on conflict(event_key) do nothing;
  if not found then return; end if;
  update public.account_memberships set choice_credits=least(100000,choice_credits+1) where user_id=invitation.inviter_id;
  update public.membership_referrals set first_paid_reward_at=now() where invitee_id=p_invitee;
end;
$$;
create function public.reward_paid_referral_after_qualification() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.qualified_at is not null and old.qualified_at is null then perform public.reward_first_paid_membership_referral(new.invitee_id); end if;
  return new;
end;
$$;
create trigger membership_paid_referral_qualification after update of qualified_at on public.membership_referrals
  for each row execute function public.reward_paid_referral_after_qualification();

create function public.review_membership_payment(p_request_id uuid,p_approve boolean,p_verified_reference text default '',p_received_cents integer default 0,p_paid_at timestamptz default null,p_note text default '') returns void
language plpgsql security definer set search_path='' as $$
declare payment public.membership_payment_requests%rowtype; previous_end timestamptz; new_end timestamptz;
begin
  if not public.is_membership_payment_admin() then raise insufficient_privilege; end if;
  if p_approve is null or p_note is null or char_length(p_note)>500 then raise exception 'Invalid review'; end if;
  select * into payment from public.membership_payment_requests where id=p_request_id for update;
  if not found then raise exception 'Payment request not found'; end if;
  if payment.status='approved' and p_approve and payment.verified_reference=btrim(p_verified_reference) and payment.amount_cents=p_received_cents then return; end if;
  if payment.status<>'submitted' then raise exception 'Payment must be submitted before review'; end if;
  if not p_approve then
    if char_length(btrim(p_note))<3 then raise exception 'Rejection reason required'; end if;
    update public.membership_payment_requests set status='rejected',note=btrim(p_note),reviewed_at=now(),reviewed_by=auth.uid() where id=p_request_id;
    return;
  end if;
  if p_verified_reference is null or btrim(p_verified_reference)!~'^[A-Za-z0-9_-]{6,80}$' or p_received_cents is null or p_received_cents<>payment.amount_cents then
    raise exception 'Actual transaction and exact received amount required'; end if;
  if p_paid_at is null or p_paid_at>now()+interval '5 minutes' or p_paid_at<payment.created_at-interval '1 day' then raise exception 'Actual payment time required'; end if;
  if not exists(select 1 from public.commerce_settings where singleton and enabled) then raise exception 'Membership disabled'; end if;
  insert into public.account_memberships(user_id) values(payment.owner_id) on conflict(user_id) do nothing;
  perform 1 from public.account_memberships where user_id=payment.owner_id for update;
  select greatest(weekly_expires_at,topic_expires_at,trial_expires_at) into previous_end from public.account_memberships where user_id=payment.owner_id;
  new_end:=greatest(now(),previous_end)+interval '1 month';
  if payment.plan='topic' then
    update public.account_memberships set topic_expires_at=new_end where user_id=payment.owner_id;
  else
    update public.account_memberships set weekly_expires_at=new_end where user_id=payment.owner_id;
  end if;
  if not found then raise exception 'Membership fulfillment failed'; end if;
  -- All writes commit together. A ledger match alone cannot mark the order
  -- delivered; any entitlement/event failure rolls this approval back as well.
  -- The provider transaction uniqueness check also rolls back the grant on replay.
  update public.membership_payment_requests set status='approved',verified_reference=btrim(p_verified_reference),note=btrim(p_note),reviewed_at=now(),reviewed_by=auth.uid(),
    paid_at=p_paid_at,previous_expires_at=previous_end,benefit_starts_at=now(),benefit_ends_at=new_end,fulfilled_at=now() where id=p_request_id;
  insert into public.membership_events(event_key,user_id,kind,details) values('payment:'||payment.id::text,payment.owner_id,'membership_purchase',
    jsonb_build_object('request_id',payment.id,'plan',payment.plan,'amount_cents',payment.amount_cents,'channel',payment.channel,
      'previous_expires_at',previous_end,'expires_at',new_end,'reviewer',auth.uid()));
  perform public.reward_first_paid_membership_referral(payment.owner_id);
end;
$$;

revoke all on function public.is_membership_payment_admin(),public.get_membership_payment_status(),public.create_membership_payment(text,text),public.list_membership_payments(boolean,text,text,integer),public.submit_membership_payment(uuid,text),public.cancel_membership_payment(uuid),public.reward_first_paid_membership_referral(uuid),public.reward_paid_referral_after_qualification(),public.review_membership_payment(uuid,boolean,text,integer,timestamptz,text) from public,anon,authenticated;
grant execute on function public.get_membership_payment_status() to anon,authenticated;
grant execute on function public.is_membership_payment_admin(),public.create_membership_payment(text,text),public.list_membership_payments(boolean,text,text,integer),public.submit_membership_payment(uuid,text),public.cancel_membership_payment(uuid),public.review_membership_payment(uuid,boolean,text,integer,timestamptz,text) to authenticated;
notify pgrst,'reload schema';
commit;

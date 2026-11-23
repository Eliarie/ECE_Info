-- Additive preview foundation. Does not enable charging or change public content.
begin;

create table public.commerce_settings (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  paper_service_enabled boolean not null default false,
  referral_enabled boolean not null default false,
  trial_eligible_from timestamptz,
  check (not enabled or trial_eligible_from is not null)
);
insert into public.commerce_settings(singleton) values (true);

create table public.account_memberships (
  user_id uuid primary key references auth.users(id) on delete cascade,
  referral_code text not null unique default replace(gen_random_uuid()::text, '-', ''),
  trial_started_at timestamptz,
  trial_expires_at timestamptz,
  weekly_expires_at timestamptz,
  topic_expires_at timestamptz,
  domestic_credits integer not null default 0 check (domestic_credits between 0 and 100000),
  international_credits integer not null default 0 check (international_credits between 0 and 100000),
  choice_credits integer not null default 0 check (choice_credits between 0 and 100000),
  created_at timestamptz not null default now(),
  check ((trial_started_at is null and trial_expires_at is null)
    or (trial_started_at is not null and trial_expires_at is not null and trial_expires_at = trial_started_at + interval '3 days'))
);

create table public.membership_referrals (
  invitee_id uuid primary key references auth.users(id) on delete cascade,
  -- Keep the invitee attachment even if its original inviter deletes an account.
  inviter_id uuid references public.account_memberships(user_id) on delete set null,
  created_at timestamptz not null default now(),
  qualified_at timestamptz,
  reward_month date,
  first_paid_reward_at timestamptz,
  check (invitee_id <> inviter_id),
  check ((qualified_at is null and reward_month is null)
    or (qualified_at is not null and reward_month is not null))
);
create index membership_referrals_month on public.membership_referrals(inviter_id, reward_month);

create table public.membership_events (
  event_key text primary key,
  user_id uuid references auth.users(id) on delete set null,
  kind text not null check (kind in ('trial', 'referral_days', 'referral_credit', 'membership_purchase', 'paper_delivery', 'credit_choice')),
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.commerce_settings enable row level security;
alter table public.account_memberships enable row level security;
alter table public.membership_referrals enable row level security;
alter table public.membership_events enable row level security;
revoke all on public.commerce_settings, public.account_memberships, public.membership_referrals, public.membership_events from public, anon, authenticated;
grant select, insert, update, delete on public.commerce_settings, public.account_memberships, public.membership_referrals, public.membership_events to service_role;

create function public.get_membership_summary() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := auth.uid();
  member public.account_memberships%rowtype;
  settings public.commerce_settings%rowtype;
  current_plan text := 'free';
  ends_at timestamptz;
begin
  if account_id is null then raise insufficient_privilege using message = 'Sign in required'; end if;
  select * into member from public.account_memberships where user_id = account_id;
  select * into settings from public.commerce_settings where singleton;
  if greatest(member.topic_expires_at, member.trial_expires_at) > now() then
    current_plan := 'topic'; ends_at := greatest(member.topic_expires_at, member.trial_expires_at);
  elsif member.weekly_expires_at > now() then
    current_plan := 'weekly'; ends_at := member.weekly_expires_at;
  end if;
  return jsonb_build_object('plan', current_plan, 'expires_at', ends_at,
    'trial_expires_at', member.trial_expires_at,
    'domestic_credits', coalesce(member.domestic_credits, 0),
    'international_credits', coalesce(member.international_credits, 0),
    'choice_credits', coalesce(member.choice_credits, 0),
    'referral_code', case when settings.enabled and settings.referral_enabled then member.referral_code else null end,
    'enabled', settings.enabled, 'paper_service_enabled', settings.paper_service_enabled,
    'referral_enabled', settings.enabled and settings.referral_enabled);
end;
$$;

-- Explicit launch-time onboarding, not a trigger on auth.users: this migration
-- cannot break existing registration or initialize/reset trials during a read.
create function public.initialize_membership() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := auth.uid();
  registered_at timestamptz;
  settings public.commerce_settings%rowtype;
begin
  if account_id is null then raise insufficient_privilege using message = 'Sign in required'; end if;
  select * into settings from public.commerce_settings where singleton;
  if not settings.enabled then raise exception 'Membership is not launched'; end if;
  select created_at into registered_at from auth.users
    where id = account_id and email_confirmed_at is not null;
  if not found then raise insufficient_privilege using message = 'Verified email required'; end if;
  insert into public.account_memberships(user_id, trial_started_at, trial_expires_at)
  values (account_id,
    case when registered_at >= settings.trial_eligible_from then registered_at end,
    case when registered_at >= settings.trial_eligible_from then registered_at + interval '3 days' end)
  on conflict (user_id) do nothing;
  insert into public.membership_events(event_key, user_id, kind)
    select 'trial:' || account_id::text, account_id, 'trial' from public.account_memberships
    where user_id = account_id and trial_started_at is not null
    on conflict (event_key) do nothing;
  return public.get_membership_summary();
end;
$$;

create function public.claim_membership_referral(p_code text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := auth.uid();
  inviter uuid;
  registered_at timestamptz;
  earliest timestamptz;
begin
  if account_id is null then raise insufficient_privilege using message = 'Sign in required'; end if;
  select trial_eligible_from into earliest from public.commerce_settings
    where singleton and enabled and referral_enabled;
  if not found then raise exception 'Referrals are not launched'; end if;
  select created_at into registered_at from auth.users where id = account_id and email_confirmed_at is not null;
  if not found or registered_at < earliest or registered_at < now() - interval '3 days' then
    raise insufficient_privilege using message = 'New verified accounts only';
  end if;
  select user_id into inviter from public.account_memberships where referral_code = p_code;
  if inviter is null or inviter = account_id then raise exception 'Invalid invitation'; end if;
  -- First attachment wins; no UPDATE permission or client-controlled user ID.
  insert into public.membership_referrals(invitee_id, inviter_id) values(account_id, inviter)
    on conflict (invitee_id) do nothing;
end;
$$;

-- Call only from a trusted server after a genuine persisted save. The current
-- preview does not call this hook. It never trusts a browser "used" flag.
create function public.record_referral_qualifying_use(p_invitee uuid, p_topic text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  invitation public.membership_referrals%rowtype;
  month_start date := date_trunc('month', now() at time zone 'Asia/Taipei')::date;
  existing_rewards integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise insufficient_privilege; end if;
  if not exists (select 1 from public.commerce_settings where singleton and enabled and referral_enabled) then return false; end if;
  select * into invitation from public.membership_referrals where invitee_id = p_invitee for update;
  if not found or invitation.inviter_id is null or invitation.qualified_at is not null then return false; end if;
  if not exists (select 1 from auth.users where id = p_invitee and email_confirmed_at is not null) then return false; end if;
  if not exists (
    select 1 from public.user_research_topics t join public.account_sync_namespaces n on n.device_id = t.device_id
    where n.user_id = p_invitee and t.topic = p_topic and t.created_at >= invitation.created_at
      and jsonb_typeof(t.data->'papers') = 'array' and jsonb_array_length(t.data->'papers') > 0
  ) then return false; end if;
  -- Serialize all reward grants for this inviter, including concurrent invitees.
  perform 1 from public.account_memberships where user_id = invitation.inviter_id for update;
  select count(*) into existing_rewards from public.membership_referrals
    where inviter_id = invitation.inviter_id and reward_month = month_start;
  if existing_rewards >= 5 then return false; end if;
  insert into public.membership_events(event_key, user_id, kind, details)
    values ('referral-days:' || p_invitee::text, invitation.inviter_id, 'referral_days', jsonb_build_object('days', 3))
    on conflict (event_key) do nothing;
  if not found then return false; end if;
  update public.account_memberships
    set topic_expires_at = greatest(now(), topic_expires_at, trial_expires_at) + interval '3 days'
    where user_id = invitation.inviter_id;
  update public.membership_referrals set qualified_at = now(), reward_month = month_start where invitee_id = p_invitee;
  return true;
end;
$$;

revoke all on function public.get_membership_summary(), public.initialize_membership(), public.claim_membership_referral(text), public.record_referral_qualifying_use(uuid, text) from public, anon, authenticated;
grant execute on function public.get_membership_summary(), public.initialize_membership(), public.claim_membership_referral(text) to authenticated;
grant execute on function public.record_referral_qualifying_use(uuid, text) to service_role;

-- First-paid-order rewards, credit allocation/redemption and actual payment
-- settlement are deliberately deferred until a payment provider is integrated.
-- Do not enable these flags without content authorization and delivery wiring.
commit;

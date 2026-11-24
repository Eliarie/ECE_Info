-- Activate verified-account onboarding and real persisted-use referral wiring.
-- Feature flags are deliberately left unchanged; enable only after all migrations.
begin;

create or replace function public.get_membership_summary() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := auth.uid();
  member public.account_memberships%rowtype;
  settings public.commerce_settings%rowtype;
  current_plan text := 'free';
  ends_at timestamptz;
  tracking_count integer := 0;
begin
  if account_id is null then raise insufficient_privilege using message = 'Sign in required'; end if;
  if not exists (select 1 from auth.users where id = account_id and email_confirmed_at is not null) then
    raise insufficient_privilege using message = 'Verified email required';
  end if;
  select * into member from public.account_memberships where user_id = account_id;
  select * into settings from public.commerce_settings where singleton;
  if greatest(member.topic_expires_at, member.trial_expires_at) > now() then
    current_plan := 'topic'; ends_at := greatest(member.topic_expires_at, member.trial_expires_at);
  elsif member.weekly_expires_at > now() then
    current_plan := 'weekly'; ends_at := member.weekly_expires_at;
  end if;
  if to_regclass('public.account_topic_tracking') is not null then
    execute 'select count(*)::integer from public.account_topic_tracking where user_id = $1 and enabled' into tracking_count using account_id;
  end if;
  return jsonb_build_object('plan', current_plan, 'expires_at', ends_at,
    'trial_expires_at', member.trial_expires_at,
    'remaining_days', greatest(0, ceil(extract(epoch from (ends_at - now())) / 86400))::integer,
    'trial_remaining_days', greatest(0, ceil(extract(epoch from (member.trial_expires_at - now())) / 86400))::integer,
    'tracking_count', tracking_count, 'tracking_limit', 3,
    'domestic_credits', coalesce(member.domestic_credits, 0),
    'international_credits', coalesce(member.international_credits, 0),
    'choice_credits', coalesce(member.choice_credits, 0),
    'referral_code', case when settings.enabled and settings.referral_enabled then member.referral_code else null end,
    'enabled', settings.enabled, 'paper_service_enabled', settings.paper_service_enabled,
    'referral_enabled', settings.enabled and settings.referral_enabled);
end;
$$;

create or replace function public.claim_membership_referral(p_code text) returns void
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
  if p_code is null or p_code !~ '^[a-f0-9]{32}$' or inviter is null or inviter = account_id then
    raise invalid_parameter_value using message = 'Invalid invitation';
  end if;
  -- First attachment wins; no UPDATE permission or client-controlled user ID.
  insert into public.membership_referrals(invitee_id, inviter_id) values(account_id, inviter)
    on conflict (invitee_id) do nothing;
end;
$$;

create function public.record_referral_qualifying_use_internal(p_invitee uuid, p_topic text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  invitation public.membership_referrals%rowtype;
  month_start date := date_trunc('month', now() at time zone 'Asia/Taipei')::date;
  existing_rewards integer;
begin
  if auth.uid() is distinct from p_invitee and coalesce(auth.role(), '') <> 'service_role' then
    raise insufficient_privilege using message = 'This data belongs to another account';
  end if;
  if not exists (select 1 from public.commerce_settings where singleton and enabled and referral_enabled) then return false; end if;
  select * into invitation from public.membership_referrals where invitee_id = p_invitee for update;
  if not found or invitation.inviter_id is null or invitation.qualified_at is not null then return false; end if;
  if not exists (select 1 from auth.users where id = p_invitee and email_confirmed_at is not null) then return false; end if;
  if not exists (
    select 1 from public.user_research_topics t join public.account_sync_namespaces n on n.device_id = t.device_id
    where n.user_id = p_invitee and t.topic = p_topic and t.updated_at >= invitation.created_at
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

-- Keep the service hook compatible; authenticated callers cannot execute either
-- hook directly. Only the ownership-checked save wrapper can invoke it for users.
create or replace function public.record_referral_qualifying_use(p_invitee uuid, p_topic text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise insufficient_privilege; end if;
  return public.record_referral_qualifying_use_internal(p_invitee, p_topic);
end;
$$;
revoke all on function public.record_referral_qualifying_use_internal(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.record_referral_qualifying_use(uuid, text) from public, anon, authenticated;
grant execute on function public.record_referral_qualifying_use(uuid, text) to service_role;

create or replace function public.save_research_topic(p_device_id uuid, p_topic text, p_data jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.assert_sync_access(p_device_id);
  perform public.save_research_topic_internal(p_device_id, p_topic, p_data);
  -- No browser qualifying flag or invitee identity is accepted. An anonymous
  -- legacy save remains fully compatible and cannot earn an account reward.
  if auth.uid() is not null and exists (
    select 1 from public.account_sync_namespaces where user_id = auth.uid() and device_id = p_device_id
  ) then
    perform public.record_referral_qualifying_use_internal(auth.uid(), btrim(p_topic));
  end if;
end;
$$;
revoke all on function public.save_research_topic(uuid, text, jsonb) from public;
grant execute on function public.save_research_topic(uuid, text, jsonb) to anon, authenticated;

notify pgrst, 'reload schema';
commit;

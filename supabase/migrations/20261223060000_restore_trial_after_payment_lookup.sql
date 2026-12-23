begin;

create or replace function public.initialize_membership() returns jsonb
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

  -- A payment lookup can create the membership row before onboarding runs.
  -- Fill only a missing trial and keep its window anchored to registration.
  insert into public.account_memberships as member (user_id, trial_started_at, trial_expires_at)
  values (account_id,
    case when registered_at >= settings.trial_eligible_from then registered_at end,
    case when registered_at >= settings.trial_eligible_from then registered_at + interval '3 days' end)
  on conflict (user_id) do update set
    trial_started_at = excluded.trial_started_at,
    trial_expires_at = excluded.trial_expires_at
  where member.trial_started_at is null and excluded.trial_started_at is not null;

  insert into public.membership_events(event_key, user_id, kind)
    select 'trial:' || account_id::text, account_id, 'trial' from public.account_memberships
    where user_id = account_id and trial_started_at is not null
    on conflict (event_key) do nothing;
  return public.get_membership_summary();
end;
$$;

commit;

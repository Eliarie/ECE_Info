begin;

alter table public.account_memberships
  add column admin_access boolean not null default false;

create or replace function public.is_membership_payment_admin() returns boolean
language sql stable security definer set search_path='' as $$
  select exists (
    select 1 from auth.users u
    where u.id=auth.uid() and u.email_confirmed_at is not null
      and (exists (select 1 from public.membership_payment_admins a where a.email=lower(u.email))
        or exists (select 1 from public.account_memberships m where m.user_id=u.id and m.admin_access))
  );
$$;

create or replace function public.is_document_admin() returns boolean
language sql stable security definer set search_path='' as $$
  select exists (select 1 from public.document_admins where user_id=auth.uid())
    or exists (
      select 1 from public.account_memberships m join auth.users u on u.id=m.user_id
      where m.user_id=auth.uid() and u.email_confirmed_at is not null and m.admin_access
    );
$$;

-- Preserve the deployed functions, settings and grants. A missing match aborts
-- the migration so the summary, weekly reads and tracking cannot diverge.
do $$
declare
  reader record;
  definition text;
begin
  for reader in
    select * from (values
      ('public.get_membership_summary()',
        'if greatest(member.topic_expires_at, member.trial_expires_at, member.vibe_topic_expires_at) > now() then',
        'if member.admin_access then current_plan := ''topic''; elsif greatest(member.topic_expires_at, member.trial_expires_at, member.vibe_topic_expires_at) > now() then'),
      ('public.get_membership_summary()',
        'jsonb_build_object(''plan'', current_plan, ''expires_at'', ends_at,',
        'jsonb_build_object(''plan'', current_plan, ''admin_access'', coalesce(member.admin_access,false), ''expires_at'', ends_at,'),
      ('public.can_read_full_weekly_digests()',
        'and greatest(m.weekly_expires_at,m.topic_expires_at,m.trial_expires_at,m.vibe_weekly_expires_at,m.vibe_topic_expires_at)>now()',
        'and (m.admin_access or greatest(m.weekly_expires_at,m.topic_expires_at,m.trial_expires_at,m.vibe_weekly_expires_at,m.vibe_topic_expires_at)>now())'),
      ('public.list_my_topic_tracking()',
        'coalesce(greatest(m.topic_expires_at,m.trial_expires_at,m.vibe_topic_expires_at)>clock_timestamp(),false)',
        '(m.admin_access or coalesce(greatest(m.topic_expires_at,m.trial_expires_at,m.vibe_topic_expires_at)>clock_timestamp(),false))'),
      ('public.set_topic_tracking(text,boolean)',
        'or coalesce(greatest(member.topic_expires_at,member.trial_expires_at,member.vibe_topic_expires_at)<=clock_timestamp(),true)',
        'or (not member.admin_access and coalesce(greatest(member.topic_expires_at,member.trial_expires_at,member.vibe_topic_expires_at)<=clock_timestamp(),true))'),
      ('public.list_due_topic_tracking(text,integer)',
        'and greatest(m.topic_expires_at,m.trial_expires_at,m.vibe_topic_expires_at)>clock_timestamp()',
        'and (m.admin_access or greatest(m.topic_expires_at,m.trial_expires_at,m.vibe_topic_expires_at)>clock_timestamp())'),
      ('public.save_topic_tracking_result(text,uuid,bigint,timestamptz,jsonb,text)',
        'coalesce(greatest(m.topic_expires_at,m.trial_expires_at,m.vibe_topic_expires_at)>clock_timestamp(),false)',
        '(m.admin_access or coalesce(greatest(m.topic_expires_at,m.trial_expires_at,m.vibe_topic_expires_at)>clock_timestamp(),false))')
    ) as readers(signature, old_expression, new_expression)
  loop
    definition := pg_get_functiondef(reader.signature::regprocedure);
    if strpos(definition, reader.old_expression)=0 then
      raise exception 'Site administrator access reader did not match: %', reader.signature;
    end if;
    execute replace(definition, reader.old_expression, reader.new_expression);
  end loop;
end;
$$;

commit;

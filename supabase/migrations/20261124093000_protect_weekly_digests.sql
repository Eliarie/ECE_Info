-- Public metadata and a short introduction remain free; full digests require Plus/Pro
-- only after the explicit membership launch switch is enabled.
begin;

create function public.can_read_full_weekly_digests() returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  if not coalesce((select enabled from public.commerce_settings where singleton),false) then return true; end if;
  return auth.uid() is not null and exists (
    select 1 from public.account_memberships m join auth.users u on u.id=m.user_id
    where m.user_id=auth.uid() and u.email_confirmed_at is not null
      and greatest(m.weekly_expires_at,m.topic_expires_at,m.trial_expires_at)>now()
  );
end;
$$;
revoke all on function public.can_read_full_weekly_digests() from public;
grant execute on function public.can_read_full_weekly_digests() to anon,authenticated,service_role;

alter table public.weekly_digests enable row level security;
revoke insert,update,delete,truncate,references,trigger on public.weekly_digests from public,anon,authenticated;
grant select on public.weekly_digests to anon,authenticated;
create policy weekly_member_read on public.weekly_digests for select to anon,authenticated
  using (public.can_read_full_weekly_digests());
-- A restrictive guard applies even if a legacy SELECT policy grants all rows.
create policy weekly_membership_read_guard on public.weekly_digests as restrictive
  for select to anon,authenticated using (public.can_read_full_weekly_digests());

create function public.list_readable_weekly_issues() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare full_access boolean := public.can_read_full_weekly_digests(); result jsonb;
begin
  select coalesce(jsonb_agg(q.week_start order by q.week_start desc),'[]'::jsonb)
    into result from (select week_start from public.weekly_digests order by week_start desc
      limit case when full_access then 52 else 1 end) q;
  return jsonb_build_object('access',case when full_access then 'full' else 'preview' end,'weeks',result);
end;
$$;

create function public.get_readable_weekly_digest(p_week_start date default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  full_access boolean := public.can_read_full_weekly_digests();
  latest_date date;
  item public.weekly_digests%rowtype;
  result jsonb;
begin
  select max(week_start) into latest_date from public.weekly_digests;
  if latest_date is null then return null; end if;
  if not full_access and p_week_start is not null and p_week_start<>latest_date then
    raise insufficient_privilege using message='Plus or Pro is required for past issues';
  end if;
  select * into item from public.weekly_digests where week_start=coalesce(p_week_start,latest_date);
  if not found then return null; end if;
  if full_access then return to_jsonb(item)||jsonb_build_object('access','full'); end if;
  -- Whitelist public fields. Neither full summaries nor result/core text is sent
  -- to a free account, even when it calls this RPC directly.
  result := jsonb_build_object('id',item.id,'week_start',item.week_start,'week_end',item.week_end,
    'article_count',item.article_count,'article_ids',to_jsonb(item.article_ids),'access','preview',
    'summary_zh',left(regexp_replace(coalesce(item.summary_zh,''),'\[([^\]]+)\]\([^)]+\)','\1','g'),135),
    'summary_en',left(regexp_replace(coalesce(item.summary_en,''),'\[([^\]]+)\]\([^)]+\)','\1','g'),220),
    'highlights',coalesce((select jsonb_agg(jsonb_build_object('article_id',ref,'result_zh','','core_zh','',
      'result_en',null,'core_en',null)) from jsonb_array_elements(coalesce(to_jsonb(item.article_ids),'[]'::jsonb)) ref),'[]'::jsonb));
  return result;
end;
$$;
revoke all on function public.list_readable_weekly_issues(),public.get_readable_weekly_digest(date) from public;
grant execute on function public.list_readable_weekly_issues(),public.get_readable_weekly_digest(date) to anon,authenticated;

-- Dates and source IDs are public metadata, including to the existing interest
-- worker. This RPC never returns summaries or paid per-paper interpretations.
create function public.list_weekly_digest_metadata(p_to_week_start date default null,p_limit integer default 4) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('week_start',q.week_start,'week_end',q.week_end,
    'article_ids',q.article_ids,'article_count',q.article_count) order by q.week_start desc),'[]'::jsonb)
  from (select week_start,week_end,article_ids,article_count from public.weekly_digests
    where p_to_week_start is null or week_start<=p_to_week_start
    order by week_start desc limit greatest(1,least(coalesce(p_limit,4),52))) q;
$$;
revoke all on function public.list_weekly_digest_metadata(date,integer) from public;
grant execute on function public.list_weekly_digest_metadata(date,integer) to anon,authenticated,service_role;

create function public.save_weekly_digest_for_job(p_job_token text,p_payload jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.assert_topic_tracking_job(p_job_token);
  if p_payload is null or jsonb_typeof(p_payload)<>'object' or octet_length(p_payload::text)>1000000
    or (p_payload-'week_start'-'week_end'-'summary_zh'-'summary_en'-'article_ids'-'article_count'-'highlights')<>'{}'::jsonb
    or jsonb_typeof(p_payload->'summary_zh') is distinct from 'string'
    or length(p_payload->>'summary_zh') not between 1 and 100000
    or jsonb_typeof(p_payload->'article_ids') is distinct from 'array'
    or jsonb_typeof(p_payload->'highlights') is distinct from 'array'
    or jsonb_typeof(p_payload->'article_count') is distinct from 'number' then
    raise invalid_parameter_value using message='Invalid weekly digest payload';
  end if;
  if (p_payload->>'week_start')::date is null or (p_payload->>'week_end')::date is null
    or (p_payload->>'week_end')::date<(p_payload->>'week_start')::date
    or (p_payload->>'week_end')::date>(p_payload->>'week_start')::date+6
    or jsonb_array_length(p_payload->'article_ids') not between 1 and 100
    or jsonb_array_length(p_payload->'highlights')>100
    or (p_payload->>'article_count')::integer<>jsonb_array_length(p_payload->'article_ids')
    or exists(select 1 from jsonb_array_elements_text(p_payload->'article_ids') v
      where v is null or v !~* '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$')
    or exists(select 1 from jsonb_array_elements(p_payload->'highlights') h
      where jsonb_typeof(h)<>'object' or not (p_payload->'article_ids' @> jsonb_build_array(h->>'article_id'))) then
    raise invalid_parameter_value using message='Invalid weekly digest structure';
  end if;
  insert into public.weekly_digests(week_start,week_end,summary_zh,summary_en,article_ids,article_count,highlights)
  values((p_payload->>'week_start')::date,(p_payload->>'week_end')::date,p_payload->>'summary_zh',
    p_payload->>'summary_en',p_payload->'article_ids',(p_payload->>'article_count')::integer,p_payload->'highlights')
  on conflict(week_start) do update set week_end=excluded.week_end,summary_zh=excluded.summary_zh,
    summary_en=excluded.summary_en,article_ids=excluded.article_ids,article_count=excluded.article_count,highlights=excluded.highlights;
end;
$$;
revoke all on function public.save_weekly_digest_for_job(text,jsonb) from public;
grant execute on function public.save_weekly_digest_for_job(text,jsonb) to anon,service_role;
commit;
notify pgrst,'reload schema';

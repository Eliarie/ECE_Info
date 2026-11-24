-- Authenticated weekly topic refresh; existing saved topics remain readable.
begin;
create table public.account_topic_tracking (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.account_memberships(user_id) on delete cascade,
  device_id uuid not null,
  topic text not null,
  enabled boolean not null default true,
  version bigint not null default 1,
  last_checked_at timestamptz,
  last_attempt_at timestamptz,
  next_check_at timestamptz not null default now(),
  last_new_count integer not null default 0 check (last_new_count between 0 and 100),
  last_error_code text check (last_error_code in ('openalex_unavailable','invalid_saved_search','worker_error')),
  unique (user_id, topic),
  foreign key (device_id, topic) references public.user_research_topics(device_id, topic) on delete cascade
);
create index account_topic_tracking_due on public.account_topic_tracking(next_check_at) where enabled;
alter table public.account_topic_tracking enable row level security;
revoke all on public.account_topic_tracking from public, anon, authenticated;

create function public.list_my_topic_tracking() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := auth.uid();
  entitled boolean;
  result jsonb;
begin
  if account_id is null then raise insufficient_privilege using message = 'Sign in required'; end if;
  select coalesce(greatest(m.topic_expires_at,m.trial_expires_at)>clock_timestamp(),false) and exists(select 1 from public.commerce_settings where singleton and enabled)
    into entitled from public.account_memberships m where m.user_id=account_id;
  entitled := coalesce(entitled,false);
  select jsonb_build_object('active_count',count(*) filter(where t.enabled),'limit',3,
    'entitled',entitled,'topics',coalesce(jsonb_agg(jsonb_build_object(
      'topic',t.topic,'enabled',t.enabled,'paused',t.enabled and not entitled,
      'last_checked_at',t.last_checked_at,'next_check_at',t.next_check_at,
      'last_new_count',t.last_new_count,'last_error_code',t.last_error_code)
      order by t.next_check_at,t.topic),'[]'::jsonb)) into result
    from public.account_topic_tracking t where t.user_id=account_id;
  return result;
end;
$$;

create function public.set_topic_tracking(p_topic text,p_enabled boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := auth.uid();
  member public.account_memberships%rowtype;
  namespace uuid;
  saved jsonb;
  clean_topic text := btrim(p_topic);
begin
  if account_id is null then raise insufficient_privilege using message = 'Sign in required'; end if;
  if p_enabled is null or clean_topic is null or char_length(clean_topic) not between 1 and 80 then
    raise invalid_parameter_value using message='Invalid tracking request';
  end if;
  -- Every enable and disable for one account serializes on the same row.
  select * into member from public.account_memberships where user_id=account_id for update;
  if not p_enabled then
    update public.account_topic_tracking set enabled=false,version=version+1
      where user_id=account_id and topic=clean_topic and enabled;
    return public.list_my_topic_tracking();
  end if;
  if not exists(select 1 from public.commerce_settings where singleton and enabled) or member.user_id is null or coalesce(greatest(member.topic_expires_at,member.trial_expires_at)<=clock_timestamp(),true) then
    raise insufficient_privilege using message='Topic membership required';
  end if;
  select device_id into namespace from public.account_sync_namespaces where user_id=account_id;
  select data into saved from public.user_research_topics where device_id=namespace and topic=clean_topic;
  if saved is null or jsonb_typeof(saved->'queries') is distinct from 'array'
    or jsonb_typeof(saved->'papers') is distinct from 'array' then
    raise invalid_parameter_value using message='Save a research search first';
  end if;
  if jsonb_array_length(saved->'queries') not between 1 and 3 or jsonb_array_length(saved->'papers')=0
    or exists(select 1 from jsonb_array_elements(saved->'queries') q
      where jsonb_typeof(q) <> 'string' or char_length(btrim(q#>>'{}')) not between 1 and 300) then
    raise invalid_parameter_value using message='Save a research search first';
  end if;
  if exists(select 1 from public.account_topic_tracking where user_id=account_id and topic=clean_topic and enabled) then
    return public.list_my_topic_tracking();
  end if;
  if (select count(*) from public.account_topic_tracking where user_id=account_id and enabled)>=3 then
    raise check_violation using message='At most 3 tracked topics';
  end if;
  insert into public.account_topic_tracking(user_id,device_id,topic) values(account_id,namespace,clean_topic)
    on conflict(user_id,topic) do update set enabled=true,version=account_topic_tracking.version+1,
      next_check_at=now(),last_attempt_at=null,last_error_code=null;
  return public.list_my_topic_tracking();
end;
$$;

-- Same verifier as the existing digest worker. Never store or log plaintext credentials.
create function public.assert_topic_tracking_job(p_job_token text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_job_token is null or extensions.digest(p_job_token,'sha256') <>
    decode('bd073b99c92df076c69627efa9422040ddaea04ea3e652944106a6c559b2b67c','hex') then
    raise insufficient_privilege using message='Invalid job credential';
  end if;
end;
$$;
create function public.list_due_topic_tracking(p_job_token text,p_limit integer default 20) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare result jsonb;
begin
  perform public.assert_topic_tracking_job(p_job_token);
  select coalesce(jsonb_agg(jsonb_build_object('id',q.id,'version',q.version,
    'expected_updated_at',q.updated_at,'data',q.data)),'[]'::jsonb) into result
  from (select t.id,t.version,r.updated_at,r.data
    from public.account_topic_tracking t
    join public.account_memberships m on m.user_id=t.user_id
    join public.account_sync_namespaces n on n.user_id=t.user_id and n.device_id=t.device_id
    join public.user_research_topics r on r.device_id=t.device_id and r.topic=t.topic
    where exists(select 1 from public.commerce_settings where singleton and enabled) and t.enabled and t.next_check_at<=clock_timestamp()
      and (t.last_attempt_at is null or t.last_attempt_at<=clock_timestamp()-interval '1 day')
      and greatest(m.topic_expires_at,m.trial_expires_at)>clock_timestamp()
    order by t.next_check_at,t.id limit greatest(1,least(coalesce(p_limit,20),50))) q;
  return result;
end;
$$;

create function public.save_topic_tracking_result(p_job_token text,p_tracking_id uuid,
  p_expected_version bigint,p_expected_updated_at timestamptz,
  p_papers jsonb default null,p_error_code text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  tracking public.account_topic_tracking%rowtype;
  account_id uuid;
  entitled boolean;
  saved public.user_research_topics%rowtype;
  checked_at timestamptz := clock_timestamp();
  new_count integer;
begin
  perform public.assert_topic_tracking_job(p_job_token);
  select user_id into account_id from public.account_topic_tracking where id=p_tracking_id;
  -- Same lock order as toggles; entitlement is checked again after network I/O.
  select coalesce(greatest(m.topic_expires_at,m.trial_expires_at)>clock_timestamp(),false) and exists(select 1 from public.commerce_settings where singleton and enabled)
    into entitled from public.account_memberships m where user_id=account_id for update;
  select * into tracking from public.account_topic_tracking where id=p_tracking_id for update;
  if tracking.id is null or not tracking.enabled or not coalesce(entitled,false)
    or tracking.version is distinct from p_expected_version then
    return jsonb_build_object('saved',false,'reason','stale_or_paused');
  end if;
  select * into saved from public.user_research_topics
    where device_id=tracking.device_id and topic=tracking.topic for update;
  if saved.updated_at is distinct from p_expected_updated_at then
    return jsonb_build_object('saved',false,'reason','topic_changed');
  end if;
  if p_error_code is not null then
    if p_error_code not in ('openalex_unavailable','invalid_saved_search','worker_error') then
      raise invalid_parameter_value using message='Invalid error code';
    end if;
    update public.account_topic_tracking set last_error_code=p_error_code,last_attempt_at=checked_at,
      version=version+1 where id=p_tracking_id;
    return jsonb_build_object('saved',true,'status','error');
  end if;
  if p_papers is null or jsonb_typeof(p_papers)<>'array' then
    raise invalid_parameter_value using message='Invalid result';
  end if;
  if jsonb_array_length(p_papers)>100 or octet_length(p_papers::text)>380000
    or exists(select 1 from jsonb_array_elements(p_papers) p where jsonb_typeof(p)<>'object'
      or coalesce(p->>'key','') !~ '^[WD][0-9A-Za-z]+$') then
    raise invalid_parameter_value using message='Invalid papers';
  end if;
  select count(*) into new_count from jsonb_array_elements(p_papers) p where p->'is_new'='true'::jsonb;
  -- Review, queries, years, translations are preserved by the worker. Only the
  -- papers/search date/source change here; a job cannot replace the saved review.
  update public.user_research_topics set data=jsonb_set(jsonb_set(jsonb_set(data,
    '{papers}',p_papers),'{searched_at}',to_jsonb(checked_at)), '{source}','"openalex"'::jsonb),
    updated_at=checked_at where device_id=tracking.device_id and topic=tracking.topic;
  update public.account_topic_tracking set last_checked_at=checked_at,last_attempt_at=checked_at,
    next_check_at=checked_at+interval '7 days',last_new_count=new_count,last_error_code=null,
    version=version+1 where id=p_tracking_id;
  return jsonb_build_object('saved',true,'status','updated','new_count',new_count);
end;
$$;
revoke all on function public.list_my_topic_tracking(),public.set_topic_tracking(text,boolean),
  public.assert_topic_tracking_job(text),public.list_due_topic_tracking(text,integer),
  public.save_topic_tracking_result(text,uuid,bigint,timestamptz,jsonb,text) from public,anon,authenticated,service_role;
grant execute on function public.list_my_topic_tracking(),public.set_topic_tracking(text,boolean) to authenticated;
grant execute on function public.list_due_topic_tracking(text,integer),
  public.save_topic_tracking_result(text,uuid,bigint,timestamptz,jsonb,text) to anon;
commit;
notify pgrst,'reload schema';

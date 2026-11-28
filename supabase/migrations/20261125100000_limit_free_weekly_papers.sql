-- Free weekly readers receive only the first three source cards.
-- Full membership payloads and the public article library remain unchanged.
begin;
create or replace function public.get_readable_weekly_digest(p_week_start date default null) returns jsonb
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
    'article_count',item.article_count,'article_ids',(select coalesce(jsonb_agg(q.ref order by q.ordinality),'[]'::jsonb) from (select ref,ordinality from jsonb_array_elements(coalesce(to_jsonb(item.article_ids),'[]'::jsonb)) with ordinality as ids(ref,ordinality) order by ordinality limit 3) q),'access','preview',
    'summary_zh',left(regexp_replace(coalesce(item.summary_zh,''),'\[([^\]]+)\]\([^)]+\)','\1','g'),135),
    'summary_en',left(regexp_replace(coalesce(item.summary_en,''),'\[([^\]]+)\]\([^)]+\)','\1','g'),220),
    'highlights',coalesce((select jsonb_agg(jsonb_build_object('article_id',ref,'result_zh','','core_zh','',
      'result_en',null,'core_en',null)) from (select ref from jsonb_array_elements(coalesce(to_jsonb(item.article_ids),'[]'::jsonb)) with ordinality as ids(ref,ordinality) order by ordinality limit 3) limited),'[]'::jsonb));
  return result;
end;
$$;
commit;
notify pgrst,'reload schema';

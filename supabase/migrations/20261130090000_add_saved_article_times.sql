-- Favorites management: read each saved article with its save time, and remove
-- many saved articles in one call. Additive only; existing RPCs are unchanged.
begin;

create or replace function public.get_saved_articles_with_time(p_device_id uuid)
returns table(article_id uuid, saved_at timestamptz)
language plpgsql security definer set search_path = '' stable as $$
begin
  perform public.assert_sync_access(p_device_id);
  return query
    select saved.article_id, saved.created_at
    from public.user_saved_articles as saved
    where saved.device_id = p_device_id
    order by saved.created_at desc;
end;
$$;
revoke all on function public.get_saved_articles_with_time(uuid) from public;
grant execute on function public.get_saved_articles_with_time(uuid) to anon, authenticated;

create or replace function public.remove_saved_articles(p_device_id uuid, p_article_ids uuid[])
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  removed integer;
begin
  perform public.assert_sync_access(p_device_id);
  if p_article_ids is null or cardinality(p_article_ids) = 0 then return 0; end if;
  if cardinality(p_article_ids) > 1000 then
    raise invalid_parameter_value using message = 'At most 1000 articles per call';
  end if;
  delete from public.user_saved_articles as saved
  where saved.device_id = p_device_id and saved.article_id = any(p_article_ids);
  get diagnostics removed = row_count;
  return removed;
end;
$$;
revoke all on function public.remove_saved_articles(uuid, uuid[]) from public;
grant execute on function public.remove_saved_articles(uuid, uuid[]) to anon, authenticated;

commit;
notify pgrst, 'reload schema';

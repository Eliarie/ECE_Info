-- Website (policy/practice) data cleanup, 2026-12-02. Safe to run more than once.
-- Run in the Supabase SQL Editor; the last query should return 0 / 0 / 0.
begin;

-- 1. Retire the July two-argument cleanup function. Nothing calls it, and unlike
--    prune_expired_non_policy_articles it would also delete policy documents.
drop function if exists public.prune_unbookmarked_articles(integer, integer);

-- 2. Brookings events / people / podcast / video pages are not literature.
--    The scraper already skips these paths; remove the ones saved earlier.
delete from public.articles
where source_name = 'Brookings Institution'
  and source_url ~* '^https?://(www\.)?brookings\.edu/(events|people|podcast-episode|videos)/';

-- 3. International think-tank items are practice, not policy (the scraper saves
--    them as research_practice; a few early rows were saved as policy).
update public.articles
set module = 'research_practice'
where module = 'policy'
  and source_name in (
      'Brookings Institution',
      'Harvard Center on the Developing Child',
      'OMEP'
  );

commit;

select
    (select count(*)
       from pg_proc as p
       join pg_namespace as n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.proname = 'prune_unbookmarked_articles') as old_cleanup_functions_left,
    (select count(*)
       from public.articles
      where source_name = 'Brookings Institution'
        and source_url ~* '^https?://(www\.)?brookings\.edu/(events|people|podcast-episode|videos)/')
        as brookings_non_literature_left,
    (select count(*)
       from public.articles
      where module = 'policy'
        and source_name in ('Brookings Institution', 'Harvard Center on the Developing Child', 'OMEP'))
        as international_rows_still_policy;

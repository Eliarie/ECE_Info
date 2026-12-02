// Isolated synthetic PostgreSQL check for the 2026-12-02 website data cleanup.
// NODE_PATH=/path/to/node_modules node scripts/test_website_cleanup_sql.cjs
const { PGlite } = require('@electric-sql/pglite')
const { readFileSync } = require('node:fs')
const assert = require('node:assert/strict')
;(async () => {
  const db = new PGlite()
  await db.exec(`create role anon; create role authenticated; create role service_role;
  create table public.articles(id uuid primary key, source_name text not null, source_url text not null unique,
    module text not null, doi text);
  create table public.user_saved_articles(article_id uuid references public.articles(id) on delete cascade);
  create function public.prune_unbookmarked_articles(integer,integer) returns integer language sql as $$ select 0 $$;
  create function public.prune_expired_non_policy_articles(integer,integer,text) returns integer language sql as $$ select 0 $$;
  insert into public.articles values
    ('00000000-0000-4000-8000-000000000001','Brookings Institution','https://www.brookings.edu/events/city-solutions/','research_practice',null),
    ('00000000-0000-4000-8000-000000000002','Brookings Institution','https://www.brookings.edu/events/ai-in-the-nursery/','policy',null),
    ('00000000-0000-4000-8000-000000000003','Brookings Institution','https://www.brookings.edu/articles/pre-k-quality/','policy',null),
    ('00000000-0000-4000-8000-000000000004','Brookings Institution','https://www.brookings.edu/articles/childcare-costs/','research_practice',null),
    ('00000000-0000-4000-8000-000000000005','Harvard Center on the Developing Child','https://developingchild.harvard.edu/resources/briefs/x/','policy',null),
    ('00000000-0000-4000-8000-000000000006','教育部','https://www.moe.gov.cn/srcsite/A06/x.html','policy',null),
    ('00000000-0000-4000-8000-000000000007','Brookings Institution','https://www.brookings.edu/people/someone/','research_practice',null);
  insert into public.user_saved_articles values('00000000-0000-4000-8000-000000000002');`)
  const sql = readFileSync('supabase/migrations/20261202090000_clean_website_entries.sql', 'utf8')
  assert.ok(/^[\x00-\x7F]*$/.test(sql), 'SQL Editor file must be pure ASCII')
  const results = await db.exec(sql)
  const check = results[results.length - 1].rows[0]
  assert.deepEqual(
    { ...check },
    { old_cleanup_functions_left: 0, brookings_non_literature_left: 0, international_rows_still_policy: 0 },
  )
  const rows = (await db.query('select id, module from public.articles order by id')).rows
  assert.deepEqual(rows.map(r => [r.id.slice(-1), r.module]), [
    ['3', 'research_practice'], // Brookings article moved policy -> practice
    ['4', 'research_practice'],
    ['5', 'research_practice'], // Harvard moved as well
    ['6', 'policy'],            // domestic policy untouched
  ])
  // bookmark of a deleted event page cascades away
  assert.equal((await db.query('select count(*)::int v from public.user_saved_articles')).rows[0].v, 0)
  // the current cleanup function survives
  assert.equal((await db.query("select count(*)::int v from pg_proc where proname='prune_expired_non_policy_articles'")).rows[0].v, 1)
  // running it twice is harmless
  await db.exec(sql)
  assert.equal((await db.query('select count(*)::int v from public.articles')).rows[0].v, 4)
  console.log('website cleanup SQL: 6 checks passed')
})().catch(e => { console.error(e); process.exit(1) })

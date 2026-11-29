// Isolated synthetic PostgreSQL check: weekly cleanup keeps policies forever.
// NODE_PATH=/path/to/node_modules node scripts/test_policy_retention_sql.cjs
const { PGlite } = require('@electric-sql/pglite')
const { readFileSync } = require('node:fs')
const assert = require('node:assert/strict')
;(async () => {
  const db = new PGlite()
  await db.exec(`create role anon; create role authenticated; create role service_role;
  create schema extensions;
  -- Test-only digest shim; production uses pgcrypto, never this shim.
  create function extensions.digest(text,text) returns bytea language sql as $$
    select case when $1='test-cleanup' then decode('8419dd098c6f5411bc3c565e36fabd6f1382b7736776e372f5ccbbde085e16b4','hex') else decode('00','hex') end $$;
  create table public.articles(id uuid primary key, module text not null, published_at timestamptz, fetched_at timestamptz default now());
  create table public.user_saved_articles(article_id uuid references public.articles(id) on delete cascade);
  create function public.prune_unbookmarked_articles(integer,integer,text) returns integer language sql as $$ select 0 $$;
  insert into public.articles values
    ('00000000-0000-4000-8000-000000000001','policy',now()-interval '800 days'),
    ('00000000-0000-4000-8000-000000000002','research_practice',now()-interval '800 days'),
    ('00000000-0000-4000-8000-000000000003','research_frontier',now()-interval '400 days'),
    ('00000000-0000-4000-8000-000000000004','research_frontier',now()-interval '400 days'),
    ('00000000-0000-4000-8000-000000000005','research_frontier',now()-interval '10 days');
  insert into public.user_saved_articles values('00000000-0000-4000-8000-000000000004');`)
  // pgcrypto exists in production; PGlite lacks it, so the digest shim above stands in.
  const migration = readFileSync('supabase/migrations/20261130100000_keep_policies_in_cleanup.sql', 'utf8')
    .replace(/^create extension .*$/m, '')
  await db.exec(migration)
  const one = async (sql, params = []) => (await db.query(sql, params)).rows[0]
  await assert.rejects(() => one("select public.prune_expired_non_policy_articles(365,200,'wrong') v"), /invalid cleanup credential/)
  assert.equal((await one("select public.prune_expired_non_policy_articles(365,200,'test-cleanup') v")).v, 2)
  const left = (await db.query('select id, module from public.articles order by id')).rows.map(r => r.id.slice(-1))
  assert.deepEqual(left, ['1', '4', '5']) // old policy kept, bookmarked kept, fresh kept
  assert.equal((await one("select count(*)::int v from pg_proc where proname='prune_unbookmarked_articles'")).v, 0)
  console.log('policy retention SQL: 3 checks passed')
})().catch(e => { console.error(e); process.exit(1) })

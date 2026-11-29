// Isolated synthetic PostgreSQL checks for favorites save times and batch removal.
// NODE_PATH=/path/to/node_modules node scripts/test_saved_articles_sql.cjs
const { PGlite } = require('@electric-sql/pglite')
const { readFileSync } = require('node:fs')
const assert = require('node:assert/strict')
;(async () => {
  const db = new PGlite()
  const owner = '11111111-1111-4111-8111-111111111111'
  const stranger = '33333333-3333-4333-8333-333333333333'
  const device = '22222222-2222-4222-8222-222222222222'
  const a = ['aaaaaaaa-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000003']
  await db.exec(`create role anon; create role authenticated; create role service_role;
  create schema auth;
  create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('test.uid',true),'')::uuid $$;
  create function auth.role() returns text language sql as $$ select 'authenticated' $$;
  create table public.articles(id uuid primary key);
  create table public.user_saved_articles(device_id uuid not null, article_id uuid not null references public.articles(id) on delete cascade, created_at timestamptz not null default now(), primary key(device_id, article_id));
  create table public.account_sync_namespaces(user_id uuid primary key, device_id uuid);
  -- Same body as production (20261116090000_add_account_sync.sql).
  create function public.assert_sync_access(p_device_id uuid) returns void language plpgsql security definer set search_path = '' as $$
  begin
    if exists (select 1 from public.account_sync_namespaces where device_id = p_device_id and user_id is distinct from auth.uid())
      and coalesce(auth.role(), '') <> 'service_role' then
      raise insufficient_privilege using message = 'This data belongs to another account';
    end if;
  end; $$;
  insert into public.account_sync_namespaces values('${owner}','${device}');
  insert into public.articles values('${a[0]}'),('${a[1]}'),('${a[2]}');
  insert into public.user_saved_articles values
    ('${device}','${a[0]}', now() - interval '100 days'),
    ('${device}','${a[1]}', now() - interval '3 days'),
    ('${device}','${a[2]}', now());`)
  await db.exec(readFileSync('supabase/migrations/20261130090000_add_saved_article_times.sql', 'utf8'))
  const as = (uid) => db.exec(`set test.uid='${uid}'`)

  await as(owner)
  const rows = (await db.query('select * from public.get_saved_articles_with_time($1)', [device])).rows
  assert.deepEqual(rows.map((r) => r.article_id), [a[2], a[1], a[0]]) // newest first
  assert.ok(rows.every((r) => r.saved_at instanceof Date))

  await as(stranger)
  await assert.rejects(() => db.query('select * from public.get_saved_articles_with_time($1)', [device]), /another account/)
  await assert.rejects(() => db.query('select public.remove_saved_articles($1,$2) v', [device, [a[0]]]), /another account/)

  await as(owner)
  assert.equal((await db.query('select public.remove_saved_articles($1,$2) v', [device, []])).rows[0].v, 0)
  assert.equal((await db.query('select public.remove_saved_articles($1,$2) v', [device, [a[0], a[1], 'aaaaaaaa-0000-4000-8000-000000000009']])).rows[0].v, 2)
  const left = (await db.query('select article_id from public.user_saved_articles')).rows.map((r) => r.article_id)
  assert.deepEqual(left, [a[2]])
  const tooMany = Array.from({ length: 1001 }, () => a[2])
  await assert.rejects(() => db.query('select public.remove_saved_articles($1,$2) v', [device, tooMany]), /At most 1000/)
  // Articles themselves are never touched by removing favorites.
  assert.equal((await db.query('select count(*)::int v from public.articles')).rows[0].v, 3)
  console.log('saved articles SQL: 9 checks passed')
})().catch((error) => { console.error(error); process.exit(1) })

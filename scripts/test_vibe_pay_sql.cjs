// Isolated synthetic PostgreSQL validation. Never contacts a payment provider or production.
// NODE_PATH=/path/to/node_modules node scripts/test_vibe_pay_sql.cjs
const { PGlite } = require('@electric-sql/pglite')
const path = require('node:path'), fs = require('node:fs'), crypto = require('node:crypto'), assert = require('node:assert/strict')
const { pgcrypto } = require(path.join(path.dirname(require.resolve('@electric-sql/pglite')), 'contrib/pgcrypto.cjs'))
const db = new PGlite({ extensions: { pgcrypto } })
const PLUS = 'DIRECT_5deb1754176f3999b21113e04ae0eedc', PRO = 'DIRECT_08595680b4623f9d982ce509c8ceadfb'
const TOKEN = 'synthetic-vibe-server-token', JOB = 'synthetic-topic-worker-token'
const tokenHash = crypto.createHash('sha256').update(TOKEN).digest('hex'), jobHash = crypto.createHash('sha256').update(JOB).digest('hex')
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const q = (sql, args=[]) => db.query(sql,args)
const scalar = async(sql,args=[]) => Object.values((await q(sql,args)).rows[0])[0]
const owner = () => db.exec('reset role')
async function as(n,role='authenticated') { await owner(); await q("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.role',$2,false)",[n?id(n):'',role]); await db.exec(`set role ${role}`) }
const deny = (sql,args=[]) => assert.rejects(()=>q(sql,args))
let tick=Date.now()-1000
function observed() { tick=Math.max(tick+5,Date.now()); return new Date(tick).toISOString() }
const from = new Date(Date.now()-86400000).toISOString(), until = new Date(Date.now()+29*86400000).toISOString()
function input(decision='ALLOW',extra={}) { return { token:TOKEN,product:PRO,observed:observed(),request:crypto.randomUUID(),decision,from:decision==='ALLOW'?from:null,until:decision==='ALLOW'?until:null,trace:'fixture-trace',...extra } }
const sync = data => scalar('select public.sync_my_vibe_pay_entitlement($1,$2,$3,$4,$5,$6,$7,$8)',[data.token,data.product,data.observed,data.request,data.decision,data.from,data.until,data.trace])
const count = table => scalar(`select count(*)::integer from public.${table}`)
let passed=0
async function check(name,fn) { await owner(); await fn(); passed++; console.log('PASS '+name) }
;(async()=>{
  await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(bucket_id text,name text);
    create schema auth;create schema extensions;create extension pgcrypto with schema extensions;
    create table auth.users(id uuid primary key,email text unique,created_at timestamptz not null default now(),email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create function auth.role() returns text language sql as $$select current_setting('request.jwt.claim.role',true)$$;
    grant usage on schema auth,extensions to anon,authenticated,service_role;
    grant execute on function auth.uid(),auth.role() to anon,authenticated,service_role;
    create table public.articles(id uuid primary key default gen_random_uuid(),published_at timestamptz,fetched_at timestamptz default now());
    create table public.user_research_topics(device_id uuid,topic text,data jsonb,created_at timestamptz default now(),updated_at timestamptz default now(),primary key(device_id,topic));
    create table public.account_sync_namespaces(user_id uuid primary key,device_id uuid);`)
  for(const file of ['supabase/migrations/20261122090000_add_membership_commerce.sql','supabase/migrations/20261123090000_activate_memberships.sql',
    'supabase/migrations/20261123091000_add_topic_tracking.sql','scripts/migrate_add_weekly_digests.sql',
    'supabase/migrations/20261124093000_protect_weekly_digests.sql','supabase/migrations/20261125100000_limit_free_weekly_papers.sql',
    'supabase/migrations/20261129120000_add_manual_membership_payments.sql','supabase/migrations/20261129121000_pin_payment_calendar_timezone.sql',
    'supabase/migrations/20261129130000_add_vibe_pay_entitlements.sql',
    'supabase/migrations/20261123092000_add_document_delivery.sql',
    'supabase/migrations/20261209110000_add_site_admin_access.sql',
    'supabase/migrations/20261223060000_restore_trial_after_payment_lookup.sql']) {
    let source=fs.readFileSync(file,'utf8')
    if(file.endsWith('20261123091000_add_topic_tracking.sql')) source=source.replace(/decode\('[a-f0-9]{64}','hex'\)/g,`decode('${jobHash}','hex')`)
    await db.exec(source)
  }
  for(let n=1;n<=11;n++) await q('insert into auth.users(id,email,email_confirmed_at) values($1,$2,$3)',[id(n),`vibe${n}@example.com`,n===3?null:new Date().toISOString()])
  await q("update public.commerce_settings set enabled=true,referral_enabled=true,trial_eligible_from=now()+interval '1 day'")
  await q("insert into public.membership_payment_admins values('vibe9@example.com')")
  await q("insert into public.weekly_digests(week_start,week_end,summary_zh,article_count) values('2026-11-23','2026-11-29','PAID_FIXTURE_TEXT',0),('2026-11-16','2026-11-22','OLDER_PAID_FIXTURE',0)")
  let first, delivery
  await check('public configuration is disabled by default and never reveals token hashes',async()=>{
    await as(null,'anon');const status=await scalar('select public.get_vibe_pay_status()');assert.equal(status.enabled,false);assert.deepEqual(Object.keys(status).sort(),['enabled','products'])
    assert.equal(status.products.map(row=>`${row.plan}:${row.product_id}`).join(','),`topic:${PRO},weekly:${PLUS}`)
    await deny('select public.sync_my_vibe_pay_entitlement($1,$2,now(),$3,\'ALLOW\',now(),now()+interval \'1 month\',null)',[TOKEN,PRO,crypto.randomUUID()])
    await owner();await deny("insert into public.vibe_pay_products values('DIRECT_other','weekly')");await deny(`update public.vibe_pay_products set plan='topic' where product_id='${PLUS}'`)
    await owner();await q("update public.vibe_pay_settings set enabled=true,sync_secret_hash=decode($1,'hex')",[tokenHash])
  })
  await check('anonymous, unverified and bad-token syncs cannot create memberships or checks',async()=>{
    await as(3);await assert.rejects(()=>sync(input()))
    await as(1);await assert.rejects(()=>sync(input('ALLOW',{token:'wrong'})));await assert.rejects(()=>sync(input('ALLOW',{token:null})))
    await owner();assert.equal(await count('account_memberships'),0);assert.equal(await count('vibe_pay_checks'),0)
  })
  await check('only a signed current-account observation grants the independent Pro source',async()=>{
    await as(1);first=input();const result=await sync(first);assert.equal(result.saved,true);assert.equal(result.stale,false);assert.equal(new Date(result.expires_at).toISOString(),until);delivery=result.fulfilled_at
    const summary=await scalar('select public.get_membership_summary()');assert.equal(summary.plan,'topic');assert.equal(new Date(summary.expires_at).toISOString(),until)
    await owner();const member=(await q('select * from public.account_memberships where user_id=$1',[id(1)])).rows[0];assert.equal(member.topic_expires_at,null);assert.equal(member.weekly_expires_at,null);assert.equal(member.trial_expires_at,null)
  })
  await check('a verified Vibe Pro can read full and past weekly issues through the real protected RPC',async()=>{
    await as(1);assert.equal(await scalar('select public.can_read_full_weekly_digests()'),true);const issue=await scalar("select public.get_readable_weekly_digest('2026-11-16')");assert.equal(issue.access,'full');assert.equal(issue.summary_zh,'OLDER_PAID_FIXTURE')
    await as(2);assert.equal(await scalar('select public.can_read_full_weekly_digests()'),false);await deny("select public.get_readable_weekly_digest('2026-11-16')")
  })
  await check('same request and unchanged entitlement refreshes do not add time or duplicate fulfillment history',async()=>{
    await as(1);let result=await sync(first);assert.equal(result.fulfilled_at,delivery);result=await sync(input());assert.equal(result.fulfilled_at,delivery);assert.equal(new Date(result.expires_at).toISOString(),until)
    await owner();assert.equal(await count('vibe_pay_checks'),1);assert.equal(await count('vibe_pay_sync_requests'),2);assert.equal(await count('membership_events'),0)
  })
  await check('a reused request ID cannot change parameters or cross account ownership',async()=>{
    await as(1);await assert.rejects(()=>sync({...first,decision:'DENY',from:null,until:null}));await as(2);await assert.rejects(()=>sync(first))
    await owner();assert.equal(await scalar('select count(*)::integer from public.account_memberships where user_id=$1',[id(2)]),0)
  })
  await check('DENY removes only the Vibe source and blocks full weekly access for an otherwise free user',async()=>{
    await as(1);await sync(input('DENY'));assert.equal((await scalar('select public.get_membership_summary()')).plan,'free');assert.equal(await scalar('select public.can_read_full_weekly_digests()'),false)
    await owner();assert.equal(await scalar('select vibe_topic_expires_at from public.account_memberships where user_id=$1',[id(1)]),null)
  })
  await check('older ALLOW and request replays cannot overwrite a newer denial',async()=>{
    await as(1);const stale=await sync(first);assert.equal(stale.stale,true);assert.equal(stale.saved,false);assert.equal(stale.expires_at,null)
    await owner();assert.equal(await scalar('select decision from public.vibe_pay_entitlements where owner_id=$1',[id(1)]),'DENY')
  })
  await check('manual weekly, manual Pro and registration trial survive official-source denial',async()=>{
    await q("insert into public.account_memberships(user_id,topic_expires_at,weekly_expires_at,trial_started_at,trial_expires_at) values($1,now()+interval '5 days',now()+interval '7 days',now()-interval '1 day',now()+interval '2 days')",[id(4)])
    const before=(await q('select topic_expires_at,weekly_expires_at,trial_started_at,trial_expires_at from public.account_memberships where user_id=$1',[id(4)])).rows[0]
    await as(4);await sync(input());await sync(input('PURCHASE_REQUIRED'));assert.equal((await scalar('select public.get_membership_summary()')).plan,'topic')
    await owner();const after=(await q('select topic_expires_at,weekly_expires_at,trial_started_at,trial_expires_at from public.account_memberships where user_id=$1',[id(4)])).rows[0];assert.deepEqual(after,before)
  })
  await check('invalid, future, expired, overlong and stale observation windows never grant new access',async()=>{
    await as(2)
    for(const extra of [{from:null},{until:null},{from:new Date(Date.now()+60000).toISOString()},{until:new Date(Date.now()-60000).toISOString()},
      {until:new Date(Date.now()+400*86400000).toISOString()},{observed:new Date(Date.now()-6*60000).toISOString()},
      {observed:new Date(Date.now()+2*60000).toISOString()},{decision:'UNKNOWN'},{trace:'x'.repeat(129)}])await assert.rejects(()=>sync(input('ALLOW',extra)))
    await assert.rejects(()=>sync(input('DENY',{from,until})))
    await owner();assert.equal(await scalar('select count(*)::integer from public.account_memberships where user_id=$1',[id(2)]),0)
  })
  await check('a purchase stamped a few seconds ahead by the provider clock is still delivered',async()=>{
    await as(7);const result=await sync(input('ALLOW',{from:new Date(Date.now()+10000).toISOString()}))
    assert.equal(result.saved,true);assert.ok(result.fulfilled_at);assert.equal((await scalar('select public.get_membership_summary()')).plan,'topic')
  })
  await check('a yearly pack window is delivered with its exact provider expiry',async()=>{
    await as(8);const yearUntil=new Date(Date.now()+364*86400000).toISOString();const result=await sync(input('ALLOW',{until:yearUntil}))
    assert.equal(Date.parse(result.expires_at),Date.parse(yearUntil));assert.equal((await scalar('select public.get_membership_summary()')).plan,'topic')
  })
  await check('Plus grants full weekly issues but never Pro topic tracking',async()=>{
    await as(10);const result=await sync(input('ALLOW',{product:PLUS}));assert.equal(result.saved,true);assert.ok(result.fulfilled_at)
    const summary=await scalar('select public.get_membership_summary()');assert.equal(summary.plan,'weekly');assert.equal(Date.parse(summary.expires_at),Date.parse(until))
    assert.equal(await scalar('select public.can_read_full_weekly_digests()'),true);assert.equal((await scalar("select public.get_readable_weekly_digest('2026-11-16')")).access,'full')
    assert.equal((await scalar('select public.list_my_topic_tracking()')).entitled,false)
    await owner();const member=(await q('select vibe_weekly_expires_at,vibe_topic_expires_at from public.account_memberships where user_id=$1',[id(10)])).rows[0];assert.equal(new Date(member.vibe_weekly_expires_at).toISOString(),until);assert.equal(member.vibe_topic_expires_at,null)
  })
  await check('Plus and Pro are recorded separately; a Plus denial never removes Pro',async()=>{
    await as(11);const proUntil=new Date(Date.now()+60*86400000).toISOString()
    await sync(input('ALLOW',{product:PLUS}));await sync(input('ALLOW',{until:proUntil}))
    let summary=await scalar('select public.get_membership_summary()');assert.equal(summary.plan,'topic');assert.equal(Date.parse(summary.expires_at),Date.parse(proUntil))
    await sync(input('PURCHASE_REQUIRED',{product:PLUS}));summary=await scalar('select public.get_membership_summary()');assert.equal(summary.plan,'topic');assert.equal(await scalar('select public.can_read_full_weekly_digests()'),true)
    await sync(input('DENY'));assert.equal((await scalar('select public.get_membership_summary()')).plan,'free')
    await owner();const rows=(await q('select product_id,decision from public.vibe_pay_entitlements where owner_id=$1 order by product_id',[id(11)])).rows;assert.equal(rows.map(row=>row.product_id+':'+row.decision).join(','),`${PRO}:DENY,${PLUS}:PURCHASE_REQUIRED`)
    await as(11);const list=await scalar('select public.list_vibe_pay_checks()');assert.ok(list.rows.some(row=>row.plan==='weekly'));assert.ok(list.rows.some(row=>row.plan==='topic'))
  })
  await check('unknown products and request IDs reused across products are rejected',async()=>{
    await as(2);await assert.rejects(()=>sync(input('ALLOW',{product:'DIRECT_unknown'})));await assert.rejects(()=>sync(input('ALLOW',{product:null})))
    await as(11);const attempt=input('PURCHASE_REQUIRED',{product:PLUS});await sync(attempt);await assert.rejects(()=>sync({...attempt,product:PRO}))
    await owner();assert.equal(await scalar('select count(*)::integer from public.account_memberships where user_id=$1',[id(2)]),0)
  })
  await check('delivery/audit write failure rolls back source, request, entitlement and membership creation; retry succeeds once',async()=>{
    const attempt=input();await db.exec("create function public.fixture_vibe_failure() returns trigger language plpgsql as $$begin raise exception 'synthetic audit write failure'; end$$;create trigger fixture_fail_vibe before insert on public.vibe_pay_checks for each row execute function public.fixture_vibe_failure()")
    await as(5);await assert.rejects(()=>sync(attempt));await owner();assert.equal(await scalar('select count(*)::integer from public.account_memberships where user_id=$1',[id(5)]),0);assert.equal(await scalar('select count(*)::integer from public.vibe_pay_sync_requests where id=$1',[attempt.request]),0)
    await db.exec('drop trigger fixture_fail_vibe on public.vibe_pay_checks;drop function public.fixture_vibe_failure()');await as(5);await sync(attempt);await sync(attempt)
    await owner();assert.equal(await scalar('select count(*)::integer from public.vibe_pay_checks where owner_id=$1',[id(5)]),1)
  })
  await check('disabling new provider synchronization preserves already attested rights until their exact expiry',async()=>{
    await q('update public.vibe_pay_settings set enabled=false');await as(5);assert.equal((await scalar('select public.get_vibe_pay_status()')).enabled,false);assert.equal((await scalar('select public.get_membership_summary()')).plan,'topic');await assert.rejects(()=>sync(input('DENY')))
    await owner();await q('update public.vibe_pay_settings set enabled=true');await q("update public.account_memberships set vibe_topic_expires_at=clock_timestamp()-interval '1 millisecond' where user_id=$1",[id(5)]);await as(5);assert.equal((await scalar('select public.get_membership_summary()')).plan,'free');assert.equal(await scalar('select public.can_read_full_weekly_digests()'),false)
  })
  await check('official Pro permits exactly three saved tracking topics and due worker writes',async()=>{
    await as(1);await sync(input());await owner();await q('insert into public.account_sync_namespaces values($1,$2)',[id(1),id(101)])
    for(let n=1;n<=4;n++)await q('insert into public.user_research_topics(device_id,topic,data) values($1,$2,$3)',[id(101),'vibe-topic-'+n,{queries:['preschool play'],papers:[{key:'W1'}],review:{text:'preserve'}}])
    await as(1);for(let n=1;n<=3;n++)await scalar('select public.set_topic_tracking($1,true)',['vibe-topic-'+n]);await deny("select public.set_topic_tracking('vibe-topic-4',true)")
    const mine=await scalar('select public.list_my_topic_tracking()');assert.equal(mine.entitled,true);assert.equal(mine.active_count,3)
    await as(null,'anon');const due=await scalar('select public.list_due_topic_tracking($1,20)',[JOB]);assert.equal(due.length,3)
    const target=due[0];const saved=await scalar('select public.save_topic_tracking_result($1,$2,$3,$4,$5)',[JOB,target.id,target.version,target.expected_updated_at,[{key:'W1'},{key:'W2',is_new:true}]]);assert.equal(saved.saved,true)
  })
  await check('signed denial pauses retained tracking topics and prevents stale background writes',async()=>{
    await as(null,'anon');const due=await scalar('select public.list_due_topic_tracking($1,20)',[JOB]);assert.ok(due.length>0);const target=due[0]
    await as(1);await sync(input('DENY'));const mine=await scalar('select public.list_my_topic_tracking()');assert.equal(mine.entitled,false);assert.equal(mine.active_count,3);assert.ok(mine.topics.every(row=>row.paused));await deny("select public.set_topic_tracking('vibe-topic-4',true)")
    await as(null,'anon');assert.equal((await scalar('select public.list_due_topic_tracking($1,20)',[JOB])).length,0);const saved=await scalar('select public.save_topic_tracking_result($1,$2,$3,$4,$5)',[JOB,target.id,target.version,target.expected_updated_at,[{key:'W3'}]]);assert.equal(saved.saved,false)
  })
  await check('site-wide administrator gets ongoing Pro and both admin panels; removing the grant restores the underlying plan',async()=>{
    await as(2)
    await deny('update public.account_memberships set admin_access=true')
    await deny('select public.list_document_requests(true)')
    await as(9)
    assert.equal(await scalar('select public.is_membership_payment_admin()'),true)
    assert.equal(await scalar('select public.is_document_admin()'),false)
    assert.equal((await scalar('select public.get_membership_summary()')).plan,'free')

    await owner()
    await q('insert into public.account_memberships(user_id,admin_access) values($1,true)',[id(2)])
    await q('insert into public.account_sync_namespaces values($1,$2)',[id(2),id(102)])
    await q('insert into public.user_research_topics(device_id,topic,data) values($1,$2,$3)',[id(102),'staff-topic',{queries:['preschool play'],papers:[{key:'W1'}]}])
    await as(2)
    const summary=await scalar('select public.get_membership_summary()')
    assert.equal(summary.plan,'topic')
    assert.equal(summary.admin_access,true)
    assert.equal(summary.expires_at,null)
    assert.equal(await scalar('select public.can_read_full_weekly_digests()'),true)
    assert.equal(await scalar('select public.is_membership_payment_admin()'),true)
    assert.equal(await scalar('select public.is_document_admin()'),true)
    assert.deepEqual(await scalar('select public.list_document_requests(true)'),[])
    const tracking=await scalar("select public.set_topic_tracking('staff-topic',true)")
    assert.equal(tracking.active_count,1)

    await sync(input('DENY'))
    assert.equal((await scalar('select public.get_membership_summary()')).admin_access,true)
    await owner()
    const trackingId=await scalar('select id from public.account_topic_tracking where user_id=$1',[id(2)])
    await as(null,'anon')
    const due=(await scalar('select public.list_due_topic_tracking($1,20)',[JOB])).find(item=>item.id===trackingId)
    assert.ok(due)
    const saved=await scalar('select public.save_topic_tracking_result($1,$2,$3,$4,$5)',[JOB,due.id,due.version,due.expected_updated_at,[{key:'W2',is_new:true}]])
    assert.equal(saved.saved,true)

    await owner()
    await q('update public.account_memberships set admin_access=false where user_id=$1',[id(2)])
    await as(2)
    assert.equal((await scalar('select public.get_membership_summary()')).plan,'free')
    assert.equal(await scalar('select public.can_read_full_weekly_digests()'),false)
    assert.equal((await scalar('select public.list_my_topic_tracking()')).entitled,false)
    assert.equal(await scalar('select public.is_membership_payment_admin()'),false)
    assert.equal(await scalar('select public.is_document_admin()'),false)
  })
  await check('frontends cannot read token metadata, overwrite sources, edit history or fabricate audit rows',async()=>{
    for(const role of ['anon','authenticated']){await as(role==='anon'?null:1,role);for(const sql of ['select * from public.vibe_pay_settings','select * from public.vibe_pay_products','select * from public.vibe_pay_entitlements','select * from public.vibe_pay_sync_requests','select * from public.vibe_pay_checks','update public.account_memberships set vibe_topic_expires_at=now()+interval \'1 year\'','update public.account_memberships set vibe_weekly_expires_at=now()+interval \'1 year\'','delete from public.vibe_pay_checks'])await deny(sql)}
    await as(9);await deny('delete from public.vibe_pay_checks');await deny('select * from public.vibe_pay_settings')
  })
  await check('history is owner scoped; admin search is paginated and does not reveal email to ordinary users',async()=>{
    await as(1);let list=await scalar('select public.list_vibe_pay_checks()');assert.ok(list.total>0);assert.ok(list.rows.every(row=>row.account_id===id(1)&&row.account_email===null));await deny('select public.list_vibe_pay_checks(true)')
    await owner();await q("insert into public.vibe_pay_checks(owner_id,product_id,decision,checked_at,trace_id) select $1,'DIRECT_08595680b4623f9d982ce509c8ceadfb','DENY',clock_timestamp(),'pagination-fixture' from generate_series(1,52)",[id(6)])
    await as(9);list=await scalar("select public.list_vibe_pay_checks(true,'vibe6@example.com',0)");assert.equal(list.total,52);assert.equal(list.rows.length,50);assert.ok(list.rows.every(row=>row.account_email==='vibe6@example.com'))
    list=await scalar("select public.list_vibe_pay_checks(true,'vibe6@example.com',50)");assert.equal(list.rows.length,2)
    await as(1);assert.equal((await scalar("select public.list_vibe_pay_checks(false,'vibe6@example.com')")).total,0)
  })
  await check('entitlement attestation never fabricates a payment order or first-paid invitation reward',async()=>{
    assert.equal(await count('membership_payment_requests'),0);assert.equal(await count('membership_events'),0);assert.equal(await count('membership_referrals'),0)
    const rows=(await q("select proname,proconfig from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and proname in ('sync_my_vibe_pay_entitlement','get_vibe_pay_status','list_vibe_pay_checks')")).rows;assert.equal(rows.length,3);assert.ok(rows.every(row=>row.proconfig.includes('search_path=""')))
  })
  await check('checkout first preserves the registration trial, existing purchase and referral code',async()=>{
    await q("update public.commerce_settings set trial_eligible_from=now()-interval '10 days'")
    await q('insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())',[id(12),'checkout-first@example.com'])
    const expectedTrial = await scalar("select to_jsonb(created_at+interval '3 days') from auth.users where id=$1",[id(12)])
    await as(12)
    await sync(input('PURCHASE_REQUIRED'))
    await sync(input('ALLOW',{product:PLUS}))
    const before = await scalar('select public.get_membership_summary()')
    assert.equal(before.plan,'weekly')
    assert.equal(before.trial_expires_at,null)
    const after = await scalar('select public.initialize_membership()')
    assert.equal(after.plan,'topic')
    assert.equal(after.trial_expires_at,expectedTrial)
    assert.equal(after.referral_code,before.referral_code)
    assert.equal((await scalar("select public.get_readable_weekly_digest('2026-11-16')")).access,'full')
    assert.deepEqual(await scalar('select public.initialize_membership()'),after)
    await owner()
    assert.equal(await scalar('select vibe_weekly_expires_at=$2::timestamptz from public.account_memberships where user_id=$1',[id(12),until]),true)
    assert.equal(await scalar("select count(*)::int from public.membership_events where user_id=$1 and kind='trial'",[id(12)]),1)
  })
  await check('checkout first cannot restart an expired trial or qualify an older account',async()=>{
    for(const [number,days] of [[13,5],[14,15]]) {
      await owner()
      await q("insert into auth.users(id,email,created_at,email_confirmed_at) values($1,$2,now()-make_interval(days=>$3),now())",
        [id(number),`older-${number}@example.com`,days])
      const expectedTrial = await scalar("select to_jsonb(created_at+interval '3 days') from auth.users where id=$1",[id(number)])
      await as(number)
      await sync(input('PURCHASE_REQUIRED'))
      const summary = await scalar('select public.initialize_membership()')
      assert.equal(summary.plan,'free')
      assert.equal(summary.trial_remaining_days,0)
      if (number===13) assert.equal(summary.trial_expires_at,expectedTrial)
      else assert.equal(summary.trial_expires_at,null)
    }
  })
  console.log(JSON.stringify({passed,environment:'synthetic isolated PGlite; no production, funds, provider callbacks or multi-connection concurrency'}))
})().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>db.close())

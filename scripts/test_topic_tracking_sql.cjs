// Isolated synthetic PostgreSQL checks. Install @electric-sql/pglite, then
// NODE_PATH=/path/to/node_modules node scripts/test_topic_tracking_sql.cjs
const { PGlite } = require('@electric-sql/pglite')
const { readFileSync } = require('node:fs')
const assert = require('node:assert/strict')
;(async () => {
 const db = new PGlite()
 const user = '11111111-1111-4111-8111-111111111111'
 const device = '22222222-2222-4222-8222-222222222222'
 await db.exec(`create role anon; create role authenticated; create role service_role;
 create schema auth; create schema extensions;
 create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('test.uid',true),'')::uuid $$;
 create table auth.users(id uuid primary key);
 create table public.commerce_settings(singleton boolean primary key,enabled boolean);
 create table public.account_memberships(user_id uuid primary key,topic_expires_at timestamptz,trial_expires_at timestamptz);
 create table public.account_sync_namespaces(user_id uuid primary key,device_id uuid);
 create table public.user_research_topics(device_id uuid,topic text,data jsonb,updated_at timestamptz default now(),primary key(device_id,topic));
 -- Test-only digest shim; production uses pgcrypto, never this shim.
 create function extensions.digest(text,text) returns bytea language sql as $$ select case when $1='test-job' then decode('bd073b99c92df076c69627efa9422040ddaea04ea3e652944106a6c559b2b67c','hex') else decode('00','hex') end $$;
 insert into auth.users values('${user}');
 insert into public.commerce_settings values(true,true);
 insert into public.account_memberships values('${user}',now()+interval '3 days',null);
 insert into public.account_sync_namespaces values('${user}','${device}');
 set test.uid='${user}';`)
 await db.exec(readFileSync('supabase/migrations/20261123091000_add_topic_tracking.sql','utf8'))
 const scalar = async (sql, params=[]) => (await db.query(sql,params)).rows[0].v
 for (let i=1;i<=4;i++) await db.query('insert into public.user_research_topics values($1,$2,$3,now())',[device,'topic'+i,{queries:['preschool play'],papers:[{key:'W1'}],review:{overview:'keep'}}])
 for(let i=1;i<=3;i++) await scalar('select public.set_topic_tracking($1,true) v',['topic'+i])
 await assert.rejects(()=>scalar("select public.set_topic_tracking('topic4',true) v"),/At most 3/)
 let due = await scalar("select public.list_due_topic_tracking('test-job',20) v")
 assert.equal(due.length,3)
 await db.exec('update public.commerce_settings set enabled=false')
 assert.equal((await scalar("select public.list_due_topic_tracking('test-job',20) v")).length,0)
 assert.equal((await scalar('select public.list_my_topic_tracking() v')).topics[0].paused,true)
 await assert.rejects(()=>scalar("select public.set_topic_tracking('topic4',true) v"),/membership required/)
 const target=due[0]
 const save=(version=target.version,updated=target.expected_updated_at)=>scalar("select public.save_topic_tracking_result('test-job',$1,$2,$3,$4) v",[target.id,version,updated,[{key:'W1',is_new:false},{key:'W2',is_new:true}]])
 assert.equal((await save()).saved,false)
 await db.exec('update public.commerce_settings set enabled=true')
 assert.equal((await save(target.version,'2000-01-01T00:00:00Z')).reason,'topic_changed')
 assert.equal((await save()).new_count,1)
 assert.equal((await save()).saved,false) // replay must not write twice
 assert.equal((await scalar("select public.list_due_topic_tracking('test-job',20) v")).length,2)
 assert.equal((await scalar("select data v from public.user_research_topics where data->'papers' @> '[{\"key\":\"W2\"}]'")).review.overview,'keep')
 const remaining=await scalar("select public.list_due_topic_tracking('test-job',20) v")
 const failed=remaining[0]
 const failedBefore=await scalar(`select jsonb_build_object('last',last_checked_at,'next',next_check_at) v from public.account_topic_tracking where id=$1`,[failed.id])
 await scalar("select public.save_topic_tracking_result('test-job',$1,$2,$3,null,'openalex_unavailable') v",[failed.id,failed.version,failed.expected_updated_at])
 const failedAfter=await scalar(`select jsonb_build_object('last',last_checked_at,'next',next_check_at) v from public.account_topic_tracking where id=$1`,[failed.id])
 assert.deepEqual(failedAfter,failedBefore) // failed query never advances successful schedule
 assert.equal((await scalar("select public.list_due_topic_tracking('test-job',20) v")).length,1) // retry after 1 day
 const next=remaining[1]
 const nextTopic=await scalar('select topic v from public.account_topic_tracking where id=$1',[next.id])
 await scalar('select public.set_topic_tracking($1,false) v',[nextTopic])
 assert.equal((await scalar("select public.save_topic_tracking_result('test-job',$1,$2,$3,$4) v",[next.id,next.version,next.expected_updated_at,[]])).saved,false)
 await scalar('select public.set_topic_tracking($1,true) v',[nextTopic])

 await db.exec("update public.account_memberships set topic_expires_at=now()-interval '1 second'")
 assert.equal((await scalar("select public.list_due_topic_tracking('test-job',20) v")).length,0)
 assert.equal((await scalar("select public.save_topic_tracking_result('test-job',$1,$2,$3,$4) v",[next.id,next.version,next.expected_updated_at,[]])).saved,false)
 await scalar("select public.set_topic_tracking('topic1',false) v") // disable allowed on expiry
 assert.equal(await scalar('select count(*)::int v from public.user_research_topics'),4)
 await assert.rejects(()=>scalar("select public.list_due_topic_tracking('bad-token',20) v"),/credential/)
 await db.exec('set role anon')
 await assert.rejects(()=>db.query('select * from public.account_topic_tracking'),/permission denied/)
 await assert.rejects(()=>scalar('select public.list_my_topic_tracking() v'),/permission denied/)
 await db.close()
 console.log('PASS: 3-topic cap, settings/expiry gates, review preservation, stale/replay, disable, RLS/RPC grants')
})().catch(error=>{console.error(error);process.exitCode=1})

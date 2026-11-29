// Synthetic isolated SQL tests. No production accounts or funds are touched.
// NODE_PATH=/path/to/node_modules node scripts/test_manual_payments.cjs
const { PGlite } = require('@electric-sql/pglite')
const fs = require('node:fs')
const assert = require('node:assert/strict')
const db = new PGlite()
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const q = (sql, args = []) => db.query(sql, args)
const scalar = async (sql, args = []) => Object.values((await q(sql, args)).rows[0])[0]
async function owner() { await db.exec('reset role') }
async function as(n, role = 'authenticated') { await owner(); await q("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.role',$2,false)", [n ? id(n) : '', role]); await db.exec(`set role ${role}`) }
async function deny(sql, args = []) { await assert.rejects(() => q(sql, args)) }
let passed = 0
async function check(name, fn) { await owner(); await fn(); console.log('PASS ' + name); passed++ }
const create = (plan = 'weekly', channel = 'alipay') => scalar('select public.create_membership_payment($1,$2)', [plan, channel])
const submit = (order, reference) => q('select public.submit_membership_payment($1,$2)', [order, reference])
const approve = (order, reference, cents = 599, paid = new Date().toISOString()) => q('select public.review_membership_payment($1,true,$2,$3,$4,\'verified fixture\')', [order, reference, cents, paid])
;(async () => {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key,email text unique,created_at timestamptz default now(),email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create function auth.role() returns text language sql as $$select current_setting('request.jwt.claim.role',true)$$;
    grant usage on schema auth to anon,authenticated,service_role;
    grant execute on function auth.uid(),auth.role() to anon,authenticated,service_role;
    create table public.user_research_topics(device_id uuid,topic text,data jsonb,created_at timestamptz default now(),updated_at timestamptz default now(),primary key(device_id,topic));
    create table public.account_sync_namespaces(user_id uuid primary key,device_id uuid);
  `)
  for (const file of ['20261122090000_add_membership_commerce.sql','20261123090000_activate_memberships.sql','20261129120000_add_manual_membership_payments.sql','20261129121000_pin_payment_calendar_timezone.sql']) {
    await db.exec(fs.readFileSync('supabase/migrations/' + file, 'utf8'))
  }
  for (let n = 1; n <= 9; n++) await q('insert into auth.users(id,email,email_confirmed_at) values($1,$2,$3)', [id(n), `user${n}@example.com`, n === 4 ? null : new Date().toISOString()])
  await q("update public.commerce_settings set enabled=true,referral_enabled=true,trial_eligible_from=now()+interval '1 day'")
  let first, expiry
  await check('disabled configuration and missing admin prevent checkout', async () => {
    await as(1); assert.equal((await scalar('select public.get_membership_payment_status()')).enabled, false); await deny('select public.create_membership_payment(\'weekly\',\'alipay\')')
    await owner(); await q("update public.membership_payment_settings set enabled=true")
    await as(1); assert.equal((await scalar('select public.get_membership_payment_status()')).enabled, false)
    await owner(); await q("insert into public.membership_payment_admins values('user9@example.com'),('user4@example.com')")
  })
  await check('anonymous, unverified, and ordinary users cannot administer or directly access payment tables', async () => {
    await as(null, 'anon'); assert.equal((await scalar('select public.get_membership_payment_status()')).enabled, true)
    for (const sql of ['select * from public.membership_payment_admins','select * from public.membership_payment_requests','select public.create_membership_payment(\'weekly\',\'alipay\')','select public.list_membership_payments(true)']) await deny(sql)
    await as(4); assert.equal(await scalar('select public.is_membership_payment_admin()'), false); await deny('select public.create_membership_payment(\'weekly\',\'alipay\')')
    await as(1); await deny('select public.list_membership_payments(true)'); await deny('update public.membership_payment_settings set enabled=true')
  })
  await check('server owns price, plan and channel; duplicate checkout reuses the pending request', async () => {
    await as(1)
    for (const args of [[null,'alipay'],['free','alipay'],['topic','card'],['weekly',null]]) await deny('select public.create_membership_payment($1,$2)', args)
    first = await create(); assert.equal(await create(), first)
    const list = await scalar('select public.list_membership_payments()'); assert.equal(list.total, 1); assert.equal(list.rows[0].amount_cents, 599)
    assert.equal(list.rows[0].account_email, null)
  })
  await check('claims are owner-scoped, immutable after submission, and never grant membership', async () => {
    await as(2); assert.equal((await scalar('select public.list_membership_payments()')).total, 0); await deny('select public.submit_membership_payment($1,\'claim123\')',[first])
    await as(1); await deny('select public.submit_membership_payment($1,null)', [first]); await submit(first, 'claim123'); await submit(first, 'claim123')
    await deny('select public.submit_membership_payment($1,\'different123\')', [first]); await deny('select public.cancel_membership_payment($1)', [first])
    await deny('select public.review_membership_payment($1,true,\'ledger123\',599,now(),\'\')', [first])
    await owner(); assert.equal(await scalar('select count(*)::integer from public.membership_events where kind=\'membership_purchase\''), 0)
  })
  await check('review requires actual matching amount and plausible ledger payment time', async () => {
    await as(9); await assert.rejects(() => approve(first, 'ledger123', 1)); await assert.rejects(() => approve(first, 'ledger123', 599, '2099-01-01'))
    await assert.rejects(() => approve(first, 'ledger123', 599, null))
    await owner(); assert.equal(await scalar('select status from public.membership_payment_requests where id=$1', [first]), 'submitted')
  })
  await check('approval atomically records expiry and reviewer; replay cannot add another month', async () => {
    await as(9); await approve(first, 'ledger123')
    const list = await scalar('select public.list_membership_payments(true,\'user1@example.com\',\'approved\')'); assert.equal(list.total, 1)
    assert.equal(list.rows[0].reviewer_email, 'user9@example.com'); assert.equal(list.rows[0].verified_reference, 'ledger123'); assert.ok(list.rows[0].benefit_ends_at)
    expiry = list.rows[0].benefit_ends_at
    await approve(first, 'ledger123')
    await owner(); assert.equal(await scalar('select count(*)::integer from public.membership_events where kind=\'membership_purchase\''), 1)
    assert.equal(new Date(await scalar('select weekly_expires_at from public.account_memberships where user_id=$1',[id(1)])).toISOString(), new Date(expiry).toISOString())
    await as(1); await deny('delete from public.membership_payment_requests'); await deny('update public.account_memberships set weekly_expires_at=now()')
  })
  await check('the same provider ledger transaction cannot settle another account', async () => {
    await as(2); const order = await create(); await submit(order, 'claimed456')
    await as(9); await assert.rejects(() => approve(order, 'ledger123'))
    await owner(); assert.equal(await scalar('select status from public.membership_payment_requests where id=$1', [order]), 'submitted')
    assert.equal(await scalar('select count(*)::integer from public.account_memberships where user_id=$1', [id(2)]), 0)
  })
  await check('failed entitlement delivery rolls back approval; retry delivers exactly once', async () => {
    await as(8); const order=await create(); await submit(order,'deliveryclaim123')
    await owner(); await db.exec(`create function public.synthetic_delivery_failure() returns trigger language plpgsql as $$begin raise exception 'synthetic entitlement delivery failure'; end$$;
      create trigger fail_delivery before update on public.account_memberships for each row execute function public.synthetic_delivery_failure();`)
    await as(9); await assert.rejects(()=>approve(order,'deliveryledger123'))
    await owner(); const record=(await q('select status,fulfilled_at,verified_reference from public.membership_payment_requests where id=$1',[order])).rows[0]
    assert.equal(record.status,'submitted'); assert.equal(record.fulfilled_at,null); assert.equal(record.verified_reference,null)
    assert.equal(await scalar('select count(*)::integer from public.membership_events where event_key=$1',['payment:'+order]),0)
    await db.exec('drop trigger fail_delivery on public.account_memberships; drop function public.synthetic_delivery_failure()')
    await as(9); await approve(order,'deliveryledger123'); await approve(order,'deliveryledger123')
    await owner(); assert.equal(await scalar('select count(*)::integer from public.membership_events where event_key=$1',['payment:'+order]),1)
  })
  await check('renewal preserves remaining validity and appends exactly one calendar month', async () => {
    await as(1); const order = await create(); await submit(order, 'claimed789')
    await as(9); await approve(order, 'ledger789')
    await owner(); assert.equal(await scalar('select weekly_expires_at=$2::timestamptz+interval \'1 month\' from public.account_memberships where user_id=$1', [id(1), expiry]), true)
    const record = (await q('select previous_expires_at,benefit_ends_at from public.membership_payment_requests where id=$1',[order])).rows[0]
    assert.equal(new Date(record.previous_expires_at).toISOString(), new Date(expiry).toISOString())
  })
  await check('unpaid cancellation and reasoned rejection remain queryable', async () => {
    await as(5); const cancelled = await create('topic','wechat'); await q('select public.cancel_membership_payment($1)',[cancelled])
    const rejected = await create(); await submit(rejected,'badclaim123')
    await as(9); await deny('select public.review_membership_payment($1,false)',[rejected]); await q('select public.review_membership_payment($1,false,\'\',0,null,\'No matching payment\')',[rejected])
    await as(5); const list = await scalar('select public.list_membership_payments()'); assert.equal(list.total, 2); assert.deepEqual(list.rows.map(r=>r.status).sort(),['cancelled','rejected'])
  })
  await check('calendar-month expiry uses UTC+8 month-end rather than UTC midnight', async () => {
    await owner(); await q('insert into public.account_memberships(user_id,weekly_expires_at) values($1,$2)',[id(5),'2027-01-30T16:30:00Z'])
    await as(5); const order=await create('topic','wechat'); await submit(order,'monthendclaim')
    await as(9); await approve(order,'monthendledger',999)
    await owner(); assert.equal(new Date(await scalar('select topic_expires_at from public.account_memberships where user_id=$1',[id(5)])).toISOString(),'2027-02-27T16:30:00.000Z')
  })
  await check('first-paid referral credit is granted once after qualification, including late qualification', async () => {
    await owner(); await q('insert into public.account_memberships(user_id) values($1)',[id(3)])
    await q('insert into public.membership_referrals(invitee_id,inviter_id,qualified_at,reward_month) values($1,$2,now(),date_trunc(\'month\',now())::date)',[id(6),id(3)])
    await as(6); let order=await create(); await submit(order,'referralclaim1'); await as(9); await approve(order,'referralledger1')
    await owner(); assert.equal(await scalar('select choice_credits from public.account_memberships where user_id=$1',[id(3)]),1)
    await as(6); order=await create(); await submit(order,'referralclaim2'); await as(9); await approve(order,'referralledger2')
    await owner(); assert.equal(await scalar('select choice_credits from public.account_memberships where user_id=$1',[id(3)]),1)
    await q('insert into public.membership_referrals(invitee_id,inviter_id) values($1,$2)',[id(7),id(3)])
    await as(7); order=await create(); await submit(order,'referralclaim3'); await as(9); await approve(order,'referralledger3')
    await owner(); assert.equal(await scalar('select choice_credits from public.account_memberships where user_id=$1',[id(3)]),1)
    await q('update public.membership_referrals set qualified_at=now(),reward_month=date_trunc(\'month\',now())::date where invitee_id=$1',[id(7)])
    assert.equal(await scalar('select choice_credits from public.account_memberships where user_id=$1',[id(3)]),2)
    await as(1); await deny('select public.reward_first_paid_membership_referral($1)',[id(7)])
  })
  await check('admin search and pagination retain complete historical counts without exposing another owner', async () => {
    await owner(); await q("insert into public.membership_payment_requests(owner_id,plan,amount_cents,channel,status) select $1,'weekly',599,'wechat','cancelled' from generate_series(1,52)",[id(8)])
    await as(9); let list=await scalar('select public.list_membership_payments(true,\'user8@example.com\',\'cancelled\',0)'); assert.equal(list.total,52); assert.equal(list.rows.length,50)
    list=await scalar('select public.list_membership_payments(true,\'user8@example.com\',\'cancelled\',50)'); assert.equal(list.rows.length,2)
    list=await scalar('select public.list_membership_payments(true,\'ledger123\')'); assert.equal(list.total,2); assert.ok(list.rows.some(row=>row.id===first))
    await as(1); assert.equal((await scalar('select public.list_membership_payments(false,\'user8@example.com\')')).total,0)
    await deny('select public.list_membership_payments(true)')
  })
  console.log(JSON.stringify({ passed, environment: 'synthetic PGlite; not live money or multi-connection concurrency' }))
})().catch(error => { console.error(error); process.exitCode = 1 }).finally(() => db.close())

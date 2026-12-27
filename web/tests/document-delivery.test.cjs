const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const exportsUnderTest = {}
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/lib/documentDelivery.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, { exports: exportsUnderTest })
const lib = exportsUnderTest
const owner = '00000000-0000-0000-0000-000000000001'
const id = '10000000-0000-0000-0000-000000000001'
const request = { id, owner_id: owner, translate: true, status: 'ready_awaiting_payment', free_original: false, amount_cents: 299, original_ready: true, translation_ready: true }

test('unpaid files stay locked; OA authorizes only the original, waiver authorizes both', async () => {
  let calls = 0
  const client = { storage: { from: bucket => { assert.equal(bucket, 'ece-documents'); return { createSignedUrl: async (name, seconds, options) => { calls++; assert.equal(name, `${owner}/${id}/original.pdf`); assert.equal(seconds, 60); assert.equal(options.download, 'original.pdf'); return { data: { signedUrl: 'https://storage.example/short-lived' } } } } } } }
  await assert.rejects(() => lib.signedDocumentDownload(client, request, 'original'))
  assert.equal(calls, 0)
  assert.equal(lib.canDownloadDocument({ ...request, free_original: true }, 'translation'), false)
  assert.equal(await lib.signedDocumentDownload(client, { ...request, free_original: true }, 'original'), 'https://storage.example/short-lived')
  assert.equal(calls, 1)
  assert.equal(lib.canDownloadDocument({ ...request, status: 'ready', amount_cents: 0 }, 'translation'), true)
  assert.equal(lib.canDownloadDocument({ ...request, status: 'ready', amount_cents: 299 }, 'original'), false)
  assert.throws(() => lib.documentPath({ ...request, id: '../another-owner' }, 'original'))
})

const pgliteModule = process.env.PGLITE_PATH
// Optional isolated PostgreSQL runtime; run with PGLITE_PATH pointing to an installed @electric-sql/pglite.
test('isolated PostgreSQL validates authenticated requests, limits, RLS, admin and real metadata gates', { skip: !pgliteModule }, async () => {
  const { PGlite } = require(pgliteModule)
  const db = new PGlite()
  const other = '00000000-0000-0000-0000-000000000002'
  const admin = '00000000-0000-0000-0000-000000000003'
  const buyer = '00000000-0000-0000-0000-000000000004'
  try {
    await db.exec(`
      create role anon; create role authenticated;
      create schema auth; create schema storage;
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      create table auth.users(id uuid primary key,email_confirmed_at timestamptz);
      create table public.commerce_settings(singleton boolean primary key,paper_service_enabled boolean not null);
      create table public.account_memberships(user_id uuid primary key, domestic_credits integer not null, international_credits integer not null);
      create table public.membership_events(event_key text primary key, user_id uuid, kind text, details jsonb);
      insert into public.commerce_settings values(true,false);
      create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      create table storage.objects(id uuid default gen_random_uuid(),bucket_id text,name text,metadata jsonb,unique(bucket_id,name));
      alter table storage.objects enable row level security;
      grant usage on schema auth,storage to anon,authenticated;
      grant execute on function auth.uid() to anon,authenticated;
      grant select,insert,update,delete on storage.objects to anon,authenticated;
      -- Existing permissive policy intentionally broad: restrictive guards must still protect this bucket.
      create policy existing_broad_policy on storage.objects for all to public using(true) with check(true);
      insert into auth.users values('${owner}',now()),('${other}',now()),('${admin}',now()),('${buyer}',now());
    `)
    const sql = fs.readFileSync(path.join(__dirname, '../../supabase/migrations/20261123092000_add_document_delivery.sql'), 'utf8')
    await db.exec(sql)
    await db.exec(fs.readFileSync(path.join(__dirname, '../../supabase/migrations/20261224130000_complete_document_delivery.sql'), 'utf8'))
    await db.exec(fs.readFileSync(path.join(__dirname, '../../supabase/migrations/20261225100000_add_paper_checkout.sql'), 'utf8'))
    async function as(user, sql, params = []) {
      await db.exec(`reset role; select set_config('request.jwt.claim.sub','${user}',false); set role authenticated;`)
      return db.query(sql, params)
    }
    const create = (user, title, translate = false) => as(user, 'select public.create_document_request($1,null,null,\'international\',$2) id', [title, translate])
    await assert.rejects(() => create(owner, 'Paper one'), /disabled/)
    await db.exec('reset role; update public.commerce_settings set paper_service_enabled=true;')
    await assert.rejects(() => as(owner, "select public.create_document_request('Valid title','bad-doi',null,'international',false)"), /Invalid DOI/)
    await assert.rejects(() => as(owner, "select public.create_document_request('Valid title',null,'javascript:bad','international',false)"), /Invalid source/)
    const first = (await create(owner, 'Paper one', true)).rows[0].id
    assert.equal((await create(owner, 'Paper one', true)).rows[0].id, first)
    const foreign = (await create(other, 'Paper one', true)).rows[0].id
    assert.notEqual(first, foreign)
    assert.equal((await as(other, 'select public.list_document_requests(false) data')).rows[0].data.length, 1)
    await assert.rejects(() => as(other, 'select public.list_document_requests(true)'), /permission denied|insufficient_privilege/)
    await assert.rejects(() => as(owner, `update public.document_requests set fee_waiver=true`), /permission denied|insufficient_privilege/)
    await assert.rejects(() => as(owner, `insert into public.document_admins(user_id) values('${owner}')`), /permission denied|insufficient_privilege/)
    await assert.rejects(() => as(owner, 'select public.admin_prepare_document_request($1,true,true,\'waive\')', [first]), /permission denied|insufficient_privilege/)
    const firstPath = `${owner}/${first}/original.pdf`
    assert.equal((await as(other, 'select public.document_object_access($1,false) ok', [firstPath])).rows[0].ok, false)
    await assert.rejects(() => as(owner, 'insert into storage.objects(bucket_id,name,metadata) values(\'ece-documents\',$1,\'{}\')', [firstPath]), /row-level security/)
    await create(owner, 'Paper two'); await create(owner, 'Paper three')
    await assert.rejects(() => create(owner, 'Paper four'), /At most 3/)
    await db.exec(`reset role; insert into public.document_admins(user_id) values('${admin}');`)
    await as(admin, 'select public.admin_prepare_document_request($1,true,false,\'Open access verified\')', [first])
    await assert.rejects(() => as(admin, 'select public.admin_finish_document_request($1)', [first]), /PDF file/)
    await assert.rejects(() => as(admin, 'insert into storage.objects(bucket_id,name,metadata) values(\'ece-documents\',$1,\'{}\')', [`${owner}/${first}/arbitrary.pdf`]), /row-level security/)
    await as(admin, 'insert into storage.objects(bucket_id,name,metadata) values(\'ece-documents\',$1,$2)', [firstPath, JSON.stringify({ mimetype: 'text/plain', size: 1234 })])
    await assert.rejects(() => as(admin, 'select public.admin_finish_document_request($1)', [first]), /PDF file/)
    await as(admin, 'update storage.objects set metadata=$2 where name=$1', [firstPath, JSON.stringify({ mimetype: 'application/pdf', size: 8388609 })])
    await assert.rejects(() => as(admin, 'select public.admin_finish_document_request($1)', [first]), /PDF file/)
    await as(admin, 'update storage.objects set metadata=$2 where name=$1', [firstPath, JSON.stringify({ mimetype: 'application/pdf', size: 1234 })])
    await assert.rejects(() => as(admin, 'select public.admin_finish_document_request($1)', [first]), /Word/)
    await as(admin, 'insert into storage.objects(bucket_id,name,metadata) values(\'ece-documents\',$1,$2)', [`${owner}/${first}/translation.docx`, JSON.stringify({ mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: 2222 })])
    await as(admin, 'select public.admin_finish_document_request($1)', [first])
    const prepared = (await as(owner, 'select public.list_document_requests(false) data')).rows[0].data.find(row => row.id === first)
    assert.equal(prepared.status, 'ready_awaiting_payment'); assert.equal(prepared.amount_cents, 100)
    assert.equal((await as(owner, 'select count(*)::integer n from storage.objects')).rows[0].n, 1)
    assert.equal((await as(other, 'select count(*)::integer n from storage.objects')).rows[0].n, 0)
    assert.equal((await as(owner, 'select public.document_object_access($1,false) ok', [`${owner}/${first}/translation.docx`])).rows[0].ok, false)
    assert.equal((await as(owner, 'select public.document_object_access($1,false) ok', [`${owner}/${first}/other.pdf`])).rows[0].ok, false)
    // A second request is explicitly waived, but still cannot finish until files exist.
    const second = (await as(owner, 'select public.list_document_requests(false) data')).rows[0].data.find(row => row.title === 'Paper two').id
    await as(admin, 'select public.admin_prepare_document_request($1,false,true,\'Authorized free service\')', [second])
    await as(admin, 'insert into storage.objects(bucket_id,name,metadata) values(\'ece-documents\',$1,$2)', [`${owner}/${second}/original.pdf`, JSON.stringify({ mimetype: 'application/pdf', size: 10 })])
    await as(admin, 'select public.admin_finish_document_request($1)', [second])
    assert.equal((await as(owner, 'select public.document_object_access($1,false) ok', [`${owner}/${second}/original.pdf`])).rows[0].ok, true)

    const wordMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    const pdf = JSON.stringify({ mimetype: 'application/pdf', size: 128 })
    const word = JSON.stringify({ mimetype: wordMime, size: 512 })
    const translated = (await as(other, "select public.submit_document_request('My existing paper',null,null,'international',true,false,false) id")).rows[0].id
    const privateSource = `${other}/${translated}/source.pdf`
    const translatedWord = `${other}/${translated}/translation.docx`
    await assert.rejects(() => as(admin, 'select public.admin_prepare_document_request($1,false,true,\'Verified waiver\')', [translated]), /cannot be prepared/)
    await assert.rejects(() => as(owner, "insert into storage.objects(bucket_id,name,metadata) values('ece-documents',$1,$2)", [privateSource, pdf]), /row-level security/)
    await as(other, "insert into storage.objects(bucket_id,name,metadata) values('ece-documents',$1,$2)", [privateSource, pdf])
    assert.equal((await as(owner, 'select public.document_object_access($1,false) ok', [privateSource])).rows[0].ok, false)
    assert.equal((await as(admin, 'select public.document_object_access($1,false) ok', [privateSource])).rows[0].ok, true)
    await as(admin, 'select public.admin_prepare_document_request($1,false,true,\'Verified waiver\')', [translated])
    assert.equal((await as(other, 'select public.document_object_access($1,true) ok', [privateSource])).rows[0].ok, false)
    await as(admin, "insert into storage.objects(bucket_id,name,metadata) values('ece-documents',$1,$2)", [translatedWord, word])
    await as(admin, 'select public.admin_finish_document_request($1)', [translated])
    assert.equal((await as(other, 'select public.document_object_access($1,false) ok', [translatedWord])).rows[0].ok, true)
    assert.equal((await as(other, 'select public.document_object_access($1,false) ok', [`${other}/${translated}/original.pdf`])).rows[0].ok, false)

    const credited = (await as(other, "select public.submit_document_request('Credit paper with translation',null,null,'international',true,true,true) id")).rows[0].id
    await db.exec(`reset role; insert into public.account_memberships values('${other}',0,1);`)
    await as(admin, 'select public.admin_prepare_document_request($1)', [credited])
    const creditedPdf = `${other}/${credited}/original.pdf`
    const creditedWord = `${other}/${credited}/translation.docx`
    await as(admin, "insert into storage.objects(bucket_id,name,metadata) values('ece-documents',$1,$2)", [creditedPdf, pdf])
    await assert.rejects(() => as(admin, 'select public.admin_finish_document_request($1)', [credited]), /Word/)
    await db.exec('reset role;')
    assert.equal((await db.query('select international_credits from public.account_memberships')).rows[0].international_credits, 1)
    await as(admin, "insert into storage.objects(bucket_id,name,metadata) values('ece-documents',$1,$2)", [creditedWord, word])
    await as(admin, 'select public.admin_finish_document_request($1)', [credited])
    await as(admin, 'select public.admin_finish_document_request($1)', [credited])
    const creditedRequest = (await as(other, 'select public.list_document_requests(false) data')).rows[0].data.find(row => row.id === credited)
    assert.equal(creditedRequest.credit_used, true)
    assert.equal(creditedRequest.amount_cents, 100)
    assert.equal((await as(other, 'select public.document_object_access($1,false) ok', [creditedPdf])).rows[0].ok, true)
    assert.equal((await as(other, 'select public.document_object_access($1,false) ok', [creditedWord])).rows[0].ok, false)
    await db.exec('reset role;')
    assert.equal((await db.query('select international_credits from public.account_memberships')).rows[0].international_credits, 0)
    assert.equal((await db.query('select count(*)::int n from public.membership_events')).rows[0].n, 1)

    // Checkout reuses the confirmed paper prices and only discounts paid originals.
    const token = 'f'.repeat(43)
    await db.query("insert into public.paper_checkout_config(server_token_hash) values(encode(sha256(convert_to($1,'UTF8')),'hex'))", [token])
    const paidIds = []
    for (const [title, region, pdfNeeded, translateNeeded] of [
      ['Domestic paid PDF', 'domestic', true, false],
      ['International paid PDF', 'international', true, false],
      ['Translate only', 'international', false, true],
    ]) {
      const next = (await as(buyer, "select public.submit_document_request($1,null,'https://example.org/source',$2,$3,$4,false) id",
        [title, region, translateNeeded, pdfNeeded])).rows[0].id
      await as(admin, 'select public.admin_prepare_document_request($1)', [next])
      await as(admin, "insert into storage.objects(bucket_id,name,metadata) values('ece-documents',$1,$2)",
        [`${buyer}/${next}/${pdfNeeded ? 'original.pdf' : 'translation.docx'}`, pdfNeeded ? pdf : word])
      await as(admin, 'select public.admin_finish_document_request($1)', [next])
      paidIds.push(next)
    }
    const issueOrder = 'select public.create_paper_order($1,$2,$3::uuid[]) id'
    const fulfillOrder = 'select public.fulfill_paper_order($1,$2,$3,$4) ok'
    await assert.rejects(() => as(buyer, issueOrder, [token,buyer,paidIds]), /permission denied/)
    await db.exec('reset role; set role anon;')
    await assert.rejects(() => db.query(issueOrder, ['x'.repeat(43),buyer,paidIds]), /insufficient_privilege|permission denied/)
    await assert.rejects(() => db.query(issueOrder, [token,other,paidIds]), /Selected papers cannot be checked out/)
    const firstOrder = (await db.query(issueOrder, [token,buyer,paidIds])).rows[0].id
    assert.equal((await db.query(issueOrder, [token,buyer,[...paidIds].reverse()])).rows[0].id, firstOrder)
    await assert.rejects(() => db.query(issueOrder, [token,buyer,paidIds.slice(0,2)]), /already belongs/)
    assert.equal((await as(other,'select public.get_paper_order($1) data',[firstOrder])).rows[0].data, null)
    const receipt = (await as(buyer,'select public.get_paper_order($1) data',[firstOrder])).rows[0].data
    assert.equal(receipt.subtotal_cents,398)
    assert.equal(receipt.discount_cents,30)
    assert.equal(receipt.total_cents,368)
    const payablePdf = `${buyer}/${paidIds[0]}/original.pdf`
    assert.equal((await as(buyer,'select public.document_object_access($1,false) ok',[payablePdf])).rows[0].ok,false)
    await db.exec('reset role; set role anon;')
    const trade = '2026122500000001'
    await assert.rejects(() => db.query(fulfillOrder, [token,firstOrder,trade,367]), /does not match/)
    await db.query('select public.close_paper_order($1,$2,$3)', [token,firstOrder,368])
    await assert.rejects(() => db.query(fulfillOrder, [token,firstOrder,trade,368]), /Checkout is closed/)
    const settledOrder = (await db.query(issueOrder, [token,buyer,paidIds])).rows[0].id
    assert.notEqual(settledOrder,firstOrder)
    assert.equal((await db.query(fulfillOrder, [token,settledOrder,trade,368])).rows[0].ok,true)
    assert.equal((await db.query(fulfillOrder, [token,settledOrder,trade,368])).rows[0].ok,true)
    assert.equal((await as(buyer,'select public.document_object_access($1,false) ok',[payablePdf])).rows[0].ok,true)
    assert.equal((await as(other,'select public.document_object_access($1,false) ok',[payablePdf])).rows[0].ok,false)
    // The service switch revokes storage and writes without erasing account history.
    await db.exec('reset role; update public.commerce_settings set paper_service_enabled=false;')
    assert.equal((await as(owner, 'select count(*)::integer n from storage.objects')).rows[0].n, 0)
    assert.equal((await as(owner, 'select public.list_document_requests(false) data')).rows[0].data.length, 3)
    await assert.rejects(() => as(admin, 'select public.admin_prepare_document_request($1,false,true,\'Again\')', [second]), /disabled/)
    await db.exec('reset role; update public.commerce_settings set paper_service_enabled=true;')
    // Close pending requests, then prove the daily cap independently of the pending cap.
    await db.exec(`reset role; update public.document_requests set status='failed' where owner_id='${owner}';`)
    for (let i = 0; i < 7; i++) {
      const next = (await create(owner, `Daily paper ${i}`)).rows[0].id
      await as(admin, 'select public.admin_fail_document_request($1,\'No legal full text\')', [next])
    }
    await assert.rejects(() => create(owner, 'Daily eleven'), /Daily request limit/)
    await db.exec("reset role; select set_config('request.jwt.claim.sub','',false); set role anon;")
    assert.equal((await db.query('select count(*)::integer n from storage.objects')).rows[0].n, 0)
  } finally { await db.close() }
})

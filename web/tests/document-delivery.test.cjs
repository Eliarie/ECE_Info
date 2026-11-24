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
  try {
    await db.exec(`
      create role anon; create role authenticated;
      create schema auth; create schema storage;
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      create table auth.users(id uuid primary key,email_confirmed_at timestamptz);
      create table public.commerce_settings(singleton boolean primary key,paper_service_enabled boolean not null);
      insert into public.commerce_settings values(true,false);
      create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      create table storage.objects(id uuid default gen_random_uuid(),bucket_id text,name text,metadata jsonb,unique(bucket_id,name));
      alter table storage.objects enable row level security;
      grant usage on schema auth,storage to anon,authenticated;
      grant execute on function auth.uid() to anon,authenticated;
      grant select,insert,update,delete on storage.objects to anon,authenticated;
      -- Existing permissive policy intentionally broad: restrictive guards must still protect this bucket.
      create policy existing_broad_policy on storage.objects for all to public using(true) with check(true);
      insert into auth.users values('${owner}',now()),('${other}',now()),('${admin}',now());
    `)
    const sql = fs.readFileSync(path.join(__dirname, '../../supabase/migrations/20261123092000_add_document_delivery.sql'), 'utf8')
    await db.exec(sql)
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

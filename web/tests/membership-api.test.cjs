const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')

const token = 'signed-token-for-account-a'
function loadRoute(file, client = {}) {
  let created = 0
  let options
  const exports = {}
  const code = ts.transpileModule(fs.readFileSync(__dirname + '/../src/app/api/' + file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  vm.runInNewContext(code, {
    exports, AbortSignal, TextDecoder, fetch, process: { env: { NEXT_PUBLIC_SUPABASE_URL: 'https://project.example', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'public-key' } },
    require: name => {
      if (name === '@supabase/supabase-js') return { createClient: (_url, _key, config) => { created++; options = config; return client } }
      if (name === 'next/server') return { NextResponse: { json: (body, config) => ({ body, status: config?.status ?? 200, headers: config?.headers }) } }
      if (name === '@/lib/commerce') {
        const result = {}
        const source = ts.transpileModule(fs.readFileSync(__dirname + '/../src/lib/commerce.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
        vm.runInNewContext(source, { exports: result })
        return result
      }
      throw new Error('Unexpected import ' + name)
    },
  })
  return { exports, created: () => created, options: () => options }
}
const request = () => new Request('https://site.example/api/membership/?user_id=victim', { headers: { Authorization: 'Bearer ' + token } })
const summary = { plan: 'topic', expires_at: '2026-12-01T00:00:00Z', trial_expires_at: null, domestic_credits: 1, international_credits: 2, choice_credits: 1, referral_code: 'private-code', enabled: true, paper_service_enabled: true }

test('anonymous requests never reach account storage', async () => {
  const s = loadRoute('membership/route.ts')
  const result = await s.exports.GET(new Request('https://site.example/api/membership'))
  assert.equal(result.status, 401)
  assert.equal(s.created(), 0)
  assert.match(result.headers['Cache-Control'], /no-store/)
})

test('the server verifies the bearer and invokes only the current-account RPC', async () => {
  let rpcName
  const s = loadRoute('membership/route.ts', {
    auth: { getUser: async value => { assert.equal(value, token); return { data: { user: { id: 'account-a', email_confirmed_at: '2026-11-23' } } } } },
    rpc: async name => { rpcName = name; return { data: summary } },
  })
  const result = await s.exports.GET(request())
  assert.equal(result.status, 200)
  assert.equal(rpcName, 'get_membership_summary')
  assert.equal(s.options().global.headers.Authorization, 'Bearer ' + token)
  assert.equal(s.options().auth.persistSession, false)
  assert.equal(result.body.international_credits, 2)
  assert.equal(result.body.enabled, false)
  assert.equal(result.body.paper_service_enabled, false)
  assert.equal(result.body.referral_enabled, false)
  assert.equal(result.body.referral_code, null)
  assert.equal(result.headers.Vary, 'Authorization')
})

test('unverified and invalid users cannot read membership or initialize a trial', async () => {
  for (const authResult of [{ data: { user: { id: 'pending' } } }, { data: { user: null }, error: { status: 401 } }]) {
    const s = loadRoute('membership/route.ts', { auth: { getUser: async () => authResult }, rpc: () => { throw new Error('Must not be called') } })
    const result = await s.exports.GET(request())
    assert.ok([401, 403].includes(result.status))
  }
})

test('missing migration, corrupt balances and provider errors stay unavailable instead of inventing zero balances', async () => {
  for (const rpcResult of [{ error: { message: 'missing function' } }, { data: { ...summary, domestic_credits: -1 } }, { data: { ...summary, plan: 'forged' } }]) {
    const s = loadRoute('membership/route.ts', { auth: { getUser: async () => ({ data: { user: { email_confirmed_at: 'yes' } } }) }, rpc: async () => rpcResult })
    const result = await s.exports.GET(request())
    assert.equal(result.status, 503)
    assert.equal(result.body.domestic_credits, undefined)
  }
})

test('public quotation cannot accept forged credits or pretend to settle an order', async () => {
  const s = loadRoute('paper-service/quote/route.ts')
  const result = await s.exports.POST(new Request('https://site.example/api/paper-service/quote/', { method: 'POST', body: JSON.stringify({ domestic: 10, international: 0, domesticCredits: 10, paid: true, totalCents: 0 }) }))
  assert.equal(result.status, 200)
  assert.equal(result.body.totalCents, 891)
  assert.equal(result.body.estimate_only, true)
  assert.equal(result.body.checkout_available, false)
  assert.equal(s.created(), 0)
})

test('public quotation rejects malformed or excessive bodies', async () => {
  const s = loadRoute('paper-service/quote/route.ts')
  for (const body of ['null', '{}', '{', JSON.stringify({ domestic: -1, international: 1 })]) {
    assert.equal((await s.exports.POST(new Request('https://site.example/quote', { method: 'POST', body }))).status, 400)
  }
  assert.equal((await s.exports.POST(new Request('https://site.example/quote', { method: 'POST', body: 'x'.repeat(2100) }))).status, 413)
})

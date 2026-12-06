const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')

const source = fs.readFileSync(__dirname + '/../src/app/api/public-reading/[section]/route.ts', 'utf8')
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText

function loadWeeklyRoute(latest) {
  const exports = {}
  vm.runInNewContext(code, {
    exports, Response, AbortSignal, fetch,
    process: { env: { NEXT_PUBLIC_SUPABASE_URL: 'https://data.example', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'public-key' } },
    require(name) {
      if (name === '@supabase/supabase-js') return { createClient: (_url, key, options) => {
        assert.equal(key, 'public-key')
        return options
      } }
      if (name === '@/lib/sectionList') return {}
      if (name === '@/lib/weeklyAccess') return {
        async readWeeklyDigest(client) {
          assert.equal(await client.accessToken(), null)
          assert.equal(client.global.headers, undefined)
          return latest
        },
        async readWeeklyArticles() { return [{ id: 'public-paper' }] },
      }
      throw new Error(`Unexpected import ${name}`)
    },
  })
  const request = new Request('https://site.example/api/public-reading/weekly/', {
    headers: { Authorization: 'Bearer member-token', Cookie: 'session=member-cookie' },
  })
  return exports.GET(request, { params: Promise.resolve({ section: 'weekly' }) })
}

test('the shared weekly cache uses the anonymous key even for requests with account credentials', async () => {
  const latest = { access: 'preview', article_ids: ['public-paper'] }
  const response = await loadWeeklyRoute(latest)
  assert.equal(response.status, 200)
  assert.match(response.headers.get('cache-control'), /public.+s-maxage=/)
  assert.deepEqual(await response.json(), { latest, list: [{ id: 'public-paper' }] })
})

test('full digests and oversized previews cannot enter the shared cache', async () => {
  for (const latest of [{ access: 'full', article_ids: ['private-paper'] }, { access: 'preview', article_ids: ['1', '2', '3', '4'] }]) {
    const response = await loadWeeklyRoute(latest)
    assert.equal(response.status, 503)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal((await response.json()).latest, undefined)
  }
})

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')

function load(file, globals = {}) {
  const exports = {}
  const code = ts.transpileModule(fs.readFileSync(`${__dirname}/../src/${file}`, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  vm.runInNewContext(code, { exports, ...globals })
  return exports
}

function mountPlans(user) {
  const state = [], effects = [], requests = []
  let index = 0
  const jsx = (type, props) => ({ type, props })
  const styles = new Proxy({}, { get: (_, key) => key })
  const panel = load('components/VibePayPanel.tsx', {
    process: { env: {} }, URL, AbortSignal,
    window: { location: { href: 'https://site.example/account/#account-plans' } },
    async fetch(path, options) {
      requests.push({ path, method: options.method, auth: options.headers.Authorization })
      const tiers = ['plus', 'pro'].map((tier, index) => ({
        tier, decision: 'PURCHASE_REQUIRED', fulfillment: 'not_required', capabilityStatus: 'ENABLED',
        purchaseUrl: `https://alipay.com/${tier}/mobile`, purchaseQrCode: `https://alipay.com/${tier}/qr`,
        options: [{ durationPeriod: 'MONTH', price: index === 0 ? '5.99' : '9.99' }],
      }))
      return { ok: true, json: async () => ({ tiers }) }
    },
    require(name) {
      if (name === 'react') return {
        useEffect: effect => effects.push(effect),
        useState(initial) {
          const slot = index++
          if (!(slot in state)) state[slot] = initial
          return [state[slot], value => { state[slot] = value }]
        },
      }
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx }
      if (name === 'next/link') return { default: 'a' }
      if (name === './AccountProvider') return { useAccount: () => ({ user }) }
      if (name === './SitePreferences') return { useSitePreferences: () => ({ language: 'zh' }) }
      if (name === './PlanPreviewProvider') return { usePlanPreview: () => ({ enabled: false }) }
      if (name === '@/lib/commerce') return load('lib/commerce.ts')
      if (name === '@/lib/browserClient') return {
        browserClient: { auth: { getSession: async () => ({ data: { session: { user, access_token: 'fixture-token' } } }) } },
      }
      if (name.endsWith('.module.css')) return { default: styles }
      assert.fail(`Unexpected dependency: ${name}`)
    },
  }).default
  const render = () => { index = 0; return panel({ plan: user ? 'topic' : undefined, adminAccess: Boolean(user), visible: true }) }
  render()
  effects.splice(0).forEach(effect => effect())
  return { render, requests }
}

function nodes(tree, type) {
  if (Array.isArray(tree)) return Array.from(tree).flatMap(item => nodes(item, type))
  if (!tree?.props) return []
  if (tree.type === type) return [tree.props]
  if (typeof tree.type === 'function') return nodes(tree.type(tree.props), type)
  return nodes(tree.props.children, type)
}

test('the administrator sees Alipay checkout links inside the corresponding membership cards', async () => {
  const page = mountPlans({ id: 'verified-admin' })
  await new Promise(setImmediate)
  assert.deepEqual(page.requests, [{ path: '/api/vibe-pay/', method: 'GET', auth: 'Bearer fixture-token' }])
  const [, plus, pro] = nodes(page.render(), 'article')
  assert.deepEqual(nodes(plus.children, 'a').map(link => link.href), ['https://alipay.com/plus/mobile', 'https://alipay.com/plus/qr'])
  assert.deepEqual(nodes(pro.children, 'a').map(link => link.href), ['https://alipay.com/pro/mobile', 'https://alipay.com/pro/qr'])
})

test('visitors can start sign-in from either paid card without requesting payment links', () => {
  const page = mountPlans(null)
  const [, plus, pro] = nodes(page.render(), 'article')
  assert.equal(nodes(plus.children, 'a')[0].children, '登录后开通 Plus')
  assert.equal(nodes(pro.children, 'a')[0].href, '/settings/?from=plans#account')
  assert.deepEqual(page.requests, [])
})

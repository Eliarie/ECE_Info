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

function mount(file, { user, search = '', adminAccess = false, decision = 'PURCHASE_REQUIRED' } = {}) {
  const state = [], effects = [], requests = []
  let index = 0, effectIndex = 0
  const dependencies = []
  const jsx = (type, props) => ({ type, props })
  const styles = new Proxy({}, { get: (_, key) => key })
  const panel = load(file, {
    process: { env: {} }, URL, URLSearchParams, AbortSignal, AbortController,
    window: { location: { search } },
    async fetch(path, options) {
      requests.push({ path, method: options.method, auth: options.headers.Authorization })
      const tiers = ['plus', 'pro'].map((tier, index) => ({
        tier, decision: tier === 'plus' ? decision : 'PURCHASE_REQUIRED',
        fulfillment: tier === 'plus' && decision === 'ALLOW' ? 'confirmed' : 'not_required',
        validUntil: '2027-01-23T00:00:00Z', capabilityStatus: 'ENABLED',
        purchaseUrl: `https://alipay.com/${tier}/mobile`, purchaseQrCode: `https://alipay.com/${tier}/qr`,
        options: [{ skuId: tier, durationPeriod: 'MONTH', price: index === 0 ? '5.99' : '9.99' }],
      }))
      return { ok: true, json: async () => ({ tiers }) }
    },
    require(name) {
      if (name === 'react') return {
        useEffect(effect, deps) {
          const slot = effectIndex++
          if (!dependencies[slot] || deps.some((value, index) => value !== dependencies[slot][index])) effects.push(effect)
          dependencies[slot] = deps
        },
        useState(initial) {
          const slot = index++
          if (!(slot in state)) state[slot] = initial
          return [state[slot], value => { state[slot] = value }]
        },
      }
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx }
      if (name === 'next/link') return { default: 'a' }
      if (name === 'next/image') return { default: 'img' }
      if (name === './SiteHeader') return { default: () => null }
      if (name === './AccountProvider') return { useAccount: () => ({ user, syncReady: true }) }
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
  const render = () => {
    index = 0
    effectIndex = 0
    return panel({ plan: adminAccess ? 'topic' : undefined, adminAccess })
  }
  return { render, requests, flush: () => effects.splice(0).forEach(effect => effect()) }
}

function nodes(tree, type) {
  if (Array.isArray(tree)) return Array.from(tree).flatMap(item => nodes(item, type))
  if (!tree?.props) return []
  if (tree.type === type) return [tree.props]
  if (typeof tree.type === 'function') return nodes(tree.type(tree.props), type)
  return nodes(tree.props.children, type)
}

test('each membership card has one local destination and does not fetch payment links', () => {
  for (const adminAccess of [false, true]) {
    const page = mount('components/VibePayPanel.tsx', { adminAccess })
    const [, plus, pro] = nodes(page.render(), 'article')
    assert.deepEqual(nodes(plus.children, 'a').map(link => link.href), ['/membership/checkout/?plan=plus'])
    assert.deepEqual(nodes(pro.children, 'a').map(link => link.href), ['/membership/checkout/?plan=pro'])
    page.flush()
    assert.deepEqual(page.requests, [])
  }
})

test('checkout embeds the selected plan QR and never links straight to the image', async () => {
  const page = mount('components/VibeCheckout.tsx', { user: { id: 'buyer' }, search: '?plan=plus' })
  page.render()
  page.flush()
  page.render()
  page.flush()
  await new Promise(setImmediate)
  const tree = page.render()
  assert.deepEqual(page.requests, [{ path: '/api/vibe-pay/', method: 'GET', auth: 'Bearer fixture-token' }])
  assert.deepEqual(nodes(tree, 'img').map(image => image.src), ['https://alipay.com/plus/qr'])
  const links = nodes(tree, 'a').map(link => link.href)
  assert.ok(links.includes('https://alipay.com/plus/mobile'))
  assert.ok(!links.includes('https://alipay.com/plus/qr'))
})

test('return checks server-confirmed rights and does not show a new payment QR', async () => {
  for (const decision of ['PURCHASE_REQUIRED', 'ALLOW']) {
    const page = mount('components/VibeCheckout.tsx', { user: { id: 'buyer' }, search: '?returned=1&plan=plus', decision })
    page.render()
    page.flush()
    page.render()
    page.flush()
    await new Promise(setImmediate)
    const tree = page.render()
    assert.equal(page.requests[0].method, 'POST')
    assert.equal(nodes(tree, 'img').length, 0)
    assert.equal(nodes(tree, 'h2')[0].children, decision === 'ALLOW' ? 'Plus 权益已开通' : '尚未查到会员开通结果')
  }
})

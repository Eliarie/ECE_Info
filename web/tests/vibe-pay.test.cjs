// Offline checks for the Alipay 即刻收 (Vibe Pay) adapter. A fake signed client
// stands in for the gateway; no network, keys or real accounts are used.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const crypto = require('node:crypto')
const ts = require('typescript')

function load() {
  const exports = {}
  const code = ts.transpileModule(fs.readFileSync(__dirname + '/../src/lib/vibePay.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  vm.runInNewContext(code, {
    exports, URL, Date, Promise, Error, Array, Object, Number, String, Boolean, JSON,
    require: name => {
      if (name === 'node:crypto') return crypto
      if (name === 'alipay-sdk') return { AlipaySdk: class { constructor(config) { this.config = config } } }
      throw new Error('Unexpected import ' + name)
    },
  })
  return exports
}
const vibe = load()
const ACCOUNT = '00000000-0000-4000-8000-000000000001'
const shanghai = ms => new Date(ms + 8 * 3600_000).toISOString().slice(0, 19).replace('T', ' ')
const option = { skuId: 'S0806000200863004', displayName: '月度会员', price: '9.99', durationPeriod: 'MONTH' }
function fakeClient(consult, charge = {}) {
  const calls = []
  return { calls, exec: async (method, params, options) => {
    calls.push({ method, params, options })
    assert.equal(options.validateSign, true)
    if (method.endsWith('charge.query')) return { code: '10000', capabilityStatus: 'ENABLED', billingMode: 'ONE_TIME_DURATION', chargingOptions: [option], ...charge }
    return { code: '10000', capabilityStatus: 'ENABLED', chargingOptions: [option], ...consult }
  } }
}

test('Alipay Shanghai timestamps parse exactly and reject malformed values', () => {
  assert.equal(vibe.parseAlipayTime('2026-09-27 10:00:00'), '2026-09-27T02:00:00.000Z')
  for (const bad of ['2026-02-30 10:00:00', '2026-09-27T10:00:00', '', null, '2026-09-27 24:00:00']) {
    assert.throws(() => vibe.parseAlipayTime(bad), { message: 'invalid_provider_result' })
  }
})

test('purchase links must come from Alipay schemes or hosts', () => {
  assert.ok(vibe.approvedAlipayLink('alipays://platformapi/startapp?appId=1&page=x'))
  assert.ok(vibe.approvedAlipayLink('https://mobilecodec.alipay.com/show.htm?code=X', true))
  assert.equal(vibe.approvedAlipayLink('alipays://platformapi/startapp?appId=1', true), null)
  for (const bad of ['https://alipay.com.evil.example/x', 'http://render.alipay.com/x', 'javascript:alert(1)', 'https://user:pw@alipay.com/']) {
    assert.equal(vibe.approvedAlipayLink(bad), null)
  }
})

test('month, quarter and year packs are offered in order; malformed tiers are rejected', () => {
  const quarter = { ...option, skuId: 'Q1', displayName: '季卡', price: '26.9', durationPeriod: 'QUARTER' }
  const year = { ...option, skuId: 'Y1', displayName: '年卡', price: '99', durationPeriod: 'YEAR' }
  const rows = vibe.durationOptions({ billingMode: 'ONE_TIME_DURATION', chargingOptions: [year, option, quarter] })
  assert.equal(rows.map(row => `${row.durationPeriod}:${row.price}`).join(), 'MONTH:9.99,QUARTER:26.90,YEAR:99.00')
  for (const charge of [
    { billingMode: 'QUANTITY', chargingOptions: [option] },
    { billingMode: 'ONE_TIME_DURATION', chargingOptions: [] },
    { billingMode: 'ONE_TIME_DURATION', chargingOptions: [{ ...option, price: '0' }] },
    { billingMode: 'ONE_TIME_DURATION', chargingOptions: [{ ...option, price: '-1' }] },
    { billingMode: 'ONE_TIME_DURATION', chargingOptions: [{ ...option, price: '9.999' }] },
    { billingMode: 'ONE_TIME_DURATION', chargingOptions: [{ ...option, durationPeriod: 'WEEK' }] },
  ]) assert.throws(() => vibe.durationOptions(charge), { message: 'invalid_provider_result' })
})

test('Plus and Pro query their own products with the signed-in account as buyer', async () => {
  assert.equal(vibe.VIBE_PRODUCTS.plus.productId, 'DIRECT_5deb1754176f3999b21113e04ae0eedc')
  assert.equal(vibe.VIBE_PRODUCTS.plus.plan, 'weekly')
  assert.equal(vibe.VIBE_PRODUCTS.pro.productId, 'DIRECT_08595680b4623f9d982ce509c8ceadfb')
  assert.equal(vibe.VIBE_PRODUCTS.pro.plan, 'topic')
  for (const tier of ['plus', 'pro']) {
    const client = fakeClient({ decision: 'PURCHASE_REQUIRED', purchaseUrl: 'alipays://platformapi/startapp?appId=1', purchaseQrCode: 'https://mobilecodec.alipay.com/show.htm?code=X' })
    const result = await vibe.queryVibeEntitlement(client, tier, ACCOUNT)
    const productId = vibe.VIBE_PRODUCTS[tier].productId
    const consult = client.calls.find(call => call.method === 'alipay.aipay.nowpaydirect.purchase.consult')
    const charge = client.calls.find(call => call.method === 'alipay.aipay.nowpaydirect.charge.query')
    assert.equal(JSON.stringify(consult.params.bizContent), JSON.stringify({ outProductId: productId, externalBuyerId: ACCOUNT, callbackUrl: `${vibe.VIBE_CALLBACK_URL}&plan=${tier}` }))
    assert.equal(charge.params.bizContent.outProductId, productId)
    assert.equal(`${result.tier}:${result.plan}:${result.productId}`, `${tier}:${vibe.VIBE_PRODUCTS[tier].plan}:${productId}`)
    assert.equal(result.decision, 'PURCHASE_REQUIRED')
    assert.ok(result.purchaseUrl && result.purchaseQrCode)
  }
  assert.ok(vibe.VIBE_CALLBACK_URL.length <= 128)
  const client = fakeClient({ decision: 'DENY' })
  await assert.rejects(() => vibe.queryVibeEntitlement(client, 'pro', 'not-a-uuid'), { message: 'invalid_provider_result' })
  for (const tier of ['basic', 'constructor', '']) await assert.rejects(() => vibe.queryVibeEntitlement(client, tier, ACCOUNT), { message: 'invalid_provider_result' })
})

test('ALLOW returns the provider window and tolerates small clock skew only', async () => {
  const now = Date.parse('2026-11-29T12:00:00Z')
  const allow = from => fakeClient({ decision: 'ALLOW', validFrom: shanghai(from), validUntil: shanghai(now + 30 * 86400_000) })
  const ok = await vibe.queryVibeEntitlement(allow(now + 10_000), 'pro', ACCOUNT, now)
  assert.equal(ok.options.length, 1)
  assert.equal(ok.validUntil, new Date(now + 30 * 86400_000).toISOString())
  assert.equal(ok.purchaseUrl, null)
  await assert.rejects(() => vibe.queryVibeEntitlement(allow(now + 5 * 60_000), 'pro', ACCOUNT, now), { message: 'invalid_provider_result' })
  const expired = fakeClient({ decision: 'ALLOW', validFrom: shanghai(now - 40 * 86400_000), validUntil: shanghai(now - 1000) })
  await assert.rejects(() => vibe.queryVibeEntitlement(expired, 'pro', ACCOUNT, now), { message: 'invalid_provider_result' })
})

test('existing rights survive a stopped-sale product; no purchase entry is invented', async () => {
  const now = Date.now()
  const stopped = fakeClient({ decision: 'ALLOW', capabilityStatus: 'DISABLED', validFrom: shanghai(now - 86400_000), validUntil: shanghai(now + 86400_000) }, { capabilityStatus: 'DISABLED' })
  assert.equal((await vibe.queryVibeEntitlement(stopped, 'pro', ACCOUNT, now)).decision, 'ALLOW')
  const closed = fakeClient({ decision: 'PURCHASE_REQUIRED', capabilityStatus: 'DISABLED' }, { capabilityStatus: 'DISABLED' })
  const result = await vibe.queryVibeEntitlement(closed, 'pro', ACCOUNT, now)
  assert.equal(result.purchaseUrl, null)
  assert.equal(result.purchaseQrCode, null)
})

test('gateway failures and unsigned/unknown results never become a decision', async () => {
  const failing = { exec: async () => ({ code: '20000', subCode: 'isp.unknow-error' }) }
  await assert.rejects(() => vibe.queryVibeEntitlement(failing, 'pro', ACCOUNT), { message: 'provider_unavailable' })
  const throwing = { exec: async () => { throw new Error('验签失败') } }
  await assert.rejects(() => vibe.queryVibeEntitlement(throwing, 'pro', ACCOUNT), { message: 'provider_unavailable' })
  await assert.rejects(() => vibe.queryVibeEntitlement(fakeClient({ decision: 'MAYBE' }), 'pro', ACCOUNT), { message: 'invalid_provider_result' })
})

test('configuration requires the switch and all three server secrets', () => {
  assert.equal(vibe.vibeConfigurationReady({}), false)
  assert.equal(vibe.vibeConfigurationReady({ VIBE_PAY_ENABLED: 'true', ALIPAY_APP_ID: '2021000000000000', ALIPAY_PRIVATE_KEY: 'k' }), false)
  assert.throws(() => vibe.createVibeClient({ ALIPAY_APP_ID: 'abc', ALIPAY_PRIVATE_KEY: 'k', ALIPAY_PUBLIC_KEY: 'k' }), { message: 'configuration_required' })
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
  const client = vibe.createVibeClient({ ALIPAY_APP_ID: '2021000000000000',
    ALIPAY_PRIVATE_KEY: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString().replace(/\n/g, '\\n'),
    ALIPAY_PUBLIC_KEY: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') })
  assert.equal(client.config.signType, 'RSA2')
  assert.equal(client.config.gateway, 'https://openapi.alipay.com/gateway.do')
  const weak = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 })
  assert.throws(() => vibe.normalizeVibePrivateKey(weak.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()), { message: 'configuration_required' })
})

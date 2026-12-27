const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { generateKeyPairSync } = require('node:crypto')
const vm = require('node:vm')
const ts = require('typescript')

function load(name, imports = {}) {
  const exports = {}
  const file = path.join(__dirname, '../src/lib', name + '.ts')
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText
  vm.runInNewContext(code, { exports, URL, URLSearchParams, process, require: key => imports[key] ?? require(key) })
  return exports
}

const order = '12345678-ad12-4fee-81ab-123456789abc'
const totals = { id: order, total_cents: 368 }
const checkout = load('paperCheckout')
const commerce = load('commerce')
const sdk = load('vibePay')
const deps = { './commerce': commerce, './paperCheckout': checkout, './vibePay': sdk }
const configured = load('paperAlipay', deps)

test('paper cashier signs the exact confirmed CNY amount for the appropriate Alipay website product', () => {
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const config = configured.paperPaymentConfig({
    ALIPAY_APP_ID: '2026122500000000',
    ALIPAY_PRIVATE_KEY: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    ALIPAY_PUBLIC_KEY: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    PAPER_ALIPAY_SELLER_ID: '2088000000000001',
    PAPER_CHECKOUT_SECRET: 'e'.repeat(43), PAPER_ALIPAY_DESKTOP: 'true', PAPER_ALIPAY_MOBILE: 'true',
  })
  assert.ok(config)
  for (const [channel, method, product] of [
    ['desktop', 'alipay.trade.page.pay', 'FAST_INSTANT_TRADE_PAY'],
    ['mobile', 'alipay.trade.wap.pay', 'QUICK_WAP_WAY'],
  ]) {
    const url = new URL(configured.paperCashier(config, totals, channel))
    assert.equal(url.origin, 'https://openapi.alipay.com')
    assert.equal(url.pathname, '/gateway.do')
    assert.equal(url.searchParams.get('method'), method)
    const orderBody = JSON.parse(url.searchParams.get('biz_content'))
    assert.equal(orderBody.total_amount, '3.68')
    assert.equal(orderBody.product_code, product)
    assert.equal(checkout.paperOrderId(orderBody.out_trade_no), order)
    assert.equal(new URL(url.searchParams.get('return_url')).searchParams.get('order'), order)
    assert.equal(new URL(url.searchParams.get('notify_url')).pathname, '/api/paper-service/notify/')
    assert.ok(url.searchParams.get('sign'))
  }
})

test('only the expected signed trade can provide payment proof, and provider money is parsed exactly', async () => {
  let response
  const { queryPaperPayment } = load('paperAlipay', {
    ...deps, './vibePay': { createAlipaySdk: () => ({ exec: async (method, params, options) => {
      assert.equal(method, 'alipay.trade.query')
      assert.equal(params.bizContent.outTradeNo, checkout.paperTradeNumber(order))
      assert.equal(options.validateSign, true)
      return response
    } }) },
  })
  const config = { sellerId: '2088000000000001' }
  response = { code: '40004', subCode: 'ACQ.TRADE_NOT_EXIST' }
  assert.equal((await queryPaperPayment(config, order)).status, 'pending')
  response = { code: '10000', tradeStatus: 'TRADE_SUCCESS', tradeNo: '2026122500000001', outTradeNo: 'other_order', totalAmount: '3.68' }
  await assert.rejects(() => queryPaperPayment(config, order), /Unconfirmed/)
  response.outTradeNo = checkout.paperTradeNumber(order)
  response.sellerId = '2088000000000002'
  await assert.rejects(() => queryPaperPayment(config, order), /Unconfirmed/)
  response.sellerId = config.sellerId
  assert.equal((await queryPaperPayment(config, order)).total, 368)
  response.totalAmount = '3.681'
  await assert.rejects(() => queryPaperPayment(config, order), /Invalid Alipay amount/)
  response.totalAmount = '3.68'
  response.tradeStatus = 'TRADE_CLOSED'
  assert.equal((await queryPaperPayment(config, order)).status, 'closed')
})

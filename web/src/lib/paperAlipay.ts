// Server only.
import { createClient } from '@supabase/supabase-js'
import { formatCny } from './commerce'
import { centsFromProvider, PAPER_CHECKOUT_PATH, PAPER_REQUEST_HISTORY, paperTradeNumber, type PaperChannel, type PaperOrder } from './paperCheckout'
import { createAlipaySdk } from './vibePay'

const origin = 'https://ecepaper.siyan.me'
const notifyUrl = origin + '/api/paper-service/notify/'

export function paperPaymentConfig(env = process.env) {
  const appId = env.PAPER_ALIPAY_APP_ID ?? env.ALIPAY_APP_ID
  const privateKey = env.PAPER_ALIPAY_PRIVATE_KEY ?? env.ALIPAY_PRIVATE_KEY
  const publicKey = env.PAPER_ALIPAY_PUBLIC_KEY ?? env.ALIPAY_PUBLIC_KEY
  const sellerId = env.PAPER_ALIPAY_SELLER_ID
  const token = env.PAPER_CHECKOUT_SECRET
  if (!appId || !privateKey || !publicKey || !sellerId || !/^\d{16}$/.test(sellerId)
    || !token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null
  const channels: PaperChannel[] = []
  if (env.PAPER_ALIPAY_DESKTOP === 'true') channels.push('desktop')
  if (env.PAPER_ALIPAY_MOBILE === 'true') channels.push('mobile')
  return { appId, privateKey, publicKey, sellerId, token, channels }
}
type Config = NonNullable<ReturnType<typeof paperPaymentConfig>>

export function paperAlipaySdk(config: Config) {
  return createAlipaySdk({ ALIPAY_APP_ID:config.appId, ALIPAY_PRIVATE_KEY:config.privateKey, ALIPAY_PUBLIC_KEY:config.publicKey })
}

export function paperApiClient(accessToken?: string) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !key) throw new Error('Missing database configuration')
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: {
      headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
      fetch: (input, init) => fetch(input, { ...init, cache: 'no-store', signal: AbortSignal.timeout(10_000) }),
    },
  })
}

export function paperCashier(config: Config, order: PaperOrder, channel: PaperChannel): string {
  const mobile = channel === 'mobile'
  const url = paperAlipaySdk(config).pageExecute(mobile ? 'alipay.trade.wap.pay' : 'alipay.trade.page.pay', 'GET', {
    returnUrl: `${origin}${PAPER_CHECKOUT_PATH}?order=${order.id}&returned=1`,
    notifyUrl,
    bizContent: {
      outTradeNo: paperTradeNumber(order.id),
      subject: '学前教育前沿 · 论文服务',
      totalAmount: formatCny(order.total_cents).slice(1),
      productCode: mobile ? 'QUICK_WAP_WAY' : 'FAST_INSTANT_TRADE_PAY',
      timeoutExpress: '30m',
      ...(mobile ? { quitUrl: origin + PAPER_REQUEST_HISTORY } : {}),
    },
  })
  const target = new URL(url)
  if (target.origin !== 'https://openapi.alipay.com' || target.pathname !== '/gateway.do') throw new Error('Unexpected cashier URL')
  return target.href
}

type Outcome = { status: 'pending' } | { status: 'closed'; total: number } | { status: 'paid'; total: number; tradeNo: string }
export async function queryPaperPayment(config: Config, id: string): Promise<Outcome> {
  const expected = paperTradeNumber(id)
  const result = await paperAlipaySdk(config).exec('alipay.trade.query', { bizContent: { outTradeNo: expected } }, { validateSign: true })
  if (result.code === '40004' && result.subCode === 'ACQ.TRADE_NOT_EXIST') return { status: 'pending' }
  if (result.code !== '10000' || result.outTradeNo !== expected
    || (result.sellerId != null && result.sellerId !== config.sellerId)) throw new Error('Unconfirmed Alipay response')
  if (result.tradeStatus === 'WAIT_BUYER_PAY') return { status: 'pending' }
  const cents = centsFromProvider(result.totalAmount)
  if (cents === null || cents <= 0) throw new Error('Invalid Alipay amount')
  if (result.tradeStatus === 'TRADE_CLOSED') return { status: 'closed', total: cents }
  if (!['TRADE_SUCCESS','TRADE_FINISHED'].includes(result.tradeStatus) ||
    typeof result.tradeNo !== 'string' || !/^\d{16,64}$/.test(result.tradeNo)) throw new Error('Unconfirmed Alipay trade')
  return { status: 'paid', total: cents, tradeNo: result.tradeNo }
}

export async function applyPaperPayment(config: Config, id: string, outcome: Outcome) {
  if (outcome.status === 'pending') return
  const params = { p_token: config.token, p_order_id: id, p_total_cents: outcome.total }
  const db = paperApiClient()
  const status = outcome.status === 'paid'
    ? await db.rpc('fulfill_paper_order', { ...params, p_trade_no: outcome.tradeNo })
    : await db.rpc('close_paper_order', params)
  if (status.error || (outcome.status === 'paid' && status.data !== true)) throw new Error('Paper payment could not be posted')
}

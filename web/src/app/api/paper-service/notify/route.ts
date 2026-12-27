import { applyPaperPayment, paperAlipaySdk, paperPaymentConfig, queryPaperPayment } from '@/lib/paperAlipay'
import { centsFromProvider, paperOrderId } from '@/lib/paperCheckout'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const reply = (ok: boolean) => new Response(ok ? 'success' : 'failure', { status: ok ? 200 : 400, headers: { 'Cache-Control': 'no-store' } })

export async function POST(request: Request) {
  const config = paperPaymentConfig()
  if (!config || !request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')) return reply(false)
  try {
    const raw = await request.text()
    if (raw.length > 16_384) return reply(false)
    const fields = new URLSearchParams(raw)
    const notice = Object.fromEntries(fields)
    if (fields.size !== Object.keys(notice).length || notice.sign_type !== 'RSA2' ||
      notice.app_id !== config.appId || notice.seller_id !== config.sellerId ||
      !paperAlipaySdk(config).checkNotifySignV2(notice)) return reply(false)
    const id = paperOrderId(notice.out_trade_no ?? '')
    if (!id || !['TRADE_SUCCESS','TRADE_FINISHED','TRADE_CLOSED'].includes(notice.trade_status)) return reply(false)
    const confirmed = await queryPaperPayment(config, id)
    if (confirmed.status === 'pending' || (confirmed.status === 'closed') !== (notice.trade_status === 'TRADE_CLOSED')
      || centsFromProvider(notice.total_amount) !== confirmed.total
      || (confirmed.status === 'paid' && confirmed.tradeNo !== notice.trade_no)) return reply(false)
    await applyPaperPayment(config, id, confirmed)
    return reply(true)
  } catch { return reply(false) }
}

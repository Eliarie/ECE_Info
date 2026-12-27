import { NextResponse } from 'next/server'
import { applyPaperPayment, paperAlipaySdk, paperApiClient, paperCashier, paperPaymentConfig, queryPaperPayment } from '@/lib/paperAlipay'
import { UUID_PATTERN, type PaperOrder } from '@/lib/paperCheckout'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const respond = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { 'Cache-Control': 'private, no-store', Vary: 'Authorization' } })
const invalid = () => respond({ error: '订单参数无效。' }, 400)

export function GET() {
  const config = paperPaymentConfig()
  try {
    if (config?.channels.length) paperAlipaySdk(config)
    return respond({ channels: config?.channels ?? [] })
  } catch { return respond({ channels: [] }) }
}

export async function POST(request: Request) {
  const access = /^Bearer ([^\s]{16,8192})$/i.exec(request.headers.get('authorization') ?? '')?.[1]
  if (!access) return respond({ error: '请先登录。' }, 401)
  try {
    const raw = await request.text()
    if (raw.length > 1200) return invalid()
    const body: unknown = JSON.parse(raw)
    if (!body || typeof body !== 'object' || Array.isArray(body)) return invalid()
    const input = body as Record<string, unknown>
    const { op, id, ids, channel } = input
    if (op === 'create') {
      if (Object.keys(input).length !== 2 || !Array.isArray(ids) || ids.length < 1 || ids.length > 10
        || ids.some(value => typeof value !== 'string' || !UUID_PATTERN.test(value))) return invalid()
    } else if (op === 'pay' || op === 'verify') {
      if (typeof id !== 'string' || !UUID_PATTERN.test(id) || Object.keys(input).length !== (op === 'pay' ? 3 : 2)
        || (op === 'pay' && channel !== 'desktop' && channel !== 'mobile')) return invalid()
    } else return invalid()

    const db = paperApiClient(access)
    const { data, error } = await db.auth.getUser(access)
    if (error || !data.user?.email_confirmed_at) return respond({ error: '请登录并验证邮箱。' }, 401)
    const config = paperPaymentConfig()
    if (!config || (op !== 'verify' && !config.channels.length)) return respond({ error: '论文在线收款暂未开放。' }, 503)
    if (op === 'create') {
      const order = await paperApiClient().rpc('create_paper_order', { p_token: config.token, p_owner_id: data.user.id, p_request_ids: ids })
      if (order.error || typeof order.data !== 'string') return respond({ error: '所选申请暂时无法合并，请刷新申请进度。' }, 409)
      return respond({ id: order.data })
    }

    const lookup = await db.rpc('get_paper_order', { p_order_id: id })
    if (lookup.error || !lookup.data?.id) return respond({ error: '此账号未找到这笔订单。' }, 404)
    const order = lookup.data as PaperOrder
    if (order.paid_at || order.closed_at) return respond({ status: order.paid_at ? 'paid' : 'closed' })
    if (op === 'pay' && (!config.channels.includes(channel as 'desktop' | 'mobile'))) {
      return respond({ error: '当前设备的支付宝收款通道尚未开通。' }, 503)
    }
    const result = await queryPaperPayment(config, order.id)
    if (result.status !== 'pending') {
      await applyPaperPayment(config, order.id, result)
      return respond({ status: result.status })
    }
    return respond(op === 'pay' ? { url: paperCashier(config, order, channel as 'desktop' | 'mobile') } : { status: 'pending' })
  } catch (error) {
    if (error instanceof SyntaxError) return invalid()
    return respond({ error: '暂时无法核对支付宝状态。若已付款，请稍后查询。' }, 503)
  }
}

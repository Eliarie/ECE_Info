import { createClient } from '@supabase/supabase-js'
import { NextResponse } from 'next/server'
import { refreshVibeMembership } from '@/lib/vibePayAccess'
import { VibePayError } from '@/lib/vibePay'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Authorization' }
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers })
async function handle(request: Request, force: boolean) {
  const match = /^Bearer ([^\s]{16,8192})$/i.exec(request.headers.get('authorization') ?? '')
  if (!match) return reply({ reason: 'sign_in_required', error: '请先登录后查询支付宝会员权益。' }, 401)
  // The route accepts no browser-selected beneficiary, product, price, or dates.
  if (new URL(request.url).search) {
    return reply({ reason: 'invalid_request', error: '付款查询不接受自定义账号、商品或权益参数。' }, 400)
  }
  if (force) {
    const raw = await request.text()
    if (raw.length > 128) return reply({ reason: 'invalid_request', error: '付款查询参数无效。' }, 400)
    if (raw.trim()) {
      try { const body = JSON.parse(raw); if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) throw new Error('Unexpected parameters') }
      catch { return reply({ reason: 'invalid_request', error: '付款查询不接受自定义账号、商品或权益参数。' }, 400) }
    }
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !key) return reply({ reason: 'configuration_required', error: '支付宝收款仍在配置，暂未开放付款。' }, 503)
  try {
    const client = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { headers: { Authorization: `Bearer ${match[1]}` }, fetch: (input, init) => fetch(input, { ...init, cache: 'no-store', signal: AbortSignal.timeout(10_000) }) },
    })
    const { data, error } = await client.auth.getUser(match[1])
    if (error || !data.user) return reply({ reason: 'sign_in_required', error: '登录状态已过期，请重新登录。' }, 401)
    if (!data.user.email_confirmed_at) return reply({ reason: 'email_unconfirmed', error: '请先完成本站邮箱验证。' }, 403)
    return reply(await refreshVibeMembership(client, data.user.id, force))
  } catch (error) {
    const reason = error instanceof VibePayError ? error.reason : 'provider_unavailable'
    return reply({ reason, error: reason === 'configuration_required' ? '支付宝收款仍在配置，暂未开放付款。'
      : reason === 'fulfillment_pending' ? '支付宝权益已查询，但本站开通尚待确认。请稍后刷新，不要重复付款。'
      : '暂时无法确认支付宝权益，请稍后刷新；这不代表付款失败，请勿重复付款。' }, 503)
  }
}
export const GET = (request: Request) => handle(request, false)
export const POST = (request: Request) => handle(request, true)

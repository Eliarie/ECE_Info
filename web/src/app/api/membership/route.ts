import { createClient } from '@supabase/supabase-js'
import { NextResponse } from 'next/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store', Vary: 'Authorization' }
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: PRIVATE_HEADERS })

/** Read only the authenticated account. A displayed price is never payment proof. */
export async function GET(request: Request) {
  const authorization = request.headers.get('authorization') ?? ''
  const match = /^Bearer ([^\s]{16,8192})$/i.exec(authorization)
  if (!match) return reply({ error: '请先登录后查看会员权益。', reason: 'sign_in_required' }, 401)

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !key) return reply({ error: '会员服务尚在准备中。', reason: 'membership_unavailable' }, 503)

  try {
    const client = createClient(url, key, {
      global: {
        headers: { Authorization: `Bearer ${match[1]}` },
        fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(10_000), cache: 'no-store' }),
      },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    // A server-confirmed user record is required; never trust a browser's user ID.
    const { data: account, error: accountError } = await client.auth.getUser(match[1])
    if (accountError || !account.user) {
      const status = accountError?.status && accountError.status >= 500 ? 503 : 401
      return reply({ error: status === 401 ? '登录已过期，请重新登录。' : '暂时无法核验账号，请重试。', reason: status === 401 ? 'sign_in_required' : 'membership_unavailable' }, status)
    }
    if (!account.user.email_confirmed_at) return reply({ error: '请先完成注册邮箱验证。', reason: 'email_unconfirmed' }, 403)

    const { data, error } = await client.rpc('get_membership_summary')
    if (error || !data || typeof data !== 'object' || !['free', 'weekly', 'topic'].includes(data.plan)) {
      return reply({ error: '会员账户功能尚未开放，当前可继续免费浏览和收藏。', reason: 'membership_preparing' }, 503)
    }
    const credits = ['domestic_credits', 'international_credits', 'choice_credits'] as const
    if (credits.some((field) => !Number.isSafeInteger(data[field]) || data[field] < 0)) {
      return reply({ error: '暂时无法读取权益，请重试。', reason: 'membership_unavailable' }, 503)
    }
    // This release is a preview. No checkout, paid-data gate or automatic delivery
    // exists yet; database flags alone must not advertise an available service.
    return reply({
      plan: data.plan,
      expires_at: data.expires_at ?? null,
      trial_expires_at: data.trial_expires_at ?? null,
      domestic_credits: data.domestic_credits,
      international_credits: data.international_credits,
      choice_credits: data.choice_credits,
      referral_code: null,
      enabled: false,
      paper_service_enabled: false,
      referral_enabled: false,
      status: 'preparing',
    })
  } catch {
    // Do not log bearer tokens, account information or upstream error payloads.
    return reply({ error: '暂时无法读取权益，请稍后重试。', reason: 'membership_unavailable' }, 503)
  }
}

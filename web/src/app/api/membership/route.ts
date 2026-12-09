import { createClient } from '@supabase/supabase-js'
import { NextResponse } from 'next/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store', Vary: 'Authorization' }
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: PRIVATE_HEADERS })

/** Initialize explicitly, then read only the server-confirmed current account. */
async function membership(request: Request, claim: boolean) {
  const match = /^Bearer ([^\s]{16,8192})$/i.exec(request.headers.get('authorization') ?? '')
  if (!match) return reply({ error: '请先登录后查看会员权益。', reason: 'sign_in_required' }, 401)
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !key) return reply({ error: '会员服务暂时无法连接。', reason: 'membership_unavailable' }, 503)

  try {
    const client = createClient(url, key, {
      global: {
        headers: { Authorization: `Bearer ${match[1]}` },
        fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(10_000), cache: 'no-store' }),
      },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    const { data: account, error: accountError } = await client.auth.getUser(match[1])
    if (accountError || !account.user) {
      const status = accountError?.status && accountError.status >= 500 ? 503 : 401
      return reply({ error: status === 401 ? '登录已过期，请重新登录。' : '暂时无法核验账号，请重试。', reason: status === 401 ? 'sign_in_required' : 'membership_unavailable' }, status)
    }
    if (!account.user.email_confirmed_at) return reply({ error: '请先完成注册邮箱验证。', reason: 'email_unconfirmed' }, 403)
    const requestedOwner = new URL(request.url).searchParams.get('user_id')
    if (requestedOwner && requestedOwner !== account.user.id) return reply({ error: '只能查看当前账号的权益。', reason: 'account_mismatch' }, 403)

    let inviteCode: string | null = null
    if (claim) {
      const raw = await request.text()
      if (raw.length > 2048) return reply({ error: '邀请请求过长。', reason: 'invalid_request' }, 413)
      let body
      try { body = JSON.parse(raw) } catch { return reply({ error: '邀请请求无效。', reason: 'invalid_request' }, 400) }
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => key !== 'invite_code')
        || typeof body.invite_code !== 'string' || !/^[a-f0-9]{32}$/i.test(body.invite_code)) {
        return reply({ error: '邀请码无效。', reason: 'invalid_request' }, 400)
      }
      inviteCode = body.invite_code.toLowerCase()
    }
    // Idempotent SQL uses registration time, so refreshes never extend a trial.
    const { data: initialized, error: initializationError } = await client.rpc('initialize_membership')
    if (initializationError) return reply({ error: '会员权益暂时无法连接，原有收藏和保存记录仍可使用。', reason: 'membership_unavailable' }, 503)
    if (process.env.VIBE_PAY_ENABLED === 'true' && initialized?.admin_access !== true) {
      // Provider outages never invent a new grant or erase an already verified
      // entitlement. Its last verified expiry still governs access until a
      // successful signed refresh confirms a changed decision.
      try { await (await import('@/lib/vibePayAccess')).refreshVibeMembership(client, account.user.id) } catch { /* Explicit payment page provides retry/status. */ }
    }
    if (inviteCode) {
      const { error: referralError } = await client.rpc('claim_membership_referral', { p_code: inviteCode })
      if (referralError) {
        const ineligible = ['22023', '42501'].includes(referralError.code)
        return reply({ error: ineligible ? '此邀请不适用于当前账号。' : '邀请暂时无法绑定，请重试。', reason: ineligible ? 'referral_ineligible' : 'membership_unavailable' }, ineligible ? 409 : 503)
      }
    }
    const { data, error } = await client.rpc('get_membership_summary')
    if (error || !data || typeof data !== 'object' || !['free', 'weekly', 'topic'].includes(data.plan)
      || ['domestic_credits', 'international_credits', 'choice_credits', 'remaining_days', 'trial_remaining_days'].some(field => !Number.isSafeInteger(data[field]) || data[field] < 0)
      || ['enabled', 'paper_service_enabled', 'referral_enabled'].some(field => typeof data[field] !== 'boolean')) {
      return reply({ error: '暂时无法读取权益，请重试。', reason: 'membership_unavailable' }, 503)
    }
    return reply({
      plan: data.plan,
      admin_access: data.admin_access === true,
      expires_at: data.expires_at ?? null,
      trial_expires_at: data.trial_expires_at ?? null,
      remaining_days: data.remaining_days,
      trial_remaining_days: data.trial_remaining_days,
      tracking_count: Number.isSafeInteger(data.tracking_count) && data.tracking_count >= 0 ? data.tracking_count : 0,
      tracking_limit: 3,
      domestic_credits: data.domestic_credits,
      international_credits: data.international_credits,
      choice_credits: data.choice_credits,
      referral_code: data.referral_enabled && typeof data.referral_code === 'string' ? data.referral_code : null,
      enabled: data.enabled,
      paper_service_enabled: data.paper_service_enabled,
      referral_enabled: data.referral_enabled,
      status: data.enabled ? 'active' : 'preparing',
    })
  } catch {
    // Never log bearer tokens, account information or upstream payloads.
    return reply({ error: '暂时无法读取权益，请稍后重试。', reason: 'membership_unavailable' }, 503)
  }
}

export async function GET(request: Request) { return membership(request, false) }
export async function POST(request: Request) { return membership(request, true) }

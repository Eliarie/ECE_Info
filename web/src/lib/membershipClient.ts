export type MembershipSummary = {
  plan: 'free' | 'weekly' | 'topic'
  admin_access?: boolean
  expires_at: string | null
  trial_expires_at: string | null
  remaining_days: number
  trial_remaining_days: number
  tracking_count: number
  tracking_limit: number
  domestic_credits: number
  international_credits: number
  choice_credits: number
  referral_code: string | null
  enabled: boolean
  paper_service_enabled: boolean
  referral_enabled: boolean
  status: 'active' | 'preparing'
}

export class MembershipClientError extends Error {
  constructor(message: string, public reason: string, public status: number) { super(message) }
}

/** Uses only the authenticated bearer; no browser-supplied account identity. */
export async function requestMembership(accessToken: string, inviteCode?: string): Promise<MembershipSummary> {
  const response = await fetch('/api/membership/', {
    method: inviteCode ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${accessToken}`, ...(inviteCode ? { 'Content-Type': 'application/json' } : {}) },
    ...(inviteCode ? { body: JSON.stringify({ invite_code: inviteCode }) } : {}),
    cache: 'no-store',
    signal: AbortSignal.timeout(12_000),
  })
  const data = await response.json()
  if (!response.ok) throw new MembershipClientError(data.error ?? '暂时无法读取会员权益，请重试。', data.reason ?? 'membership_unavailable', response.status)
  if (!data || !['free', 'weekly', 'topic'].includes(data.plan)
    || ['domestic_credits', 'international_credits', 'choice_credits', 'remaining_days', 'trial_remaining_days'].some(field => !Number.isSafeInteger(data[field]) || data[field] < 0)
    || ['enabled', 'paper_service_enabled', 'referral_enabled'].some(field => typeof data[field] !== 'boolean')) {
    throw new MembershipClientError('会员权益响应无效，请重试。', 'membership_unavailable', 503)
  }
  return data as MembershipSummary
}

const PENDING_INVITE = 'membership_pending_invite'
const INVITE_CODE = /^[a-f0-9]{32}$/i

/** Preserve the first local invitation; the server separately enforces first attachment. */
export function capturePendingInvite(storage: Pick<Storage, 'getItem' | 'setItem'>, search: string) {
  const code = new URLSearchParams(search).get('invite')
  if (code && INVITE_CODE.test(code) && !storage.getItem(PENDING_INVITE)) storage.setItem(PENDING_INVITE, code.toLowerCase())
}

export async function initializeAccountMembership(accessToken: string, storage: Pick<Storage, 'getItem' | 'removeItem'>) {
  const code = storage.getItem(PENDING_INVITE)
  // Initialize even when a stale/invalid invitation cannot attach. Temporary
  // referral failures retain the pending code for a later authenticated visit.
  const summary = await requestMembership(accessToken)
  if (code && INVITE_CODE.test(code) && summary.referral_enabled) {
    try {
      const claimed = await requestMembership(accessToken, code)
      if (storage.getItem(PENDING_INVITE) === code) storage.removeItem(PENDING_INVITE)
      return claimed
    } catch (error) {
      if (error instanceof MembershipClientError && error.reason === 'referral_ineligible'
        && storage.getItem(PENDING_INVITE) === code) storage.removeItem(PENDING_INVITE)
      throw error
    }
  }
  return summary
}

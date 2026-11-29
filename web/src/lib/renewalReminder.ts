// Pure reminder rules, shared by the header banner and offline tests.
const BEFORE_MS = 3 * 86400_000
const AFTER_MS = 14 * 86400_000
export const LAST_PAID = 'membership_last_paid_expiry'
export const DISMISSED = 'membership_reminder_dismissed'
const day = (value: string) => new Date(value).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric' })

export type Reminder = { key: string; text: string; action: string }
export function reminderFor(summary: { plan: string; expires_at: string | null; trial_expires_at: string | null } | null, lastPaid: string | null, now = Date.now()): Reminder | null {
  if (!summary) return null
  const end = summary.expires_at ? Date.parse(summary.expires_at) : NaN
  if (summary.plan !== 'free' && Number.isFinite(end) && end > now && end - now <= BEFORE_MS) {
    const trial = summary.trial_expires_at !== null && Date.parse(summary.trial_expires_at) === end
    const name = summary.plan === 'weekly' ? 'Plus' : 'Pro'
    return trial
      ? { key: `trial:${summary.expires_at}`, text: `${name} 试用将于${day(summary.expires_at!)}结束`, action: '开通' }
      : { key: `ending:${summary.expires_at}`, text: `${name} 将于${day(summary.expires_at!)}到期，不会自动扣费`, action: '续费' }
  }
  const lapsed = lastPaid ? Date.parse(lastPaid) : NaN
  if (summary.plan === 'free' && Number.isFinite(lapsed) && lapsed <= now && now - lapsed <= AFTER_MS) {
    return { key: `lapsed:${lastPaid}`, text: `会员已于${day(lastPaid!)}到期`, action: '续费' }
  }
  return null
}


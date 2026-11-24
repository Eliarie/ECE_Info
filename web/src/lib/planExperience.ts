import type { MembershipPlan } from './commerce'

export type PreviewPlan = MembershipPlan

/** Design-preview rules only. These values never grant server-side access. */
export const PLAN_EXPERIENCE = {
  free: { nameZh: 'Free', nameEn: 'Free', monthlyPriceCents: 0, weeklyAccess: false, topicLimit: 0 },
  weekly: { nameZh: 'Plus', nameEn: 'Plus', monthlyPriceCents: 599, weeklyAccess: true, topicLimit: 0 },
  topic: { nameZh: 'Pro', nameEn: 'Pro', monthlyPriceCents: 999, weeklyAccess: true, topicLimit: 3 },
} as const

export const PREVIEW_PLANS: readonly PreviewPlan[] = ['free', 'weekly', 'topic']

export function isPreviewPlan(value: unknown): value is PreviewPlan {
  return value === 'free' || value === 'weekly' || value === 'topic'
}

export function hasWeeklyAccess(plan: PreviewPlan): boolean {
  return PLAN_EXPERIENCE[plan].weeklyAccess
}

export function hasTopicTracking(plan: PreviewPlan): boolean {
  return PLAN_EXPERIENCE[plan].topicLimit > 0
}

export function isLocalPreviewHost(hostname: string): boolean {
  return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(hostname.toLowerCase())
}

/** A valid initial URL choice takes precedence; stale/invalid stored values are ignored. */
export function initialPreviewPlan(search: string, stored: string | null): PreviewPlan {
  const requested = new URLSearchParams(search).get('preview_plan')
  return isPreviewPlan(requested) ? requested : isPreviewPlan(stored) ? stored : 'free'
}

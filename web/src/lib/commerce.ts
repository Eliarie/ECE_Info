/** Prices are integer CNY cents. This catalogue is informational, never payment proof. */
export const PLAN_CATALOG = {
  free: { id: 'free', name: '免费浏览', monthlyPriceCents: 0, trackedThemeLimit: 0 },
  weekly: { id: 'weekly', name: '周报会员', monthlyPriceCents: 399, trackedThemeLimit: 0 },
  topic: { id: 'topic', name: '主题会员', monthlyPriceCents: 599, trackedThemeLimit: 3 },
} as const

export type MembershipPlan = keyof typeof PLAN_CATALOG
export const PAPER_PRICES = { domestic: 99, international: 199 } as const
export const MAX_PAPERS_PER_ORDER = 100
export const MAX_PAPER_CREDITS = 100_000

export type PaperServiceInput = {
  /** Count only papers requiring paid assistance; open-access full text is free. */
  domestic: number
  international: number
  domesticCredits?: number
  internationalCredits?: number
  /** English full-text translation count, independent of paid retrieval (public or supplied sources may be translated). */
  translations?: number
}

function boundedInteger(value: number, max: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) {
    throw new RangeError(`${label} must be an integer between 0 and ${max}`)
  }
  return value
}

/** Same-region credits apply first. Only remaining paid items count for 10% off. */
export function quotePaperService(input: PaperServiceInput) {
  const domestic = boundedInteger(input.domestic, MAX_PAPERS_PER_ORDER, 'domestic')
  const international = boundedInteger(input.international, MAX_PAPERS_PER_ORDER, 'international')
  if (domestic + international > MAX_PAPERS_PER_ORDER) {
    throw new RangeError(`An order may contain at most ${MAX_PAPERS_PER_ORDER} papers`)
  }
  const domesticCredits = boundedInteger(input.domesticCredits ?? 0, MAX_PAPER_CREDITS, 'domesticCredits')
  const internationalCredits = boundedInteger(input.internationalCredits ?? 0, MAX_PAPER_CREDITS, 'internationalCredits')
  const translations = boundedInteger(input.translations ?? 0, MAX_PAPERS_PER_ORDER, 'translations')
  const translationCents = translations * 100
  const domesticCreditsUsed = Math.min(domestic, domesticCredits)
  const internationalCreditsUsed = Math.min(international, internationalCredits)
  const domesticPaid = domestic - domesticCreditsUsed
  const internationalPaid = international - internationalCreditsUsed
  const paidCount = domesticPaid + internationalPaid
  const originalCents = domestic * PAPER_PRICES.domestic + international * PAPER_PRICES.international
  const creditValueCents = domesticCreditsUsed * PAPER_PRICES.domestic + internationalCreditsUsed * PAPER_PRICES.international
  const subtotalCents = originalCents - creditValueCents
  const discountApplied = paidCount >= 2
  // Integer arithmetic, half up on the aggregate (e.g. 198 * 90% = 178.2 -> 178).
  const retrievalTotalCents = discountApplied ? Math.floor((subtotalCents * 9 + 5) / 10) : subtotalCents
  const totalCents = retrievalTotalCents + translationCents
  return {
    domestic, international, domesticCreditsUsed, internationalCreditsUsed,
    domesticPaid, internationalPaid, paidCount, originalCents, creditValueCents,
    subtotalCents, discountApplied, discountPercent: discountApplied ? 10 : 0,
    translations, translationCents, retrievalTotalCents,
    discountCents: subtotalCents - retrievalTotalCents, totalCents,
  }
}

export function formatCny(cents: number): string {
  boundedInteger(cents, Number.MAX_SAFE_INTEGER, 'cents')
  return `¥${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`
}

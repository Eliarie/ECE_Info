export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export const PAPER_REQUEST_HISTORY = '/account/?papers=history#account-deliveries'
export const PAPER_CHECKOUT_PATH = '/paper-checkout/'
export type PaperChannel = 'desktop' | 'mobile'
export type PaperOrder = {
  id: string
  subtotal_cents: number
  discount_cents: number
  total_cents: number
  created_at: string
  paid_at: string | null
  closed_at: string | null
  items: { id: string; title: string; amount_cents: number; includes_pdf: boolean; includes_word: boolean }[]
}

export function paperTradeNumber(orderId: string): string {
  if (!UUID_PATTERN.test(orderId)) throw new Error('Invalid paper order ID')
  return 'ECEPDF' + orderId.replace(/-/g, '')
}

export function paperOrderId(tradeNumber: string): string | null {
  const match = /^ECEPDF([\da-f]{8})([\da-f]{4})([\da-f]{4})([\da-f]{4})([\da-f]{12})$/.exec(tradeNumber)
  return match ? match.slice(1).join('-') : null
}

export function centsFromProvider(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d{1,5}(?:\.\d{1,2})?$/.test(value)) return null
  const [whole, fraction = ''] = value.split('.')
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
}

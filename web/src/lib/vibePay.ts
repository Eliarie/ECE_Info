// Server-only payment adapter. Never import this module into a client component.
import { createHmac, createPrivateKey, createPublicKey } from 'node:crypto'
import { AlipaySdk } from 'alipay-sdk'

// Two separate 即刻收 duration-pack products. Plus unlocks the full weekly
// digests; Pro adds topic tracking. Each is queried and recorded on its own.
export const VIBE_PRODUCTS = {
  plus: { productId: 'DIRECT_5deb1754176f3999b21113e04ae0eedc', plan: 'weekly', label: 'Plus' },
  pro: { productId: 'DIRECT_08595680b4623f9d982ce509c8ceadfb', plan: 'topic', label: 'Pro' },
} as const
export type VibeTier = keyof typeof VIBE_PRODUCTS
export const VIBE_TIERS: readonly VibeTier[] = ['plus', 'pro']
export const VIBE_CALLBACK_URL = 'https://ecepaper.siyan.me/membership/checkout/?returned=1'
const PREFIX = 'alipay.aipay.nowpaydirect.'
export const CLOCK_SKEW_MS = 30_000
export class VibePayError extends Error {
  constructor(public reason: 'configuration_required' | 'provider_unavailable' | 'invalid_provider_result' | 'fulfillment_pending') {
    super(reason)
  }
}
export type VibeClient = { exec: (method: string, params: Record<string, unknown>, options: { validateSign: true }) => Promise<Record<string, unknown>> }
type Env = Record<string, string | undefined>
export function normalizeVibePrivateKey(value: string): string {
  const raw = value.trim().replace(/\\n/g, '\n')
  const candidates = raw.includes('-----BEGIN') ? [raw] : [
    `-----BEGIN PRIVATE KEY-----\n${raw}\n-----END PRIVATE KEY-----`,
    `-----BEGIN RSA PRIVATE KEY-----\n${raw}\n-----END RSA PRIVATE KEY-----`,
  ]
  for (const candidate of candidates) {
    try {
      const key = createPrivateKey(candidate)
      if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) continue
      return key.export({ format: 'pem', type: 'pkcs8' }).toString()
    } catch { /* Try the other native key format without exposing input. */ }
  }
  throw new VibePayError('configuration_required')
}
export function vibeSyncToken(privateKey: string): string {
  return createHmac('sha256', normalizeVibePrivateKey(privateKey)).update('ece-vibe-membership-sync-v1').digest('hex')
}
export function vibeConfigurationReady(env: Env = process.env): boolean {
  return env.VIBE_PAY_ENABLED === 'true' && Boolean(env.ALIPAY_APP_ID && env.ALIPAY_PRIVATE_KEY && env.ALIPAY_PUBLIC_KEY)
}
export function createAlipaySdk(env: Env = process.env): AlipaySdk {
  const appId = env.ALIPAY_APP_ID ?? ''
  if (!/^[0-9]{12,32}$/.test(appId) || !env.ALIPAY_PRIVATE_KEY || !env.ALIPAY_PUBLIC_KEY) throw new VibePayError('configuration_required')
  try {
    const raw = env.ALIPAY_PUBLIC_KEY.trim().replace(/\\n/g, '\n')
    const key = createPublicKey(raw.includes('-----BEGIN') ? raw : `-----BEGIN PUBLIC KEY-----\n${raw}\n-----END PUBLIC KEY-----`)
    if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) throw new Error('Invalid verification key')
    return new AlipaySdk({ appId, privateKey: normalizeVibePrivateKey(env.ALIPAY_PRIVATE_KEY), keyType: 'PKCS8',
      alipayPublicKey: key.export({ format: 'pem', type: 'spki' }).toString(), signType: 'RSA2', camelcase: true, timeout: 10_000,
      gateway: 'https://openapi.alipay.com/gateway.do' })
  } catch { throw new VibePayError('configuration_required') }
}
export function createVibeClient(env: Env = process.env): VibeClient {
  return createAlipaySdk(env)
}
export function parseAlipayTime(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) throw new VibePayError('invalid_provider_result')
  const instant = new Date(value.replace(' ', 'T') + '+08:00')
  if (!Number.isFinite(instant.getTime()) || new Date(instant.getTime() + 8 * 3600_000).toISOString().slice(0, 19).replace('T', ' ') !== value) throw new VibePayError('invalid_provider_result')
  return instant.toISOString()
}
export function approvedAlipayLink(value: unknown, qr = false): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null
  try {
    const url = new URL(value)
    if (url.username || url.password) return null
    if (!qr && url.protocol === 'alipays:' && url.hostname === 'platformapi' && url.pathname === '/startapp') return value
    if (url.protocol === 'https:' && (url.hostname === 'alipay.com' || url.hostname.endsWith('.alipay.com'))) return value
  } catch { /* Opaque purchase entries still need a safe trusted scheme/host. */ }
  return null
}
export const VIBE_PERIODS = ['MONTH', 'QUARTER', 'YEAR'] as const
export type VibePeriod = typeof VIBE_PERIODS[number]
export type VibeOption = { skuId: string; displayName: string; price: string; durationPeriod: VibePeriod }
// Prices are set by the merchant in the Alipay console and charged by Alipay;
// they are display-only here, so any well-formed positive price is accepted.
// Only month/quarter/year packs are sold; the database caps a window at 370 days.
export function durationOptions(charge: Record<string, unknown>): VibeOption[] {
  if (charge.billingMode !== 'ONE_TIME_DURATION' || !Array.isArray(charge.chargingOptions) || !charge.chargingOptions.length || charge.chargingOptions.length > 20) throw new VibePayError('invalid_provider_result')
  const options = charge.chargingOptions.map(option => {
    if (!option || typeof option !== 'object') throw new VibePayError('invalid_provider_result')
    const row = option as Record<string, unknown>
    if (typeof row.skuId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(row.skuId) || typeof row.displayName !== 'string' || !row.displayName.trim() || row.displayName.length > 128
      || !VIBE_PERIODS.includes(row.durationPeriod as VibePeriod) || typeof row.price !== 'string' || !/^\d{1,5}(\.\d{1,2})?$/.test(row.price) || !(Number(row.price) > 0)) throw new VibePayError('invalid_provider_result')
    return { skuId: row.skuId, displayName: row.displayName.trim(), price: Number(row.price).toFixed(2), durationPeriod: row.durationPeriod as VibePeriod }
  })
  return options.sort((a, b) => VIBE_PERIODS.indexOf(a.durationPeriod) - VIBE_PERIODS.indexOf(b.durationPeriod))
}
export type VibeResult = {
  tier: VibeTier; productId: string; plan: 'weekly' | 'topic'; capabilityStatus: string;
  decision: 'ALLOW' | 'PURCHASE_REQUIRED' | 'DENY'; validFrom: string | null; validUntil: string | null;
  purchaseUrl: string | null; purchaseQrCode: string | null; options: VibeOption[]; traceId: string | null;
}
async function call(client: VibeClient, method: string, bizContent: Record<string, unknown>): Promise<Record<string, unknown>> {
  try {
    const result = await client.exec(PREFIX + method, { bizContent }, { validateSign: true })
    if (!result || result.code !== '10000') throw new Error('Gateway did not confirm result')
    return result
  } catch { throw new VibePayError('provider_unavailable') }
}
export async function queryVibeEntitlement(client: VibeClient, tier: VibeTier, accountId: string, now = Date.now()): Promise<VibeResult> {
  const product = tier === 'plus' || tier === 'pro' ? VIBE_PRODUCTS[tier] : null
  if (!product) throw new VibePayError('invalid_provider_result')
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(accountId)) throw new VibePayError('invalid_provider_result')
  const [charge, consult] = await Promise.all([
    call(client, 'charge.query', { outProductId: product.productId }),
    call(client, 'purchase.consult', { outProductId: product.productId, externalBuyerId: accountId, callbackUrl: `${VIBE_CALLBACK_URL}&plan=${tier}` }),
  ])
  const statuses = ['NOT_CONFIGURED','CONFIGURING','PENDING','ACTION_REQUIRED','ENABLED','DISABLED','TERMINATED']
  if (typeof charge.capabilityStatus !== 'string' || !statuses.includes(charge.capabilityStatus)
    || !['ALLOW','PURCHASE_REQUIRED','DENY'].includes(String(consult.decision))) throw new VibePayError('invalid_provider_result')
  const decision = consult.decision as VibeResult['decision']
  let validFrom: string | null = null, validUntil: string | null = null, purchaseUrl: string | null = null, qr: string | null = null, options: VibeOption[] = []
  if (decision === 'ALLOW') {
    validFrom = parseAlipayTime(consult.validFrom); validUntil = parseAlipayTime(consult.validUntil)
    // Alipay stamps valid_from with its own clock; tolerate small server skew
    // right after a purchase. The database applies the same 30-second bound.
    if (Date.parse(validFrom) > now + CLOCK_SKEW_MS || Date.parse(validUntil) <= now || Date.parse(validUntil) <= Date.parse(validFrom)) throw new VibePayError('invalid_provider_result')
    // Existing rights survive a stopped-sale product. Never add a local month.
    // Tier prices are informational here (renewal opens after expiry); a
    // malformed tier list must not hide an already confirmed entitlement.
    try { options = durationOptions(charge) } catch { options = [] }
  } else if (decision === 'PURCHASE_REQUIRED' && charge.capabilityStatus === 'ENABLED' && consult.capabilityStatus === 'ENABLED') {
    options = durationOptions(charge)
    purchaseUrl = approvedAlipayLink(consult.purchaseUrl)
    qr = approvedAlipayLink(consult.purchaseQrCode, true)
    if (!purchaseUrl && !qr) throw new VibePayError('invalid_provider_result')
  }
  return { tier, productId: product.productId, plan: product.plan,
    capabilityStatus: charge.capabilityStatus, decision, validFrom, validUntil, purchaseUrl, purchaseQrCode: qr, options,
    traceId: typeof consult.traceId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(consult.traceId) ? consult.traceId : null }
}

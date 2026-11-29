import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createVibeClient, queryVibeEntitlement, vibeConfigurationReady, vibeSyncToken, VIBE_PRODUCTS, VIBE_TIERS, VibePayError, type VibeClient, type VibeResult, type VibeTier } from './vibePay'

export type FulfilledVibeResult = VibeResult & { fulfillment: 'confirmed' | 'not_required'; checkedAt: string; fulfilledAt: string | null }
// One tier failing (for example Plus still under review) must not hide the
// other tier's confirmed rights, so each tier carries its own outcome.
export type VibeTierFailure = { tier: VibeTier; productId: string; plan: 'weekly' | 'topic'; reason: VibePayError['reason'] }
export type VibeTierState = FulfilledVibeResult | VibeTierFailure
export type VibeMembership = { tiers: VibeTierState[] }

// The database pins both product IDs to their plans; refuse to sync if the
// server constants and the database ever disagree.
function settingsMatch(data: unknown): boolean {
  if (!data || typeof data !== 'object') return false
  const value = data as { enabled?: unknown; products?: unknown }
  if (value.enabled !== true || !Array.isArray(value.products) || value.products.length !== VIBE_TIERS.length) return false
  return VIBE_TIERS.every(tier => (value.products as Array<Record<string, unknown>>).some(row =>
    row?.product_id === VIBE_PRODUCTS[tier].productId && row?.plan === VIBE_PRODUCTS[tier].plan))
}

async function refreshTier(client: SupabaseClient, vibe: VibeClient, tier: VibeTier, accountId: string): Promise<FulfilledVibeResult> {
  const observedAt = new Date().toISOString()
  const result = await queryVibeEntitlement(vibe, tier, accountId)
  const synced = await client.rpc('sync_my_vibe_pay_entitlement', {
    p_sync_token: vibeSyncToken(process.env.ALIPAY_PRIVATE_KEY!), p_product_id: result.productId, p_observed_at: observedAt, p_request_id: randomUUID(),
    p_decision: result.decision, p_valid_from: result.validFrom, p_valid_until: result.validUntil, p_trace_id: result.traceId,
  })
  if (synced.error || synced.data?.saved !== true || synced.data?.stale === true) throw new VibePayError('fulfillment_pending')
  if (result.decision === 'ALLOW' && (!synced.data.fulfilled_at || !synced.data.expires_at
    || Date.parse(synced.data.expires_at) !== Date.parse(result.validUntil!))) throw new VibePayError('fulfillment_pending')
  return { ...result, fulfillment: result.decision === 'ALLOW' ? 'confirmed' as const : 'not_required' as const,
    checkedAt: observedAt, fulfilledAt: result.decision === 'ALLOW' ? String(synced.data.fulfilled_at) : null }
}

// Short per-account coalescing avoids duplicate initialization requests. A return
// from the payment page always forces a fresh signed provider query.
const pending = new Map<string, { at: number; value: Promise<VibeMembership> }>()
export async function refreshVibeMembership(client: SupabaseClient, accountId: string, force = false): Promise<VibeMembership> {
  if (!vibeConfigurationReady()) throw new VibePayError('configuration_required')
  const cached = pending.get(accountId)
  if (!force && cached && Date.now() - cached.at < 15_000) return cached.value
  const entry = { at: Date.now(), value: (async () => {
    const settings = await client.rpc('get_vibe_pay_status')
    if (settings.error || !settingsMatch(settings.data)) throw new VibePayError('configuration_required')
    const vibe = createVibeClient()
    const settled = await Promise.allSettled(VIBE_TIERS.map(tier => refreshTier(client, vibe, tier, accountId)))
    const tiers: VibeTierState[] = settled.map((outcome, index) => {
      if (outcome.status === 'fulfilled') return outcome.value
      const tier = VIBE_TIERS[index], product = VIBE_PRODUCTS[tier]
      return { tier, productId: product.productId, plan: product.plan,
        reason: outcome.reason instanceof VibePayError ? outcome.reason.reason : 'provider_unavailable' }
    })
    const failures = tiers.filter((state): state is VibeTierFailure => 'reason' in state)
    if (failures.length === tiers.length) throw new VibePayError(failures.some(state => state.reason === 'fulfillment_pending') ? 'fulfillment_pending' : failures[0].reason)
    return { tiers }
  })() }
  pending.set(accountId, entry)
  if (pending.size > 500) pending.delete(pending.keys().next().value!)
  try { return await entry.value } catch (error) { if (pending.get(accountId) === entry) pending.delete(accountId); throw error }
}

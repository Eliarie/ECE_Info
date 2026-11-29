import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createVibeClient, queryVibeEntitlement, vibeConfigurationReady, vibeSyncToken, VIBE_PRODUCT_ID, VibePayError, type VibeResult } from './vibePay'

export type FulfilledVibeResult = VibeResult & { fulfillment: 'confirmed' | 'not_required'; checkedAt: string; fulfilledAt: string | null }
// Short per-account coalescing avoids duplicate initialization requests. A return
// from the payment page always forces a fresh signed provider query.
const pending = new Map<string, { at: number; value: Promise<FulfilledVibeResult> }>()
export async function refreshVibeMembership(client: SupabaseClient, accountId: string, force = false): Promise<FulfilledVibeResult> {
  if (!vibeConfigurationReady()) throw new VibePayError('configuration_required')
  const cached = pending.get(accountId)
  if (!force && cached && Date.now() - cached.at < 15_000) return cached.value
  const entry = { at: Date.now(), value: (async () => {
    const settings = await client.rpc('get_vibe_pay_status')
    if (settings.error || settings.data?.enabled !== true || settings.data?.product_id !== VIBE_PRODUCT_ID || settings.data?.plan !== 'topic') throw new VibePayError('configuration_required')
    const observedAt = new Date().toISOString()
    const result = await queryVibeEntitlement(createVibeClient(), accountId)
    const synced = await client.rpc('sync_my_vibe_pay_entitlement', {
      p_sync_token: vibeSyncToken(process.env.ALIPAY_PRIVATE_KEY!), p_observed_at: observedAt, p_request_id: randomUUID(),
      p_decision: result.decision, p_valid_from: result.validFrom, p_valid_until: result.validUntil, p_trace_id: result.traceId,
    })
    if (synced.error || synced.data?.saved !== true || synced.data?.stale === true) throw new VibePayError('fulfillment_pending')
    if (result.decision === 'ALLOW' && (!synced.data.fulfilled_at || !synced.data.expires_at
      || Date.parse(synced.data.expires_at) !== Date.parse(result.validUntil!))) throw new VibePayError('fulfillment_pending')
    return { ...result, fulfillment: result.decision === 'ALLOW' ? 'confirmed' as const : 'not_required' as const,
      checkedAt: observedAt, fulfilledAt: result.decision === 'ALLOW' ? String(synced.data.fulfilled_at) : null }
  })() }
  pending.set(accountId, entry)
  if (pending.size > 500) pending.delete(pending.keys().next().value!)
  try { return await entry.value } catch (error) { if (pending.get(accountId) === entry) pending.delete(accountId); throw error }
}

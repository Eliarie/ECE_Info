import type { SupabaseClient } from '@supabase/supabase-js'
import { isLocalDesignPreview } from './previewIsolation'
import type { Article, WeeklyDigest } from './types'

export type ReadableDigest = WeeklyDigest & { access: 'full' | 'preview' }

// Keep the digest's reference numbers aligned with the article cards.
export async function readWeeklyArticles(client: SupabaseClient, digest: ReadableDigest): Promise<Article[]> {
  const ids = digest.article_ids
  if (ids.length === 0) return []
  const { data, error } = await client.from('articles').select('*').in('id', ids)
  if (error) throw new Error('Digest sources unavailable')
  const order = new Map(ids.map((id, index) => [id, index]))
  return ((data ?? []) as Article[]).sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
}

function isMissingRpc(error: { code?: string } | null) { return error?.code === 'PGRST202' }

/** A legacy fallback is allowed only when the new RPC genuinely does not exist.
 * Permission or network failures must never fall back to an unfiltered read. */
export async function readWeeklyIssues(client: SupabaseClient): Promise<{ weeks: string[]; access: 'full' | 'preview' }> {
  if (!isLocalDesignPreview()) {
    const { data, error } = await client.rpc('list_readable_weekly_issues')
    if (!error) {
      if (!data || !['full', 'preview'].includes(data.access) || !Array.isArray(data.weeks)
        || data.weeks.some((week: unknown) => typeof week !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(week))) throw new Error('Invalid issue response')
      return data
    }
    if (!isMissingRpc(error)) throw new Error('Issue list unavailable')
  }
  const { data, error } = await client.from('weekly_digests').select('week_start').order('week_start', { ascending: false }).limit(52)
  if (error) throw new Error('Issue list unavailable')
  return { weeks: (data ?? []).map(row => row.week_start), access: 'full' }
}

export async function readWeeklyDigest(client: SupabaseClient, week?: string): Promise<ReadableDigest | null> {
  if (!isLocalDesignPreview()) {
    const { data, error } = await client.rpc('get_readable_weekly_digest', { p_week_start: week ?? null })
    if (!error) {
      if (data === null) return null
      if (!data || !['full', 'preview'].includes(data.access) || !Array.isArray(data.article_ids)
        || typeof data.week_start !== 'string' || typeof data.week_end !== 'string') throw new Error('Invalid digest response')
      return data as ReadableDigest
    }
    if (!isMissingRpc(error)) throw new Error('Digest unavailable')
  }
  const query = client.from('weekly_digests').select('*')
  const { data, error } = week ? await query.eq('week_start', week).maybeSingle()
    : await query.order('week_start', { ascending: false }).limit(1).maybeSingle()
  if (error) throw new Error('Digest unavailable')
  return data ? { ...data, access: 'full' } as ReadableDigest : null
}

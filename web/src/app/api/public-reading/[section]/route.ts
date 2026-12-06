import { createClient } from '@supabase/supabase-js'
import { readSectionPreview } from '@/lib/sectionList'
import { readWeeklyArticles, readWeeklyDigest } from '@/lib/weeklyAccess'

export const dynamic = 'force-dynamic'
export const preferredRegion = 'pdx1'

const CACHE_HEADERS = {
  'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600',
}

const unavailable = () => Response.json({ error: 'Public reading temporarily unavailable' }, {
  status: 503,
  headers: { 'Cache-Control': 'no-store' },
})

export async function GET(_request: Request, { params }: { params: Promise<{ section: string }> }) {
  const { section } = await params
  if (section !== 'articles' && section !== 'weekly') return new Response(null, { status: 404 })
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !key) return unavailable()

  // This shared cache is built exclusively with the anonymous key.
  const client = createClient(url, key, {
    accessToken: async () => null,
    global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(7_000) }) },
  })
  try {
    if (section === 'articles') {
      const articles = await readSectionPreview(client, 'research_frontier', 'international')
      return Response.json(articles, { headers: CACHE_HEADERS })
    }
    const latest = await readWeeklyDigest(client)
    // Never place a legacy full digest or archived member content in a shared cache.
    if (latest && (latest.access !== 'preview' || latest.article_ids.length > 3)) return unavailable()
    const list = latest ? await readWeeklyArticles(client, latest) : []
    return Response.json({ latest, list }, { headers: CACHE_HEADERS })
  } catch { return unavailable() }
}

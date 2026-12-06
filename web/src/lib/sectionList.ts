import { publicBrowserClient as supabase } from './browserClient'
import { loadCached, prefetchCached } from './queryCache'
import { readPublicSnapshot } from './publicReading'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Article, Module, Region } from './types'

// 「全部文章」各栏目的首屏数据：最近 INITIAL_LOAD 篇 + 栏目配置的来源。
// 放在独立文件里，周报页预取时不必加载整个文章浏览组件。
export const INITIAL_LOAD = 500
export const FIRST_ARTICLE_BATCH = 24
export const SECTION_FRESH_MS = 5 * 60 * 1000
export type SectionList = { articles: Article[]; sources: string[] }
export const sectionCacheKey = (module: Module, region: Region) => `articles:${module}:${region}`
export const sectionPreviewKey = (module: Module, region: Region) => `${sectionCacheKey(module, region)}:preview`

function sectionArticles(client: SupabaseClient, module: Module, region: Region) {
  return client.from('articles').select('*')
    .eq('module', module).eq('region', region)
    .order('published_at', { ascending: false, nullsFirst: false })
    .order('id')
}

export async function readSectionPreview(client: SupabaseClient, module: Module, region: Region): Promise<Article[]> {
  const { data, error } = await sectionArticles(client, module, region).limit(FIRST_ARTICLE_BATCH)
  if (error) throw error
  return data ?? []
}

async function fetchSectionPreview(module: Module, region: Region): Promise<Article[]> {
  if (module === 'research_frontier' && region === 'international') {
    const snapshot = await readPublicSnapshot<Article[]>('articles')
    if (Array.isArray(snapshot)) return snapshot
  }
  return supabase ? readSectionPreview(supabase, module, region) : []
}

export function loadSectionPreview(module: Module, region: Region): Promise<Article[]> {
  return loadCached(sectionPreviewKey(module, region), () => fetchSectionPreview(module, region))
}

export function loadSectionList(module: Module, region: Region): Promise<SectionList> {
  return loadCached(sectionCacheKey(module, region), async () => {
    if (!supabase) return { articles: [], sources: [] }
    const [articleResult, sourceResult] = await Promise.all([
      sectionArticles(supabase, module, region).limit(INITIAL_LOAD),
      supabase.from('sources').select('name')
        .eq('module', module).eq('region', region).eq('is_active', true)
        .order('name'),
    ])
    if (articleResult.error) {
      console.error('Supabase query error:', articleResult.error)
      throw articleResult.error
    }
    if (sourceResult.error) console.error('Supabase sources query error:', sourceResult.error)
    return {
      articles: (articleResult.data ?? []) as Article[],
      sources: sourceResult.error ? [] : (sourceResult.data ?? []).map((source) => source.name).filter(Boolean),
    }
  })
}

/** 在别的页面空闲时预取「全部文章」默认栏目（国际期刊）。 */
export function prefetchDefaultSection() {
  prefetchCached(sectionPreviewKey('research_frontier', 'international'), () => fetchSectionPreview('research_frontier', 'international'), SECTION_FRESH_MS)
}

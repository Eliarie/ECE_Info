'use client'

import Link from 'next/link'
import { useEffect, useMemo, useState } from 'react'
import { browserClient as supabase } from '@/lib/browserClient'
import ArticleCard from '@/components/ArticleCard'
import Pagination from '@/components/Pagination'
import SiteHeader from '@/components/SiteHeader'
import { useAccount } from '@/components/AccountProvider'
import { useSitePreferences } from '@/components/SitePreferences'
import { getTopicLabel, UI_TEXT } from '@/lib/i18n'
import { useBookmarks } from '@/lib/useBookmarks'
import type { Article } from '@/lib/types'

const PAGE_SIZE = 10
const DAY = 24 * 60 * 60 * 1000

type TimeRange = 'all' | 'week' | 'month' | 'older'
const TIME_RANGES: { key: TimeRange; zh: string; en: string }[] = [
  { key: 'all', zh: '全部', en: 'All' },
  { key: 'week', zh: '近 7 天', en: 'Last 7 days' },
  { key: 'month', zh: '近 30 天', en: 'Last 30 days' },
  { key: 'older', zh: '30 天前', en: 'Older' },
]

// 收藏时间未知（数据库升级前的旧收藏）算作「30 天前」
const inRange = (savedAt: string | undefined, range: TimeRange, now: number) => {
  if (range === 'all') return true
  const age = savedAt ? now - new Date(savedAt).getTime() : Infinity
  if (range === 'week') return age <= 7 * DAY
  if (range === 'month') return age <= 30 * DAY
  return age > 30 * DAY
}

export default function FavoritesBrowser() {
  const { language } = useSitePreferences()
  const zh = language === 'zh'
  const text = UI_TEXT[language]
  const { bookmarks, savedAt, toggleBookmark, removeBookmarks, syncReady } = useBookmarks(supabase)
  const { syncError } = useAccount()
  const [articles, setArticles] = useState<Article[]>([])
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [range, setRange] = useState<TimeRange>('all')
  const [topic, setTopic] = useState<string | null>(null)
  const [page, setPage] = useState(1)
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [confirming, setConfirming] = useState(false)
  const [now] = useState(() => Date.now())

  // 只在收藏集合变化（新增）时取文章详情；取消收藏直接在本地过滤
  const idsKey = useMemo(() => Array.from(bookmarks).sort().join(','), [bookmarks])
  useEffect(() => {
    const ids = idsKey ? idsKey.split(',') : []
    const missing = ids.filter((id) => !articles.some((a) => a.id === id))
    if (!supabase || missing.length === 0) { setLoading(false); return }
    const client = supabase
    let cancelled = false
    setFailed(false)
    if (articles.length === 0) setLoading(true)
    void (async () => {
      try {
        const fetched: Article[] = []
        for (let from = 0; from < missing.length; from += 100) {
          const { data, error } = await client.from('articles').select('*').in('id', missing.slice(from, from + 100))
          if (error) throw error
          fetched.push(...((data ?? []) as Article[]))
        }
        if (!cancelled) setArticles((current) => [...current, ...fetched])
      } catch (error) {
        console.error('Supabase favorites query error:', error)
        if (!cancelled) setFailed(true)
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [idsKey, attempt])

  const saved = useMemo(() => articles
    .filter((a) => bookmarks.has(a.id))
    .sort((a, b) => (savedAt[b.id] ?? '').localeCompare(savedAt[a.id] ?? '') || (b.published_at ?? '').localeCompare(a.published_at ?? '')),
  [articles, bookmarks, savedAt])

  const inTime = useMemo(() => saved.filter((a) => inRange(savedAt[a.id], range, now)), [saved, savedAt, range, now])
  const topicCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const a of inTime) for (const t of a.topic_tags ?? []) counts.set(t, (counts.get(t) ?? 0) + 1)
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1])
  }, [inTime])
  const visible = useMemo(() => topic ? inTime.filter((a) => (a.topic_tags ?? []).includes(topic)) : inTime, [inTime, topic])
  const paginated = visible.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)

  useEffect(() => { setPage(1) }, [range, topic])
  useEffect(() => { if (topic && !topicCounts.some(([t]) => t === topic)) setTopic(null) }, [topic, topicCounts])

  const toggleSelected = (id: string) => setSelected((current) => {
    const next = new Set(current)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })
  const allVisibleSelected = visible.length > 0 && visible.every((a) => selected.has(a.id))
  const exitSelecting = () => { setSelecting(false); setSelected(new Set()); setConfirming(false) }
  const removeSelected = async () => {
    const ids = Array.from(selected)
    exitSelecting()
    await removeBookmarks(ids)
  }

  const savedLabel = (id: string) => {
    const time = savedAt[id]
    if (!time) return zh ? '收藏时间未知' : 'Saved date unknown'
    return (zh ? '收藏于 ' : 'Saved ') + new Date(time).toLocaleDateString(zh ? 'zh-CN' : 'en-US')
  }

  return (
    <div className="min-h-screen reading-page">
      <SiteHeader active="favorites" bookmarkCount={bookmarks.size} />
      <main id="main-content" tabIndex={-1} className="favorites-main">
        <header className="favorites-intro page-heading">
          <div>
            <h1>{zh ? '我的收藏' : 'My favorites'}</h1>
            {bookmarks.size > 0 && <p>{zh ? `已收藏 ${bookmarks.size} 篇` : `${bookmarks.size} saved`}</p>}
          </div>
          {saved.length > 0 && (selecting
            ? <button type="button" className="favorites-text-button" onClick={exitSelecting}>{zh ? '完成' : 'Done'}</button>
            : <button type="button" className="favorites-text-button" onClick={() => setSelecting(true)}>{zh ? '批量管理' : 'Manage'}</button>)}
        </header>

        {saved.length > 0 && <section className="favorites-filters" aria-label={zh ? '筛选收藏' : 'Filter favorites'}>
          <div className="favorites-filter-row">
            <span>{zh ? '收藏时间' : 'Saved'}</span>
            {TIME_RANGES.map((item) => {
              const count = item.key === 'all' ? saved.length : saved.filter((a) => inRange(savedAt[a.id], item.key, now)).length
              return <button key={item.key} type="button" aria-pressed={range === item.key} onClick={() => setRange(item.key)}>
                {item[language]}<small>{count}</small>
              </button>
            })}
          </div>
          {topicCounts.length > 0 && <div className="favorites-filter-row">
            <span>{zh ? '分类' : 'Topic'}</span>
            <button type="button" aria-pressed={topic === null} onClick={() => setTopic(null)}>{zh ? '全部' : 'All'}</button>
            {topicCounts.map(([key, count]) => <button key={key} type="button" aria-pressed={topic === key} onClick={() => setTopic(key)}>
              {getTopicLabel(key, language)}<small>{count}</small>
            </button>)}
          </div>}
        </section>}

        {selecting && <div className="favorites-batch-bar" role="region" aria-label={zh ? '批量操作' : 'Batch actions'}>
          <label>
            <input type="checkbox" checked={allVisibleSelected} onChange={() => setSelected(allVisibleSelected ? new Set() : new Set(visible.map((a) => a.id)))} />
            {zh ? `全选当前筛选结果（${visible.length} 篇）` : `Select all shown (${visible.length})`}
          </label>
          {confirming
            ? <span className="favorites-confirm">
                {zh ? `确定取消收藏这 ${selected.size} 篇？` : `Remove ${selected.size} favorites?`}
                <button type="button" className="favorites-danger" onClick={() => void removeSelected()}>{zh ? '确定' : 'Remove'}</button>
                <button type="button" className="favorites-text-button" onClick={() => setConfirming(false)}>{zh ? '再想想' : 'Cancel'}</button>
              </span>
            : <button type="button" className="favorites-danger" disabled={selected.size === 0} onClick={() => setConfirming(true)}>
                {zh ? `取消收藏${selected.size ? `（${selected.size}）` : ''}` : `Remove${selected.size ? ` (${selected.size})` : ''}`}
              </button>}
        </div>}

        <div className="favorites-list">
          {syncError ? <div className="favorites-empty" role="alert"><p>{zh ? '收藏暂时无法同步。' : 'Favorites sync is temporarily unavailable.'}</p><button type="button" className="favorites-text-button" onClick={() => window.location.reload()}>{text.retryFavorites}</button></div>
            : !syncReady || loading ? <div className="favorites-empty" role="status">{text.loadingFavorites}</div>
            : failed ? <div role="alert" className="favorites-empty">
                <p>{text.favoritesFailed}</p>
                <button type="button" className="favorites-text-button" onClick={() => setAttempt((n) => n + 1)}>{text.retryFavorites}</button>
              </div>
            : saved.length === 0 ? <section className="favorites-empty favorites-start">
                <h2>{zh ? '还没有收藏' : 'No favorites yet'}</h2>
                <p>{zh ? '在文章库点书签即可收藏。文章移出资料库后，收藏仍会保留。' : 'Bookmark an article in the library to save it here. Favorites remain after the article leaves the library.'}</p>
                <Link className="control-primary" href="/browse/">{zh ? '浏览文章' : 'Browse articles'}</Link>
              </section>
            : visible.length === 0 ? <div className="favorites-empty">{zh ? '这个筛选条件下没有收藏。' : 'No favorites match this filter.'}</div>
            : paginated.map((article) => (
              <div key={article.id} className={`favorites-item${selecting ? ' is-selecting' : ''}${selected.has(article.id) ? ' is-selected' : ''}`}>
                {selecting && <input type="checkbox" aria-label={zh ? '选择这篇' : 'Select'} checked={selected.has(article.id)} onChange={() => toggleSelected(article.id)} />}
                <div className="min-w-0 flex-1">
                  <p className="favorites-saved-at">{savedLabel(article.id)}</p>
                  <ArticleCard article={article} bookmarked onToggleBookmark={toggleBookmark} language={language} />
                </div>
              </div>
            ))}
        </div>
        <Pagination page={page} total={visible.length} pageSize={PAGE_SIZE} language={language} onChange={(p) => { setPage(p); window.scrollTo({ top: 0 }) }} />
      </main>
    </div>
  )
}

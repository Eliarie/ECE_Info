'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import Link from 'next/link'
import { browserClient as supabase, publicBrowserClient } from '@/lib/browserClient'
import SiteHeader from '@/components/SiteHeader'
import PaperRequestAction from '@/components/PaperRequestAction'
import { useAccount } from '@/components/AccountProvider'
import LandingPreference from '@/components/LandingPreference'
import { usePlanPreview } from '@/components/PlanPreviewProvider'
import { hasWeeklyAccess } from '@/lib/planExperience'
import { readWeeklyArticles, readWeeklyDigest, readWeeklyIssues, type ReadableDigest } from '@/lib/weeklyAccess'
import { readPublicSnapshot } from '@/lib/publicReading'
import { useSitePreferences } from '@/components/SitePreferences'
import { UI_TEXT } from '@/lib/i18n'
import { useBookmarks } from '@/lib/useBookmarks'
import { isFresh, loadCached, peekCached } from '@/lib/queryCache'
import { readPersisted, writePersisted } from '@/lib/persistedCache'
import { isLocalDesignPreview } from '@/lib/previewIsolation'
import { condenseAbstract } from '@/lib/condenseAbstract'
import { prefetchDefaultSection } from '@/lib/sectionList'
import type { Article, DigestHighlight, DisplayLanguage } from '@/lib/types'

const hasSupabaseEnv = Boolean(supabase)
const WEEKLY_FRESH_MS = 5 * 60 * 1000
const WEEKLY_PERSIST_VERSION = 1

type LinkableArticle = Pick<Article, 'id' | 'source_url'>

const formatPeriod = (from: string, to: string, language: DisplayLanguage) => {
  const locale = language === 'zh' ? 'zh-CN' : 'en-US'
  const fromDate = new Date(`${from}T00:00:00`).toLocaleDateString(locale, { month: 'short', day: 'numeric' })
  const toDate = new Date(`${to}T00:00:00`).toLocaleDateString(
    locale,
    language === 'zh' ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' }
  )
  return `${fromDate} — ${toDate}`
}

const weekEndOf = (weekStart: string) => {
  const date = new Date(`${weekStart}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + 6)
  return date.toISOString().slice(0, 10)
}

type WeeklySnapshot = { latest: ReadableDigest | null; list: Article[] }
type WeeklyBundle = WeeklySnapshot & { issueList: Awaited<ReturnType<typeof readWeeklyIssues>> }

async function loadWeeklyBundle(client: NonNullable<typeof supabase>, usePublicSnapshot: boolean): Promise<WeeklyBundle> {
  if (usePublicSnapshot) {
    const snapshot = await readPublicSnapshot<WeeklySnapshot>('weekly')
    if (snapshot && Array.isArray(snapshot.list) && (snapshot.latest === null || snapshot.latest?.access === 'preview')) {
      return { ...snapshot, issueList: { weeks: snapshot.latest ? [snapshot.latest.week_start] : [], access: 'preview' } }
    }
  }
  const latest = await readWeeklyDigest(client)
  const [list, issueList] = await Promise.all([
    latest ? readWeeklyArticles(client, latest) : [],
    latest?.access === 'full' ? readWeeklyIssues(client).catch(() => ({ weeks: [latest.week_start], access: latest.access }))
      : { weeks: latest ? [latest.week_start] : [], access: 'preview' as const },
  ])
  return { latest, issueList, list }
}

const toParagraphs = (value: string | null | undefined) =>
  (value ?? '').split(/\n+/).map((p) => p.trim()).filter(Boolean)

const OVERVIEW_LINK_CLASS =
  'digest-research-reference underline underline-offset-[3px]'

const paperAnchorId = (articleId: string) => `paper-${articleId}`

const UUID_PATTERN = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
// 概览里的 [短语](编号) 或 [短语](文章id)：本期论文里有对应卡片就页内跳转，否则退回到原文链接
function renderOverviewLinks(
  text: string,
  resolve: (ref: string) => LinkableArticle | undefined,
  cardIds: Set<string>,
  onJump: (articleId: string) => void
): ReactNode {
  const parts: ReactNode[] = []
  const regex = new RegExp(`\\[([^\\]]+)\\]\\((\\d+|${UUID_PATTERN})\\)`, 'gi')
  let lastIndex = 0
  let match: RegExpExecArray | null
  let key = 0
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) parts.push(text.slice(lastIndex, match.index))
    const label = match[1]
    const article = resolve(match[2].toLowerCase())
    if (article && cardIds.has(article.id)) {
      const articleId = article.id
      parts.push(
        <a
          key={key++}
          href={`#${paperAnchorId(articleId)}`}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
            e.preventDefault()
            onJump(articleId)
          }}
          className={OVERVIEW_LINK_CLASS}
        >
          {label}
        </a>
      )
    } else if (article?.source_url) {
      parts.push(
        <a
          key={key++}
          href={article.source_url}
          target="_blank"
          rel="noopener noreferrer"
          className={OVERVIEW_LINK_CLASS}
        >
          {label}
        </a>
      )
    } else {
      parts.push(<span key={key++}>{label}</span>)
    }
    lastIndex = regex.lastIndex
  }
  if (lastIndex < text.length) parts.push(text.slice(lastIndex))
  return parts
}

// 编号指向某一期 article_ids 的位置（周报概览、旧的兴趣存档）
const byPosition = (list: (LinkableArticle | undefined)[]) => (ref: string) =>
  /^\d+$/.test(ref) ? list[parseInt(ref, 10) - 1] : undefined

type HighlightWithArticle = DigestHighlight & { article?: Article }

export default function HomePage() {
  return <LandingPreference><WeeklyPage /></LandingPreference>
}

function WeeklyPage() {
  const { language: displayLanguage } = useSitePreferences()
  const { user, membership } = useAccount()
  const preview = usePlanPreview()
  const [serverAccess, setServerAccess] = useState<'full' | 'preview'>('preview')
  const fullDigest = preview.enabled ? hasWeeklyAccess(preview.plan) : serverAccess === 'full'
  // latestDigest：最新一期；digest / articles：页面上正在看的那一期
  const [latestDigest, setLatestDigest] = useState<ReadableDigest | null>(null)
  const [digest, setDigest] = useState<ReadableDigest | null>(null)
  const [articles, setArticles] = useState<Article[]>([])
  const [digestWeeks, setDigestWeeks] = useState<string[]>([])
  const [pendingWeek, setPendingWeek] = useState<string | null>(null) // 正在加载的那一期，下拉框先停在它上面
  const switchingWeek = pendingWeek !== null
  const [weekLoadFailed, setWeekLoadFailed] = useState(false)
  const digestCacheRef = useRef<Map<string, { digest: ReadableDigest; articles: Article[] }>>(new Map())
  const weekRequestRef = useRef(0)
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const text = UI_TEXT[displayLanguage]
  const { bookmarks, toggleBookmark, syncReady } = useBookmarks(supabase)
  const owner = user?.id ?? 'anon'
  const client = user ? supabase : publicBrowserClient
  const hasMemberAccess = Boolean(membership && hasWeeklyAccess(membership.plan))

  const [overviewCollapsed, setOverviewCollapsed] = useState(false)
  const [pendingJump, setPendingJump] = useState<string | null>(null)

  useEffect(() => {
    document.documentElement.lang = displayLanguage === 'zh' ? 'zh-CN' : 'en'
    document.title = text.brand
  }, [displayLanguage, text.brand])

  useEffect(() => {
    if (!client) { setLoading(false); return }
    let cancelled = false
    const apply = ({ latest, issueList, list }: WeeklyBundle) => {
      digestCacheRef.current.clear()
      if (latest) {
        digestCacheRef.current.set(latest.week_start, { digest: latest, articles: list })
        setDigestWeeks(issueList.weeks.includes(latest.week_start) ? issueList.weeks : [latest.week_start, ...issueList.weeks])
      }
      setServerAccess(latest?.access ?? issueList.access)
      setLatestDigest(latest); setDigest(latest); setArticles(list)
    }
    const load = async () => {
      // 免费/会员看到的内容不同，缓存按账号区分
      const key = `weekly:${owner}`
      const memberKey = `${key}:member`
      // 本次浏览内存里没有，就先用本机上次存的（同一账号才有），后台照常刷新
      const persist = !isLocalDesignPreview()
      const cached = (hasMemberAccess ? peekCached<WeeklyBundle>(memberKey) : undefined) ?? peekCached<WeeklyBundle>(key)
        ?? (persist ? readPersisted<WeeklyBundle>('weekly', owner, WEEKLY_PERSIST_VERSION) : undefined)
      if (cached && !cancelled) { apply(cached); setLoading(false) }
      else setLoading(true)
      setLoadFailed(false)
      const refreshAccess = hasMemberAccess && cached?.latest?.access !== 'full'
      if (cached && (isFresh(key, WEEKLY_FRESH_MS) || isFresh(memberKey, WEEKLY_FRESH_MS)) && loadAttempt === 0 && !refreshAccess) return
      let accountLoaded = false
      let publicVisible = false
      if (!cached && owner !== 'anon' && publicBrowserClient) {
        const publicClient = publicBrowserClient
        const publicBundle = peekCached<WeeklyBundle>('weekly:anon')
          ?? (persist ? readPersisted<WeeklyBundle>('weekly', 'anon', WEEKLY_PERSIST_VERSION) : undefined)
        const showPublic = (bundle: WeeklyBundle) => {
          if (cancelled || accountLoaded || bundle.latest?.access !== 'preview') return
          publicVisible = true
          apply(bundle)
          setLoading(false)
          setLoadFailed(false)
        }
        if (publicBundle) showPublic(publicBundle)
        else void loadCached('weekly:anon', () => loadWeeklyBundle(publicClient, true)).then(showPublic).catch(() => undefined)
      }
      try {
        // If trial initialization just finished, bypass any earlier preview request.
        const bundle = await loadCached<WeeklyBundle>(refreshAccess ? memberKey : key, () => loadWeeklyBundle(client, owner === 'anon'))
        if (cancelled) return
        accountLoaded = true
        apply(bundle)
        if (persist) writePersisted('weekly', owner, WEEKLY_PERSIST_VERSION, bundle)
      } catch { if (!cancelled && !cached && !publicVisible) setLoadFailed(true) }
      finally {
        if (!cancelled) setLoading(false)
        prefetchDefaultSection()
      }
    }
    void load()
    return () => { cancelled = true }
  }, [client, owner, hasMemberAccess, loadAttempt])

  // 切换正在看的那一期；看过的期数缓存在本页，来回切不重复请求
  const selectDigestWeek = useCallback(async (week: string) => {
    if (!client) return
    const requestId = ++weekRequestRef.current
    setWeekLoadFailed(false)
    const cached = digestCacheRef.current.get(week)
    if (cached) {
      setPendingWeek(null)
      setDigest(cached.digest)
      setArticles(cached.articles)
      setServerAccess(cached.digest.access)
      return
    }
    setPendingWeek(week)
    try {
      const row = await readWeeklyDigest(client, week)
      const list = row ? await readWeeklyArticles(client, row) : []
      if (requestId !== weekRequestRef.current) return
      if (!row) { setWeekLoadFailed(true); return }
      digestCacheRef.current.set(week, { digest: row, articles: list })
      setDigest(row); setArticles(list); setServerAccess(row.access)
    } catch { if (requestId === weekRequestRef.current) setWeekLoadFailed(true) }
    finally { if (requestId === weekRequestRef.current) setPendingWeek(null) }
  }, [client])

  useEffect(() => {
    if (preview.enabled && !fullDigest && latestDigest && digest?.week_start !== latestDigest.week_start) {
      void selectDigestWeek(latestDigest.week_start)
    }
  }, [preview.enabled, fullDigest, latestDigest, digest?.week_start, selectDigestWeek])

  const viewingLatest = !digest || !latestDigest || digest.week_start === latestDigest.week_start

  const orderedArticles = useMemo(() => {
    const byId = new Map(articles.map((a) => [a.id, a]))
    return (digest?.article_ids ?? []).map((id) => byId.get(id))
  }, [articles, digest])

  const highlights: HighlightWithArticle[] = useMemo(() => {
    const byId = new Map(articles.map((a) => [a.id, a]))
    return (digest?.highlights ?? []).map((h) => ({ ...h, article: byId.get(h.article_id) }))
  }, [digest, articles])

  const visibleHighlights = useMemo(() => fullDigest ? highlights : highlights.slice(0, 3), [highlights, fullDigest])

  const cardIds = useMemo(() => new Set(visibleHighlights.map((h) => h.article_id)), [visibleHighlights])

  const [flashId, setFlashId] = useState<string | null>(null)
  const flashTimer = useRef<number | null>(null)

  const scrollToPaper = useCallback((articleId: string, smooth: boolean) => {
    const el = document.getElementById(paperAnchorId(articleId))
    if (!el) return false
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollIntoView({ behavior: smooth && !reduceMotion ? 'smooth' : 'auto', block: 'start' })
    el.focus({ preventScroll: true })
    setFlashId(articleId)
    if (flashTimer.current) window.clearTimeout(flashTimer.current)
    flashTimer.current = window.setTimeout(() => setFlashId(null), 2200)
    return true
  }, [])

  // 写入 #paper-xxx，浏览器“返回”可回到概览原位置，链接也能直接分享
  const jumpToPaper = useCallback((articleId: string) => {
    setPendingJump(articleId)
    window.history.pushState(window.history.state, '', `#${paperAnchorId(articleId)}`)
  }, [])

  useEffect(() => {
    if (!pendingJump) return
    const frame = requestAnimationFrame(() => {
      if (scrollToPaper(pendingJump, true)) setPendingJump(null)
    })
    return () => cancelAnimationFrame(frame)
  }, [pendingJump, visibleHighlights, scrollToPaper])

  // 带 #paper-xxx 打开页面时，卡片是异步加载的，加载完成后再定位
  const initialHashHandled = useRef(false)
  useEffect(() => {
    if (initialHashHandled.current || cardIds.size === 0) return
    initialHashHandled.current = true
    const hash = decodeURIComponent(window.location.hash.slice(1))
    if (!hash.startsWith('paper-')) return
    const articleId = hash.slice('paper-'.length)
    if (cardIds.has(articleId)) { setPendingJump(articleId) }
  }, [cardIds, scrollToPaper])

  useEffect(() => () => {
    if (flashTimer.current) window.clearTimeout(flashTimer.current)
  }, [])

  const overview = displayLanguage === 'zh'
    ? digest?.summary_zh
    : (digest?.summary_en || digest?.summary_zh)

  const overviewParagraphs = useMemo(() => toParagraphs(overview), [overview])
  const previewText = `${(overviewParagraphs[0] ?? '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').slice(0, 135)}…`
  const ghostParagraphs = useMemo(() => {
    const seed = previewText.replace(/…$/, '')
    if (!seed) return []
    const shift = (n: number) => seed.slice(n) + seed.slice(0, n)
    return [shift(0) + shift(40).slice(0, 60), shift(70) + shift(20).slice(0, 50)]
  }, [previewText])

  const resolveDigestRef = useMemo(() => byPosition(orderedArticles), [orderedArticles])
  const toggleOverview = () => setOverviewCollapsed((collapsed) => !collapsed)

  const weekLabel = (weekStart: string) => {
    const period = formatPeriod(weekStart, weekEndOf(weekStart), displayLanguage)
    return latestDigest && weekStart === latestDigest.week_start ? `${text.digestLatestWeek} · ${period}` : period
  }

  const articleTitle = (a: Article | undefined) => {
    if (!a) return ''
    return displayLanguage === 'zh'
      ? a.title_zh || a.title_original
      : a.title_original || a.title_zh || ''
  }
  const articleDate = (a: Article | undefined) =>
    a?.published_at
      ? new Date(a.published_at).toLocaleDateString(displayLanguage === 'zh' ? 'zh-CN' : 'en-US')
      : null

  const periodControls = digest && (
    <>
      <div className="digest-issue-controls">
        {fullDigest ? <>
          <label htmlFor="digest-issue-select" className="sr-only">{displayLanguage === 'zh' ? '阅读期数' : 'Issue'}</label>
          <select
            id="digest-issue-select"
            value={pendingWeek ?? digest.week_start}
            onChange={(e) => void selectDigestWeek(e.target.value)}
            aria-label={text.digestWeekSelect}
          >
            {digestWeeks.map((week) => (
              <option key={week} value={week}>{weekLabel(week)}</option>
            ))}
          </select>
        </> : preview.enabled && <button type="button" className="digest-inline-link text-xs underline" onClick={() => preview.setPlan('weekly')}>{displayLanguage === 'zh' ? '预览往期阅读' : 'Preview archive access'}</button>}
        {!viewingLatest && latestDigest && (
          <button
            type="button"
            onClick={() => void selectDigestWeek(latestDigest.week_start)}
            className="digest-inline-link text-xs underline"
          >
            {text.digestBackToLatest}
          </button>
        )}
        {switchingWeek && <span className="text-xs text-gray-400">{text.loading}</span>}
      </div>
      {weekLoadFailed && <p className="mt-2 text-sm text-red-600">{text.digestWeekLoadFailed}</p>}
    </>
  )

  return (
    <div className="min-h-screen reading-page">
      <SiteHeader active="weekly" bookmarkCount={bookmarks.size} />

      <main id="main-content" tabIndex={-1} className="digest-main digest-main-with-directory">
        <header className="digest-intro page-heading">
          <div>
            <h1>{displayLanguage === 'zh' ? '每周研究速览' : 'Weekly research digest'}</h1>
            {digest && <p>{formatPeriod(digest.week_start, digest.week_end, displayLanguage)}<span aria-hidden="true"> · </span>{(viewingLatest ? text.digestCount : text.digestCountPast)(digest.article_count || orderedArticles.length)}</p>}
          </div>
          {digest && <div>{periodControls}</div>}
        </header>
        {loading ? (
          <div className="py-24 text-center text-sm text-gray-400">{text.loading}</div>
        ) : !hasSupabaseEnv ? (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-900">
            <p className="font-medium">{text.missingEnvTitle}</p>
            <p className="mt-2">{text.missingEnvBody}</p>
          </div>
        ) : loadFailed ? <div className="py-20 text-sm text-gray-600" role="alert"><p>{displayLanguage === 'zh' ? '暂时无法读取周报，请重试。' : 'The digest could not be loaded. Please retry.'}</p><button type="button" className="primary-button mt-4" onClick={() => setLoadAttempt(value => value + 1)}>{displayLanguage === 'zh' ? '重新读取' : 'Try again'}</button></div> : !digest ? (
          <div className="py-24 text-center">
            <p className="text-sm text-gray-500">{text.digestEmpty}</p>
            <Link
              href="/browse"
              className="mt-5 inline-flex h-9 items-center rounded-lg border border-gray-200 bg-white px-4 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50"
            >
              {text.digestBrowse} →
            </Link>
          </div>
        ) : (
          <>
            {preview.enabled && <div className="digest-access-note" data-preview-access={preview.plan}>
              <p>{fullDigest ? (displayLanguage === 'zh' ? '完整阅读：本期解读、论文要点与历史周报。' : 'Full access: the overview, paper findings and past issues.') : (displayLanguage === 'zh' ? '免费阅读：文献摘要、来源与原文链接。完整解读和往期周报属于 Plus 权益。' : 'Free access: abstracts, sources and original links. Full digests and past issues are Plus benefits.')}</p>
              {preview.plan === 'topic' && <Link href="/research/">{displayLanguage === 'zh' ? '进入主题追踪' : 'Open topic tracking'} <span aria-hidden="true">→</span></Link>}
              {!fullDigest && <Link href="/account/#account-benefits">{displayLanguage === 'zh' ? '在个人中心查看权益' : 'View benefits in My account'} <span aria-hidden="true">→</span></Link>}
            </div>}
            <div className="digest-reading-layout">
              <aside className="digest-directory" aria-label={displayLanguage === 'zh' ? '本期论文目录' : 'Issue paper directory'}>
                <nav className="digest-directory-inner">
                  <h2>{displayLanguage === 'zh' ? '本期论文' : 'Issue papers'} <span>{digest.article_count || highlights.length}</span></h2>
                  <ol>{visibleHighlights.map((h, i) => <li key={h.article_id}><a href={`#${paperAnchorId(h.article_id)}`} onClick={event => {
                    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                    event.preventDefault(); jumpToPaper(h.article_id)
                  }}><span aria-hidden="true">{i + 1}</span><span>{articleTitle(h.article)}</span></a></li>)}</ol>
                  {!fullDigest && <p className="digest-directory-locked">{displayLanguage === 'zh' ? '其余目录与论文解读需 Plus / Pro' : 'Plus / Pro unlocks the remaining papers'}</p>}
                </nav>
              </aside>
              <div className="min-w-0">

                {/* 正在看的这一期：切换期数时先淡出旧内容 */}
                <div aria-busy={switchingWeek} className={`transition-opacity ${switchingWeek ? 'opacity-50' : ''}`}>
                  {/* 综合概览 */}
                  <section className="digest-overview">
                    <div className="flex items-center justify-between gap-3">
                      <h2 className="digest-overview-title">
                        {viewingLatest ? text.digestOverviewTitle : text.digestOverviewTitlePast}
                      </h2>
                      {fullDigest && <button
                        type="button"
                        onClick={toggleOverview}
                        aria-expanded={!overviewCollapsed}
                        aria-controls="digest-overview-body"
                        className="-mr-2 inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
                      >
                        {overviewCollapsed ? text.digestOverviewExpand : text.digestOverviewCollapse}
                        <svg
                          aria-hidden="true"
                          width="14"
                          height="14"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          className={`transition-transform ${overviewCollapsed ? '' : 'rotate-180'}`}
                        >
                          <path d="m6 9 6 6 6-6" />
                        </svg>
                      </button>}
                    </div>
                    <div id="digest-overview-body">
                      {!fullDigest ? <div className="digest-free-preview">
                        <p>{previewText}</p>
                        {/* 半透明遮罩：只示意完整解读的篇幅。免费账号拿不到全文，遮罩下是开头文字的模糊复写，不含付费内容 */}
                        <div className="digest-veil">
                          <div className="digest-veil-ghost" aria-hidden="true">
                            {ghostParagraphs.map((paragraph, i) => <p key={i}>{paragraph}</p>)}
                          </div>
                          <div className="digest-reading-gate"><strong>{displayLanguage === 'zh' ? '继续读本周完整解读' : 'Read the full weekly overview'}</strong><p>{displayLanguage === 'zh' ? 'Plus 可读完整综述、论文结论与往期周报。下方文献摘要与原文入口免费。' : 'Plus members can read the full overview, findings and archive. Abstracts and source links below are free.'}</p>{preview.enabled ? <button type="button" onClick={() => preview.setPlan('weekly')}>{displayLanguage === 'zh' ? '以 Plus 身份预览' : 'Preview as Plus'}</button> : <Link href="/account/#account-plans">{displayLanguage === 'zh' ? '查看 Plus 权益' : 'View Plus benefits'}</Link>}</div>
                        </div>
                      </div> : overviewCollapsed ? (
                        // 收起时只露出开头两行，点一下展开
                        <button
                          type="button"
                          onClick={toggleOverview}
                          className="mt-3 block w-full text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
                        >
                          <span className="line-clamp-2 text-[16px] leading-8 text-gray-500">
                            {(overviewParagraphs[0] ?? '').replace(/\[([^\]]+)\]\(\d+\)/g, '$1')}
                          </span>
                        </button>
                      ) : (
                        <>
                          <div className="mt-4 space-y-4">
                            {overviewParagraphs.map((paragraph, i) => (
                              <p key={i} className="text-[16px] leading-8 text-gray-800">
                                {renderOverviewLinks(paragraph, resolveDigestRef, cardIds, jumpToPaper)}
                              </p>
                            ))}
                          </div>
                          <p className="mt-5 text-xs text-gray-400">{text.digestDisclaimer}</p>
                        </>
                      )}
                    </div>
                  </section>

                  {/* 分隔 */}
                  <div className="digest-section-space" />

                  {/* 本期内容 */}
                  <section id="digest-papers" aria-labelledby="digest-papers-title">
                    <div className="digest-papers-heading"><div><h2 id="digest-papers-title">{displayLanguage === 'zh' ? '本期论文' : 'Issue papers'}</h2><p>{fullDigest ? (displayLanguage === 'zh' ? `全部 ${highlights.length} 篇论文解读` : `All ${highlights.length} paper summaries`) : (displayLanguage === 'zh' ? 'Free 可阅读前 3 篇，Plus / Pro 解锁全部' : 'Free includes the first 3 papers. Plus / Pro unlocks all papers.')}</p></div></div>

                    {highlights.length === 0 ? (
                      <p className="mt-4 rounded-xl border border-gray-200 bg-white px-5 py-10 text-center text-sm text-gray-400">
                        {text.digestEmpty}
                      </p>
                    ) : (
                      <div className="mt-4 space-y-3">
                        {visibleHighlights.map((h) => {
                          const title = articleTitle(h.article)
                          const date = articleDate(h.article)
                          const aiResult = displayLanguage === 'zh' ? h.result_zh : (h.result_en || h.result_zh)
                          const aiCore = displayLanguage === 'zh' ? h.core_zh : (h.core_en || h.core_zh)
                          // 免费账号拿不到 AI 解读：从公开摘要里精炼「研究了什么 / 发现了什么」两句
                          const condensed = aiCore || aiResult ? null : condenseAbstract(
                            displayLanguage === 'zh' ? h.article?.abstract_zh || h.article?.abstract_original : h.article?.abstract_original || h.article?.abstract_zh,
                          )
                          const core = aiCore || condensed?.core || ''
                          const result = aiResult || condensed?.result || ''
                          const saved = bookmarks.has(h.article_id)
                          return (
                            <article
                              key={h.article_id}
                              id={paperAnchorId(h.article_id)}
                              tabIndex={-1}
                              className={`digest-paper scroll-mt-40 rounded-xl border p-5 transition-colors focus:outline-none ${
                                flashId === h.article_id
                                  ? 'border-accent-400 bg-accent-50/60 shadow-md ring-2 ring-accent-200'
                                  : 'border-gray-200 bg-white hover:border-gray-300 hover:shadow-sm'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-3">
                                {h.article?.source_url ? (
                                  <a
                                    href={h.article.source_url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="digest-paper-title font-semibold text-gray-900 hover:underline underline-offset-[3px]"
                                  >
                                    {title}
                                  </a>
                                ) : (
                                  <span className="text-[15px] font-semibold leading-snug text-gray-900">{title}</span>
                                )}
                                <button
                                  type="button"
                                  disabled={!syncReady}
                                  onClick={() => toggleBookmark(h.article_id)}
                                  aria-pressed={saved}
                                  aria-label={saved ? text.removeBookmark : text.addBookmark}
                                  title={saved ? text.removeBookmark : text.addBookmark}
                                  className={`-mr-1 -mt-1 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500 ${
                                    saved
                                      ? 'text-gray-700 hover:bg-gray-100 hover:text-gray-900'
                                      : 'text-gray-300 hover:bg-gray-50 hover:text-gray-500'
                                  }`}
                                >
                                  <svg
                                    aria-hidden="true"
                                    width="16"
                                    height="16"
                                    viewBox="0 0 24 24"
                                    fill={saved ? 'currentColor' : 'none'}
                                    stroke="currentColor"
                                    strokeWidth="2"
                                  >
                                    <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
                                  </svg>
                                </button>
                              </div>
                              <p className="mt-1 text-xs text-gray-400">
                                {h.article?.source_name}
                                {date ? ` · ${date}` : ''}
                              </p>
                              {core || result ? <div className="digest-paper-points">
                                {core && <p><span className="digest-point-label">{text.digestCore}</span>{core}</p>}
                                {result && <p><span className="digest-point-label digest-result-label">{text.digestResult}</span>{result}</p>}
                              </div> : <p className="digest-paper-empty">{displayLanguage === 'zh' ? '暂无摘要 · 点标题看原文' : 'No abstract · open the title for the source'}</p>}
                              {h.article?.module === 'research_frontier' && <PaperRequestAction paper={{ title: title, doi: h.article.doi, source: h.article.source_url, region: h.article.region }} language={displayLanguage} />}
                            </article>
                          )
                        })}
                      </div>
                    )}
                    {!fullDigest && (digest.article_count || highlights.length) > 3 && <div className="digest-paper-lock">
                      <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/><path d="M12 14v3"/></svg>
                      <h3>{displayLanguage === 'zh' ? `还有 ${Math.max(0, (digest.article_count || highlights.length) - 3)} 篇，会员可继续阅读` : 'Unlock the remaining papers'}</h3>
                      <p>{displayLanguage === 'zh' ? 'Plus / Pro 可阅读本期全部论文解读，并使用完整目录。' : 'Plus / Pro includes every paper summary and the complete issue directory.'}</p>
                      <Link href="/account/#account-plans">{displayLanguage === 'zh' ? '查看会员权益' : 'View membership benefits'} <span aria-hidden="true">→</span></Link>
                    </div>}
                  </section>
                </div>
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  )
}

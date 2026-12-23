'use client'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { browserClient } from '@/lib/browserClient'
import { formatCny, PLAN_CATALOG, type MembershipPlan } from '@/lib/commerce'
import { useAccount } from './AccountProvider'
import { usePlanPreview } from './PlanPreviewProvider'
import { useSitePreferences } from './SitePreferences'
import type { VibeMembership, VibeTierState } from '@/lib/vibePayAccess'
import type { VibeTier } from '@/lib/vibePay'
import plans from './AccountCenter.module.css'
import styles from './MembershipPayments.module.css'

const isStaticSite = Boolean(process.env.NEXT_PUBLIC_BASE_PATH)
const planTiers = { weekly: 'plus', topic: 'pro' } as const
type AuditRow = { id: string; account_email: string | null; account_id: string; product_id: string; plan: string; decision: string; valid_from: string | null; valid_until: string | null; checked_at: string; fulfilled_at: string | null; trace_id: string | null }
const time = (value: string | null) => value ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '—'
const PERIOD: Record<string, string> = { MONTH: '月卡', QUARTER: '季卡', YEAR: '年卡' }
const RENEW_WINDOW_MS = 3 * 86400_000
const TIER_NAME: Record<string, string> = { weekly: 'Plus', topic: 'Pro', plus: 'Plus', pro: 'Pro' }
const decisionLabel = (row: AuditRow) => `${TIER_NAME[row.plan] ?? '会员'} ${row.decision === 'ALLOW' ? '已开通' : row.decision === 'DENY' ? '支付宝未确认' : '未开通'}`

function VibeAudit() {
  const { user } = useAccount()
  const [open, setOpen] = useState(false), [isAdmin, setIsAdmin] = useState(false), [admin, setAdmin] = useState(false)
  const [rows, setRows] = useState<AuditRow[]>([]), [total, setTotal] = useState(0), [offset, setOffset] = useState(0)
  const [query, setQuery] = useState(''), [search, setSearch] = useState(''), [attempt, setAttempt] = useState(0), [loading, setLoading] = useState(false), [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!user || !open || !browserClient) return
    let cancelled = false
    setLoading(true); setFailed(false)
    void (async () => {
      try {
        const status = await browserClient!.rpc('get_membership_payment_status')
        if (status.error) throw status.error
        const allowedAdmin = status.data?.admin === true
        const result = await browserClient!.rpc('list_vibe_pay_checks', { p_admin: admin && allowedAdmin, p_query: search, p_offset: offset })
        if (result.error || !Array.isArray(result.data?.rows) || !Number.isInteger(result.data?.total)) throw new Error('Unable to read history')
        if (!cancelled) { setIsAdmin(allowedAdmin); setRows(result.data.rows); setTotal(result.data.total) }
      } catch { if (!cancelled) setFailed(true) } finally { if (!cancelled) setLoading(false) }
    })()
    return () => { cancelled = true }
  }, [user, open, admin, search, offset, attempt])
  return <details className={styles.record} onToggle={event => setOpen(event.currentTarget.open)}><summary>支付宝开通记录</summary><div className={styles.recordBody}>
    <p className={styles.subtle}>付款金额与交易号以支付宝账单为准。</p>
    {isAdmin && <div className={styles.actions}><button type="button" className={styles.button} onClick={() => { setAdmin(value => !value); setOffset(0); setRows([]) }}>{admin ? '只看我的权益记录' : '管理全部支付宝权益记录'}</button></div>}
    {admin && <form className={styles.search} onSubmit={event => { event.preventDefault(); setSearch(query.trim()); setOffset(0); setAttempt(value => value + 1) }}><label>搜索账号、记录编号或商品 ID<input type="search" maxLength={120} value={query} onChange={event => setQuery(event.target.value)} /></label><button type="submit" className={styles.button}>查询权益记录</button></form>}
    {loading ? <p role="status">正在读取…</p> : failed ? <p role="alert">暂时无法读取，请重试。</p> : !rows.length ? <p className={styles.subtle}>暂无记录。</p> : rows.map(row => <article key={row.id} className={styles.recordBody}>
      <h4>{decisionLabel(row)}</h4><p className={styles.code}>{admin ? `${row.account_email ?? row.account_id} · ` : ''}记录 {row.id}</p>
      <dl className={styles.facts}><div><dt>有效期开始</dt><dd>{time(row.valid_from)}</dd></div><div><dt>有效期结束</dt><dd>{time(row.valid_until)}</dd></div><div><dt>支付宝核验时间</dt><dd>{time(row.checked_at)}</dd></div><div><dt>本站权益交付完成</dt><dd>{time(row.fulfilled_at)}</dd></div>{admin && <><div><dt>商品 ID</dt><dd>{row.product_id}</dd></div><div><dt>接口追踪号</dt><dd>{row.trace_id ?? '—'}</dd></div></>}</dl>
    </article>)}
    <div className={styles.pagination}><span>共 {total} 条</span><div className={styles.actions}><button type="button" className={styles.button} disabled={loading || offset === 0} onClick={() => setOffset(value => Math.max(0, value - 50))}>上一页权益记录</button><button type="button" className={styles.button} disabled={loading || offset + 50 >= total} onClick={() => setOffset(value => value + 50)}>下一页权益记录</button><button type="button" className={styles.button} disabled={loading} onClick={() => setAttempt(value => value + 1)}>刷新权益记录</button></div></div>
  </div></details>
}

const isActive = (state: VibeTierState | undefined): boolean =>
  !!state && 'decision' in state && state.decision === 'ALLOW' && state.fulfillment === 'confirmed'
const FAILURE_TEXT: Record<string, string> = {
  fulfillment_pending: '支付宝权益已查询，本站开通尚待确认。请稍后刷新，不要重复付款。',
  configuration_required: '在线开通即将开放。',
}

function validTier(value: unknown): value is VibeTierState {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  if (row.tier !== 'plus' && row.tier !== 'pro') return false
  if (typeof row.reason === 'string') return true
  if (!['ALLOW', 'PURCHASE_REQUIRED', 'DENY'].includes(String(row.decision)) || !['confirmed', 'not_required'].includes(String(row.fulfillment))) return false
  return row.decision !== 'ALLOW' || (row.fulfillment === 'confirmed' && typeof row.validUntil === 'string' && !!row.fulfilledAt)
}

function TierPayment({ tier, state, other }: { tier: VibeTier; state: VibeTierState; other: VibeTierState | undefined }) {
  const name = TIER_NAME[tier]
  if ('reason' in state) return <p className={styles.subtle}>{FAILURE_TEXT[state.reason] ?? '暂时无法确认，请稍后刷新；请勿重复付款。'}</p>
  const active = isActive(state)
  if (active) {
    const ending = Date.parse(state.validUntil!) - Date.now() <= RENEW_WINDOW_MS
    return <div className={styles.notice}><strong>{name} 已开通</strong><p>有效期至 {time(state.validUntil)}（北京时间）</p><p className={styles.subtle}>{ending ? '即将到期，到期后本页会出现付款按钮。' : '到期后可在本页续费。'}</p></div>
  }
  if (tier === 'plus' && isActive(other)) return <p className={styles.subtle}>你的 Pro 已包含 Plus 权益。</p>
  if (state.decision === 'DENY') return <p className={styles.notice}>支付宝暂未确认会员权益。若已付款，请稍后刷新，勿重复付款。</p>
  if (!state.purchaseUrl && !state.purchaseQrCode) return <p className={styles.subtle}>{state.capabilityStatus === 'ENABLED' || state.capabilityStatus === 'DISABLED' ? '暂停新开通，已开通的会员权益继续有效。' : '即将开放购买。'}</p>
  const extraOptions = state.options?.filter(option => option.durationPeriod !== 'MONTH') ?? []
  return <>
    {extraOptions.length > 0 && <p className={styles.subtle}>{extraOptions.map(option => `${PERIOD[option.durationPeriod] ?? option.displayName} ¥${option.price}`).join(' · ')}</p>}
    {tier === 'pro' && isActive(other) && <p className={styles.subtle}>开通 Pro 后，现有 Plus 仍按原有效期计算。</p>}
    <div className={styles.actions}>
      {state.purchaseUrl && <a className={styles.primary} href={state.purchaseUrl} aria-label={`${name} 手机支付宝付款`}>手机支付宝付款</a>}
      {state.purchaseQrCode && <a className={styles.button} href={state.purchaseQrCode} target="_blank" rel="noopener noreferrer" aria-label={`${name} 电脑扫码付款`}>电脑扫码付款</a>}
    </div>
  </>
}

export default function VibePayPanel({ plan, adminAccess, visible, onChanged }: { plan?: MembershipPlan; adminAccess: boolean; visible: boolean; onChanged: () => void }) {
  const { user } = useAccount(), { enabled: preview, setPlan } = usePlanPreview()
  const { language } = useSitePreferences()
  const t = (cn: string, en: string) => language === 'zh' ? cn : en
  const [result, setResult] = useState<VibeMembership | null>(null), [error, setError] = useState(''), [closed, setClosed] = useState(false), [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    if (preview || !visible || isStaticSite || !user || !browserClient) return
    let cancelled = false
    setBusy(true); setError('')
    void (async () => {
      try {
        const session = await browserClient!.auth.getSession()
        if (session.error || session.data.session?.user.id !== user.id) throw new Error('登录已过期，请重新登录。')
        const returned = new URL(window.location.href).searchParams.get('vibe_return') === '1'
        const force = refresh > 0 || returned
        const response = await fetch('/api/vibe-pay/', { method: force ? 'POST' : 'GET', headers: { Authorization: `Bearer ${session.data.session.access_token}` }, cache: 'no-store', signal: AbortSignal.timeout(35_000) })
        const value = await response.json()
        if (!response.ok && value?.reason === 'configuration_required') { if (!cancelled) { setClosed(true); setResult(null) } return }
        if (!response.ok) throw new Error(typeof value.error === 'string' ? value.error : '暂时无法确认会员状态，请稍后刷新。')
        if (!Array.isArray(value?.tiers) || !value.tiers.length || !value.tiers.every(validTier)) throw new Error('开通结果尚待确认，请刷新重试。')
        if (!cancelled) {
          setClosed(false); setResult(value)
          if (returned) { const url = new URL(window.location.href); url.searchParams.delete('vibe_return'); window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash) }
          if ((value as VibeMembership).tiers.some(isActive)) onChanged()
        }
      } catch (issue) {
        if (!cancelled) { setResult(null); setError(issue instanceof Error && !/fetch|timeout|abort/i.test(issue.message) ? issue.message : '查询暂未完成，请稍后刷新；请勿因此重复付款。') }
      } finally { if (!cancelled) setBusy(false) }
    })()
    return () => { cancelled = true }
    // onChanged updates the surrounding account summary; it must not create a loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, preview, visible, refresh])

  return <div className={`${styles.panel} ${styles.planPanel}`}>
    <p className={styles.subtle}>{t('支付宝付款，到期可手动续费。', 'Pay with Alipay and renew manually at expiry.')}</p>
    {adminAccess && <p className={plans.notice}>{t('你的管理员账号已享有全部 Pro 权益。可在方案卡片上查看付款入口。', 'Your administrator account already includes all Pro benefits. The plan cards show the checkout links.')}</p>}
    <div className={plans.plans}>{(['free', 'weekly', 'topic'] as const).map(value => {
      const tier = value === 'free' ? null : planTiers[value]
      const state = result?.tiers.find(row => row.tier === tier)
      const other = result?.tiers.find(row => row.tier !== tier)
      const monthly = state && 'decision' in state ? state.options?.find(option => option.durationPeriod === 'MONTH') : null
      const name = value === 'free' ? 'Free' : TIER_NAME[value]
      const included = adminAccess && tier !== null
      return <article className={plans.plan} key={value} data-current={plan === value || undefined}>
        <div className={plans.sectionHeading}><h3>{name}</h3>{(plan === value || included) && <span className={plans.badge}>{preview ? t('当前演示', 'Previewing') : included ? t('已享有', 'Included') : t('当前方案', 'Current')}</span>}</div>
        <p className={plans.price}>{monthly ? `¥${monthly.price}` : formatCny(PLAN_CATALOG[value].monthlyPriceCents)}<span>{tier ? t(' / 月', ' / month') : t(' / 免费', ' / free')}</span></p>
        <p>{value === 'free' ? t('文献浏览、基本筛选、个人收藏与公开全文入口。', 'Paper browsing, basic filters, favorites and public full-text links.') : value === 'weekly' ? t('完整阅读本期和历史周报。', 'Read full current and archived digests.') : t('包含周报权益，持续追踪 3 个自选主题与每周增量。', 'Weekly benefits plus three tracked topics and weekly updates.')}</p>
        {preview ? <button type="button" className={plans.secondary} onClick={() => setPlan(value)} disabled={plan === value}>{plan === value ? t('正在体验', 'Previewing') : t('切换体验', 'Preview this plan')}</button> : tier && <div className={plans.purchaseAction}>
          {isStaticSite ? <a className={styles.primary} href="https://ecepaper.siyan.me/account/#account-plans">{t(`到主站开通 ${name}`, `Open ${name} on the main site`)}</a> : !user
            ? <Link className={styles.primary} href="/settings/?from=plans#account">{t(`登录后开通 ${name}`, `Sign in to get ${name}`)}</Link>
            : !busy && state && <TierPayment tier={tier} state={state} other={other} />}
        </div>}
      </article>
    })}</div>
    {!preview && user && !isStaticSite && <>
      {busy && <p role="status" className={styles.purchaseStatus}>{t('正在读取支付宝付款入口…', 'Checking Alipay checkout…')}</p>}
      {closed && <p role="status" className={styles.notice}>{t('支付宝在线开通暂未开放。', 'Alipay checkout is currently unavailable.')}</p>}
      {error && <p role="alert" className={styles.notice}>{error}</p>}
      {!busy && !closed && (result || error) && <div className={plans.actions}><button className={styles.button} type="button" onClick={() => setRefresh(value => value + 1)}>{error || result?.tiers.some(isActive) ? '刷新权益状态' : '我已付款，刷新权益'}</button></div>}
      <VibeAudit />
    </>}
  </div>
}

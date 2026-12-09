'use client'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { browserClient } from '@/lib/browserClient'
import { useAccount } from './AccountProvider'
import { usePlanPreview } from './PlanPreviewProvider'
import type { FulfilledVibeResult, VibeMembership, VibeTierState } from '@/lib/vibePayAccess'
import styles from './MembershipPayments.module.css'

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
  return <details className={styles.record} onToggle={event => setOpen(event.currentTarget.open)}><summary>开通记录</summary><div className={styles.recordBody}>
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

// Fallback text before the provider tier list loads; real prices always come
// from the Alipay product configuration.
const TIER_COPY = {
  plus: { name: 'Plus', benefit: '完整阅读本期和历史周报。', from: '月卡 ¥5.99 起' },
  pro: { name: 'Pro', benefit: '包含 Plus，另可追踪 3 个主题。', from: '月卡 ¥9.99 起' },
} as const
const isActive = (state: VibeTierState | undefined): state is FulfilledVibeResult =>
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

function TierCard({ tier, state, other }: { tier: 'plus' | 'pro'; state: VibeTierState | undefined; other: VibeTierState | undefined }) {
  const copy = TIER_COPY[tier]
  const result = state && 'decision' in state ? state : null
  const active = isActive(state)
  const coveredByPro = tier === 'plus' && isActive(other)
  const ending = active && Date.parse(result!.validUntil!) - Date.now() <= RENEW_WINDOW_MS
  const tiers = result?.options?.length ? result.options.map(option => `${PERIOD[option.durationPeriod] ?? option.displayName} ¥${option.price}`).join(' · ') : copy.from
  return <article className={styles.tier} data-active={active || undefined}>
    <h4>{copy.name}</h4>
    <p className={styles.subtle}>{copy.benefit}</p>
    <p>{tiers}</p>
    {state && 'reason' in state && <p className={styles.subtle}>{FAILURE_TEXT[state.reason] ?? '暂时无法确认，请稍后刷新；请勿重复付款。'}</p>}
    {active && <div className={styles.notice}><strong>{copy.name} 已开通</strong><p>有效期至 {time(result!.validUntil)}（北京时间）</p><p className={styles.subtle}>{ending ? '即将到期，到期后本页会出现付款按钮。' : '到期后可在本页续费，有效期内无需重复购买。'}</p></div>}
    {!active && coveredByPro && <p className={styles.subtle}>你的 Pro 已包含 Plus 权益，无需单独购买。</p>}
    {!active && !coveredByPro && result?.decision === 'PURCHASE_REQUIRED' && (result.purchaseUrl || result.purchaseQrCode
      ? <>{tier === 'pro' && isActive(other) && <p className={styles.subtle}>开通 Pro 后，Plus 的有效期保持不变，不折算。</p>}
        <div className={styles.actions}>{result.purchaseUrl && <a className={styles.primary} href={result.purchaseUrl}>手机支付宝付款</a>}{result.purchaseQrCode && <a className={styles.button} href={result.purchaseQrCode} target="_blank" rel="noopener noreferrer">电脑扫码付款</a>}</div></>
      : <p className={styles.subtle}>{result.capabilityStatus === 'ENABLED' || result.capabilityStatus === 'DISABLED' ? '暂停新开通，已开通的会员不受影响。' : '即将开放购买。'}</p>)}
    {!active && result?.decision === 'DENY' && <p className={styles.notice}>支付宝暂未确认会员权益。若已付款，请稍后刷新，勿重复付款。</p>}
  </article>
}

export default function VibePayPanel({ adminAccess, onChanged }: { adminAccess: boolean; onChanged: () => void }) {
  const { user } = useAccount(), { enabled: preview } = usePlanPreview()
  const [result, setResult] = useState<VibeMembership | null>(null), [error, setError] = useState(''), [closed, setClosed] = useState(false), [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    if (preview || adminAccess || !user || !browserClient) return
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
  }, [user?.id, preview, adminAccess, refresh])
  if (adminAccess) {
    return <div className={styles.panel}>
      <h3>支付宝权益记录</h3>
      <VibeAudit />
    </div>
  }
  if (closed) {
    return <div className={styles.panel}>
      <h3>支付宝付款</h3>
      <p className={styles.subtle}>在线开通暂未开放。</p>
      <VibeAudit />
    </div>
  }
  const plus = result?.tiers.find(state => state.tier === 'plus'), pro = result?.tiers.find(state => state.tier === 'pro')
  const anyActive = isActive(plus) || isActive(pro)
  return <div className={styles.panel}><h3>开通会员</h3><p className={styles.subtle}>支付宝付款，到期不自动扣费。</p>
    <div className={styles.tiers}><TierCard tier="plus" state={plus} other={pro} /><TierCard tier="pro" state={pro} other={plus} /></div>
    {preview ? <p className={styles.notice}>本地预览不会发起真实支付。</p> : !user ? <div className={styles.actions} style={{ marginTop: 'var(--pay-gap)' }}><Link href="/settings/#account" className={styles.button}>登录后开通</Link></div> : <>
      {busy && <p role="status" className={styles.subtle}>正在查询会员状态…</p>}
      {error && <p role="alert" className={styles.notice}>{error}</p>}
      {!busy && <div className={styles.actions} style={{ marginTop: 'var(--pay-gap)' }}><button className={styles.button} type="button" onClick={() => setRefresh(value => value + 1)}>{anyActive ? '刷新状态' : '我已付款，刷新'}</button></div>}
      <VibeAudit />
    </>}
  </div>
}

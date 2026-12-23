'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { browserClient } from '@/lib/browserClient'
import { formatCny } from '@/lib/commerce'
import { PAYMENT_CONTACT, paymentCsv, paymentError, type MembershipPayment, type PaymentStatus, type PaymentChannel } from '@/lib/manualPayments'
import { useAccount } from './AccountProvider'
import { usePlanPreview } from './PlanPreviewProvider'
import { useSitePreferences } from './SitePreferences'
import styles from './MembershipPayments.module.css'

const labels: Record<PaymentStatus, string> = { awaiting_payment: '待付款', submitted: '待核验', approved: '已开通', rejected: '核验未通过', cancelled: '已取消' }
const channels = { alipay: '支付宝', wechat: '微信支付' }
const referencePattern = '[A-Za-z0-9_\\-]{6,80}'
const planName = (plan: string) => plan === 'topic' ? 'Pro' : 'Plus'
const date = (value: string | null) => value ? new Date(value).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Taipei' }) : '—'
async function rpc(name: string, args: Record<string, unknown> = {}) {
  if (!browserClient) throw new Error('Unavailable')
  const result = await browserClient.rpc(name, args)
  if (result.error) throw result.error
  return result.data
}

function PaymentRecord({ row, admin, enabled, refresh, initiallyOpen }: { row: MembershipPayment; admin: boolean; enabled: boolean; refresh: () => Promise<void>; initiallyOpen: boolean }) {
  const [reference, setReference] = useState('')
  const [received, setReceived] = useState('')
  const [paidAt, setPaidAt] = useState('')
  const [note, setNote] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [imageFailed, setImageFailed] = useState(false)
  async function action(name: string, args: Record<string, unknown>) {
    if (busy) return
    setBusy(true); setError('')
    try { await rpc(name, { p_request_id: row.id, ...args }); await refresh(); setConfirmed(false) }
    catch (issue) { setError(paymentError(issue)) } finally { setBusy(false) }
  }
  function submit(event: FormEvent) {
    event.preventDefault()
    if (!confirmed) return
    void action('submit_membership_payment', { p_reference: reference.trim() })
  }
  function approve(event: FormEvent) {
    event.preventDefault()
    if (!confirmed || !/^\d+\.\d{2}$/.test(received) || !paidAt) return
    const [whole, fraction] = received.split('.')
    void action('review_membership_payment', { p_approve: true, p_verified_reference: reference.trim(), p_received_cents: Number(whole) * 100 + Number(fraction), p_paid_at: new Date(`${paidAt.length === 16 ? paidAt + ':00' : paidAt}+08:00`).toISOString(), p_note: note.trim() })
  }
  return <details className={styles.record} open={initiallyOpen || undefined}>
    <summary><span><strong>{planName(row.plan)} · {formatCny(row.amount_cents)}</strong><span className={styles.subtle}>{admin ? row.account_email : channels[row.channel]} · {date(row.created_at)}</span></span><span className={styles.badge}>{labels[row.status]}</span></summary>
    <div className={styles.recordBody}>
      <p className={styles.code}>申请编号 {row.id}</p>
      <dl className={styles.facts}><div><dt>方案与时长</dt><dd>{planName(row.plan)} · 1 个自然月</dd></div><div><dt>付款渠道</dt><dd>{channels[row.channel]}</dd></div>
        {row.claimed_reference && <div><dt>提交的交易号</dt><dd>{row.claimed_reference}</dd></div>}
        {row.verified_reference && <div><dt>已核实到账交易号</dt><dd>{row.verified_reference}</dd></div>}
        {row.paid_at && <div><dt>账单付款时间</dt><dd>{date(row.paid_at)}</dd></div>}
        {row.submitted_at && <div><dt>提交核验时间</dt><dd>{date(row.submitted_at)}</dd></div>}
        {row.reviewed_at && <div><dt>核验时间</dt><dd>{date(row.reviewed_at)}{row.reviewer_email ? ` · ${row.reviewer_email}` : ''}</dd></div>}
        {row.fulfilled_at && <div><dt>权益交付完成</dt><dd>{date(row.fulfilled_at)}</dd></div>}
        {row.benefit_ends_at && <><div><dt>开通时间</dt><dd>{date(row.benefit_starts_at)}</dd></div><div><dt>原截止时间</dt><dd>{date(row.previous_expires_at)}</dd></div><div><dt>本次开通后截止</dt><dd>{date(row.benefit_ends_at)}</dd></div></>}
      </dl>
      {row.note && <p className={styles.notice}>核验说明：{row.note}</p>}
      {!admin && row.status === 'awaiting_payment' && <div className={styles.checkout}>
        {enabled ? <div><h4>{channels[row.channel]}付款 {formatCny(row.amount_cents)}</h4><p className={styles.subtle}>请核对收款人：{row.channel === 'alipay' ? '开心磁力（*她）' : 'Freya（*她）'}。手机可保存收款码后，用对应应用扫一扫从相册识别。</p>
          {!imageFailed ? <img className={styles.qr} src={`${process.env.NEXT_PUBLIC_BASE_PATH || ''}/payment/${row.channel}.jpg`} alt={`${channels[row.channel]}收款码，收款人${row.channel === 'alipay' ? '开心磁力' : 'Freya'}`} width={row.channel === 'alipay' ? 1280 : 828} height={row.channel === 'alipay' ? 1919 : 1124} loading="lazy" onError={() => setImageFailed(true)} /> : <p role="alert">收款码未能加载，请勿向其他账户付款。请联系下方邮箱。</p>}
          <a className={styles.link} href={`${process.env.NEXT_PUBLIC_BASE_PATH || ''}/payment/${row.channel}.jpg`} download>保存{channels[row.channel]}收款码</a>
        </div> : <p className={styles.notice}>当前暂停接受新付款。如已付款，仍可提交交易号供站方核验。</p>}
        <form className={styles.form} onSubmit={submit}><h4>付款后提交核验</h4><p className={styles.subtle}>付款后在账单详情复制交易单号。提交后显示“待核验”，核实到账后才开通。请勿重复付款。</p>
          <label>交易单号<input required minLength={6} maxLength={80} pattern={referencePattern} autoComplete="off" value={reference} disabled={busy} onChange={event => setReference(event.target.value)} /></label>
          <label className={styles.checkbox}><input type="checkbox" required checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />我已按 {planName(row.plan)} 方案支付 {formatCny(row.amount_cents)}，并核对交易号</label>
          <button className={styles.primary} disabled={busy || !confirmed} type="submit">提交付款记录，等待核验</button>
          <button className={styles.button} disabled={busy} type="button" onClick={() => void action('cancel_membership_payment', {})}>未付款，取消申请</button>
        </form>
      </div>}
      {!admin && row.status === 'submitted' && <p className={styles.notice}>付款信息已提交，正在等待人工核对到账。核验结果和截止时间会保留在本条记录中；请勿重复付款。</p>}
      {admin && row.status === 'submitted' && <form className={styles.form} onSubmit={approve}>
        <h4>核对实际到账后开通</h4><p className={styles.subtle}>在自己的{channels[row.channel]}账单中核实收款、交易号与金额。核验通过后自动开通 1 个自然月；有剩余权益则从较晚截止日顺延，保留本次完整记录。</p>
        <label>账单中的实际到账交易号<input required minLength={6} maxLength={80} pattern={referencePattern} value={reference} disabled={busy} autoComplete="off" onChange={event => setReference(event.target.value)} /></label>
        <div className={styles.formGrid}><label>实际收到金额（元，保留两位小数）<input required inputMode="decimal" placeholder={(row.amount_cents / 100).toFixed(2)} pattern="[0-9]+\.[0-9]{2}" value={received} disabled={busy} onChange={event => setReceived(event.target.value)} /></label>
          <label>账单付款时间（北京时间）<input required type="datetime-local" value={paidAt} disabled={busy} onChange={event => setPaidAt(event.target.value)} /></label></div>
        <label>核验说明（用户可见）<textarea maxLength={500} value={note} disabled={busy} onChange={event => setNote(event.target.value)} /></label>
        <label className={styles.checkbox}><input type="checkbox" required checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />我已在收款账单核实这笔 {formatCny(row.amount_cents)} 到账，并确认对应此账号</label>
        <div className={styles.actions}><button className={styles.primary} disabled={busy || !confirmed} type="submit">确认到账，自动开通一个月</button><button className={styles.button} disabled={busy || note.trim().length < 3} type="button" onClick={() => void action('review_membership_payment', { p_approve: false, p_note: note.trim() })}>核验未通过并保存原因</button></div>
      </form>}
      {busy && <p role="status">正在保存，请稍候…</p>}{error && <p role="alert" className={styles.error}>{error}</p>}
    </div>
  </details>
}

export default function MembershipPayments({ onChanged }: { onChanged: () => void }) {
  const { user } = useAccount()
  const { enabled: preview } = usePlanPreview()
  const { language } = useSitePreferences()
  const [status, setStatus] = useState<{ enabled: boolean; admin: boolean } | null>(null)
  const [rows, setRows] = useState<MembershipPayment[]>([])
  const [total, setTotal] = useState(0)
  const [admin, setAdmin] = useState(false)
  const [plan, setPlan] = useState<'weekly' | 'topic'>('weekly')
  const [channel, setChannel] = useState<PaymentChannel>('alipay')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('')
  const [search, setSearch] = useState('')
  const [offset, setOffset] = useState(0)
  const [openId, setOpenId] = useState('')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (preview) return
    let cancelled = false
    setStatus(null); setError(''); setAdmin(false)
    void rpc('get_membership_payment_status').then(value => {
      if (typeof value?.enabled !== 'boolean' || typeof value?.admin !== 'boolean') throw new Error('Invalid status')
      if (!cancelled) setStatus(value)
    }).catch(() => { if (!cancelled) setError('暂时无法查询收款服务，请刷新重试。') })
    return () => { cancelled = true }
  }, [preview, user, retry])
  const reload = useCallback(async () => {
    if (preview || !user || !status) return
    const value = await rpc('list_membership_payments', { p_admin: admin, p_query: search, p_status: filter, p_offset: offset })
    if (!Array.isArray(value?.rows) || !Number.isInteger(value?.total)) throw new Error('Invalid records')
    setRows(value.rows); setTotal(value.total)
  }, [preview, user, status, admin, search, filter, offset])
  useEffect(() => {
    let cancelled = false
    setLoading(true); setRows([])
    if (preview || !user || !status) { setLoading(false); return }
    void rpc('list_membership_payments', { p_admin: admin, p_query: search, p_status: filter, p_offset: offset }).then(value => {
      if (!Array.isArray(value?.rows) || !Number.isInteger(value?.total)) throw new Error('Invalid records')
      if (!cancelled) { setRows(value.rows); setTotal(value.total) }
    }).catch(issue => { if (!cancelled) setError(paymentError(issue)) }).finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [preview, user, status, admin, search, filter, offset])
  async function create(event: FormEvent) {
    event.preventDefault()
    if (busy || !user?.email_confirmed_at || !status?.enabled || preview) return
    setBusy(true); setError('')
    try {
      const id = await rpc('create_membership_payment', { p_plan: plan, p_channel: channel })
      if (typeof id !== 'string') throw new Error('Invalid request')
      setAdmin(false); setSearch(''); setQuery(''); setFilter(''); setOffset(0); setOpenId(id)
      const result = await rpc('list_membership_payments', { p_admin: false, p_query: '', p_status: '', p_offset: 0 })
      if (!Array.isArray(result?.rows) || !Number.isInteger(result?.total)) throw new Error('Invalid records')
      setRows(result.rows); setTotal(result.total)
    } catch (issue) { setError(paymentError(issue)) } finally { setBusy(false) }
  }
  function exportPage() {
    const url = URL.createObjectURL(new Blob([paymentCsv(rows)], { type: 'text/csv;charset=utf-8' }))
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = `membership-payments-page-${offset / 50 + 1}.csv`; anchor.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  // While manual QR payment is closed, only admins and people with existing
  // records need this panel; everyone else sees the Alipay membership alone.
  if (!preview && !error && (!user || !status || (!status.enabled && !status.admin && (loading || total === 0)))) return null
  const content = <>
    {status?.enabled && <header><h3>{language === 'en' ? 'Manual payment' : '人工扫码购买'}</h3><p className={styles.subtle}>Plus ¥5.99 / 月 · Pro ¥9.99 / 月。人工核验后开通，到期后可手动续费。</p></header>}
    {preview ? <p className={styles.notice}>本地预览不创建付款申请。</p> : <>
      {!status && !error && <p role="status">正在查询收款服务…</p>}
      {!user ? <Link className={styles.button} href="/settings/#account">登录后选择方案与付款方式</Link> : !user.email_confirmed_at ? <p className={styles.notice}>请先完成邮箱验证，再创建付款申请。</p> : status?.enabled && <form className={styles.purchase} onSubmit={create}>
        <label>购买方案<select value={plan} disabled={busy} onChange={event => setPlan(event.target.value as 'weekly' | 'topic')}><option value="weekly">Plus · ¥5.99 · 1个月</option><option value="topic">Pro · ¥9.99 · 1个月</option></select></label>
        <label>付款方式<select value={channel} disabled={busy} onChange={event => setChannel(event.target.value as PaymentChannel)}><option value="alipay">支付宝</option><option value="wechat">微信支付</option></select></label>
        <button type="submit" className={styles.primary} disabled={busy}>{busy ? '正在创建…' : '确认方案，查看收款码'}</button>
      </form>}
      {user && status && <>
        <div className={styles.toolbar}><h4>{admin ? '收款核验管理' : '我的付款记录'}</h4><div className={styles.actions}>{status.admin && <button className={styles.button} type="button" onClick={() => { setAdmin(value => !value); setOffset(0); setOpenId(''); setError('') }}>{admin ? '查看我的记录' : '进入收款管理'}</button>}<button className={styles.button} type="button" disabled={busy || loading} onClick={() => { setError(''); void reload().catch(issue => setError(paymentError(issue))) }}>刷新记录</button></div></div>
        {admin && <form className={styles.search} onSubmit={event => { event.preventDefault(); setSearch(query.trim()); setOffset(0); setError('') }}><label>查账号、申请编号或交易号<input maxLength={120} value={query} onChange={event => setQuery(event.target.value)} type="search" /></label><label>记录状态<select value={filter} onChange={event => { setFilter(event.target.value); setOffset(0); setError('') }}><option value="">全部</option>{Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><button type="submit" className={styles.button}>查询</button></form>}
        {loading ? <p role="status">正在读取付款记录…</p> : !rows.length ? <p className={styles.subtle}>{admin ? '没有符合条件的付款记录。' : '还没有付款申请。'}</p> : rows.map(row => <PaymentRecord key={`${admin}:${row.id}`} row={row} admin={admin} enabled={status.enabled} initiallyOpen={row.id === openId} refresh={async () => { await reload(); onChanged() }} />)}
        <div className={styles.pagination}><span>共 {total} 条{rows.length ? ` · 当前 ${offset + 1}–${offset + rows.length}` : ''}</span><div className={styles.actions}><button className={styles.button} disabled={loading || offset === 0} onClick={() => setOffset(value => Math.max(0, value - 50))} type="button">上一页</button><button className={styles.button} disabled={loading || offset + 50 >= total} onClick={() => setOffset(value => value + 50)} type="button">下一页</button>{admin && <button className={styles.button} disabled={loading || !rows.length} type="button" onClick={exportPage}>导出当前页 CSV</button>}</div></div>
      </>}
      {error && <div role="alert" className={styles.error}>{error}<button type="button" className={styles.button} onClick={() => setRetry(value => value + 1)}>重新连接</button></div>}
    </>}
    <p className={styles.contact}>收款与售后联系：<a href={`mailto:${PAYMENT_CONTACT}`}>{PAYMENT_CONTACT}</a>。咨询时请提供申请编号与交易号，勿发送密码或银行卡资料。</p>
  </>
  if (status?.enabled) return <div className={styles.panel}>{content}</div>
  return <div className={styles.panel}><details className={styles.record}>
    <summary>{language === 'en' ? 'Manual payment history' : '历史人工收款记录'}</summary>
    <div className={styles.recordBody}>{content}</div>
  </details></div>
}

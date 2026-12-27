'use client'

import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { browserClient } from '@/lib/browserClient'
import { formatCny } from '@/lib/commerce'
import { PAPER_REQUEST_HISTORY, UUID_PATTERN, type PaperChannel, type PaperOrder } from '@/lib/paperCheckout'
import { paperPaymentAction, paperPaymentChannels } from '@/lib/paperCheckoutClient'
import { useAccount } from './AccountProvider'
import SiteHeader from './SiteHeader'
import styles from './VibeCheckout.module.css'

export default function PaperCheckout() {
  const { user, syncReady, syncError } = useAccount()
  const [intent, setIntent] = useState<{ id: string | null; returned: boolean; channel: PaperChannel }>()
  const [order, setOrder] = useState<PaperOrder>()
  const [channels, setChannels] = useState<PaperChannel[]>([])
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [attempt, setAttempt] = useState(0)
  const running = useRef(false)
  const returnedOrder = useRef<string | null>(null)

  useEffect(() => {
    const query = new URLSearchParams(window.location.search)
    const id = query.get('order')
    const channel = window.matchMedia('(pointer: coarse), (max-width: 699px)').matches ? 'mobile' : 'desktop'
    setIntent({ id: id && UUID_PATTERN.test(id) ? id : null, returned: query.get('returned') === '1', channel })
    void paperPaymentChannels().then(setChannels)
  }, [])

  useEffect(() => {
    if (!browserClient || !intent?.id || !user?.id) return
    let cancelled = false
    const id = intent.id
    const userId = user.id
    const client = browserClient
    void (async () => {
      setStatus('loading')
      setError('')
      try {
        const result = await client.rpc('get_paper_order', { p_order_id: id })
        if (result.error || !result.data?.id) throw new Error('此账号未找到这笔订单。')
        if (cancelled) return
        const found = result.data as PaperOrder
        setOrder(found)
        setStatus('ready')
        if (intent.returned && !found.paid_at && !found.closed_at && returnedOrder.current !== id) {
          returnedOrder.current = id
          await check(userId, id, 'verify')
        }
      } catch (issue) {
        if (!cancelled) { setError(issue instanceof Error ? issue.message : '暂时无法读取订单。'); setStatus('error') }
      }
    })()
    return () => { cancelled = true }
  }, [intent, user?.id, attempt]) // checking is scoped to the verified order and account

  async function check(userId: string, orderId: string, op: 'pay' | 'verify') {
    if (running.current) return
    running.current = true
    setBusy(true); setError(''); setNotice('')
    try {
      const channel = intent?.channel ?? 'desktop'
      const result = await paperPaymentAction(userId, op === 'pay' ? { op, id: orderId, channel } : { op, id: orderId })
      if (result.url) {
        const target = new URL(result.url)
        if (target.origin !== 'https://openapi.alipay.com' || target.pathname !== '/gateway.do') throw new Error('付款链接不可用。')
        window.location.assign(target.href)
        return
      }
      if (result.status === 'paid' || result.status === 'closed') setAttempt(value => value + 1)
      else setNotice('暂未查到付款。若已付款，请稍后再查询。')
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : '暂时无法验证付款。')
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  return <div className={styles.page}>
    <SiteHeader active="account" hideRenewalReminder />
    <main id="main-content" tabIndex={-1} className={styles.main}>
      <Link href={PAPER_REQUEST_HISTORY} className={styles.textLink}>← 返回我的申请</Link>
      <header className={styles.heading}><h1>论文结算</h1></header>
      {!intent ? <p role="status">正在读取订单…</p>
        : !intent.id ? <p>请选择需要结算的论文申请。</p>
        : !user ? <div className={styles.state}>
          {!syncReady && !syncError ? <p role="status">正在确认登录状态…</p> : <>
            <h2>登录后继续</h2><p>请登录提交论文申请时使用的账号。</p>
            <Link className={styles.primary} href={`/settings/?from=paper-checkout&order=${intent.id}${intent.returned ? '&returned=1' : ''}#account`}>登录</Link>
          </>}
        </div>
        : status === 'loading' ? <p role="status">正在读取订单…</p>
        : status === 'error' || !order ? <div className={styles.state}><p role="alert">{error}</p><button className={styles.primary} onClick={() => setAttempt(value => value + 1)}>重新读取</button></div>
        : <div className={styles.checkout}>
          <section className={styles.summary} aria-labelledby="paper-order-line-title">
            <h2 id="paper-order-line-title">本次结算</h2>
            <ul className={styles.paperLines}>{order.items.map(item => <li key={item.id}>
              <strong>{item.title}</strong><span>{[item.includes_pdf && '原文 PDF', item.includes_word && '中文 Word'].filter(Boolean).join('＋')} · {formatCny(item.amount_cents)}</span>
            </li>)}</ul>
            <dl className={styles.prices}>
              {order.discount_cents > 0 && <div><dt>原文九折减免</dt><dd>−{formatCny(order.discount_cents)}</dd></div>}
              <div><dt>实付金额</dt><dd>{formatCny(order.total_cents)}</dd></div>
            </dl>
          </section>
          <section className={styles.payment} aria-labelledby="paper-payment-title">
            <h2 id="paper-payment-title">{order.paid_at ? '已付款，文件已发放' : order.closed_at ? '订单已关闭' : '支付宝付款'}</h2>
            {order.paid_at || order.closed_at
              ? <Link href={PAPER_REQUEST_HISTORY} className={styles.primary}>{order.paid_at ? '返回下载文件' : '重新选择结算'}</Link>
              : <>
                <p>{channels.includes(intent.channel) ? '到账后可在「我的申请」下载。' : '当前设备的论文收款暂未开放。'}</p>
                <div className={styles.checkoutActions}>
                  {channels.includes(intent.channel) && <button type="button" disabled={busy} onClick={() => void check(user.id, order.id, 'pay')} className={styles.primary}>前往支付宝</button>}
                  <button type="button" disabled={busy} onClick={() => void check(user.id, order.id, 'verify')} className={styles.textButton}>查询付款结果</button>
                </div>
                {busy && <p role="status">正在核对支付宝状态…</p>}
                {notice && <p role="status">{notice}</p>}
                {error && <p role="alert">{error}</p>}
              </>}
          </section>
        </div>}
    </main>
  </div>
}

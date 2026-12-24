'use client'

import Image from 'next/image'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { browserClient } from '@/lib/browserClient'
import type { VibeTier } from '@/lib/vibePay'
import type { FulfilledVibeResult, VibeTierState } from '@/lib/vibePayAccess'
import { useAccount } from './AccountProvider'
import { usePlanPreview } from './PlanPreviewProvider'
import { useSitePreferences } from './SitePreferences'
import SiteHeader from './SiteHeader'
import styles from './VibeCheckout.module.css'

const plansUrl = '/account/#account-plans'
const benefitsUrl = '/account/#account-benefits'
const names = { plus: 'Plus', pro: 'Pro' }
const terms = { MONTH: ['月卡', '1 month'], QUARTER: ['季卡', '3 months'], YEAR: ['年卡', '1 year'] }
const staticSite = Boolean(process.env.NEXT_PUBLIC_BASE_PATH)
type Intent = { tier: VibeTier | null; returned: boolean }
type Check = { status: 'idle' | 'loading' | 'ready' | 'error'; tiers?: VibeTierState[]; message?: string }

function confirmed(state: VibeTierState | undefined): state is FulfilledVibeResult {
  return !!state && 'decision' in state && state.decision === 'ALLOW' && state.fulfillment === 'confirmed' && !!state.validUntil && Number.isFinite(Date.parse(state.validUntil))
}

function providerTier(state: unknown): state is VibeTierState {
  if (!state || typeof state !== 'object') return false
  const row = state as Record<string, unknown>
  return (row.tier === 'plus' || row.tier === 'pro') &&
    (typeof row.reason === 'string' || (['ALLOW', 'DENY', 'PURCHASE_REQUIRED'].includes(String(row.decision)) && Array.isArray(row.options)))
}

export default function VibeCheckout() {
  const [intent, setIntent] = useState<Intent | null>(null)
  const { user, membership, syncReady, syncError } = useAccount()
  const { enabled: preview } = usePlanPreview()
  const { language } = useSitePreferences()
  const zh = language === 'zh'
  const t = (cn: string, en: string) => zh ? cn : en
  const [check, setCheck] = useState<Check>({ status: 'idle' })
  const [attempt, setAttempt] = useState(0)
  const [verifying, setVerifying] = useState(false)
  const [brokenQr, setBrokenQr] = useState(false)
  const tier = intent?.tier
  const returned = intent?.returned === true
  const enabled = !staticSite && !preview && !!intent && (!!tier || returned)
  const verify = returned || verifying
  useEffect(() => {
    const query = new URLSearchParams(window.location.search)
    const value = query.get('plan')
    setIntent({ tier: value === 'plus' || value === 'pro' ? value : null, returned: query.get('returned') === '1' })
  }, [])
  useEffect(() => {
    if (!enabled || !user?.id || !browserClient) return
    const cancel = new AbortController()
    setCheck({ status: 'loading' })
    setBrokenQr(false)
    void (async () => {
      try {
        const session = await browserClient!.auth.getSession()
        if (session.error || session.data.session?.user.id !== user.id) throw new Error('登录已过期，请重新登录。')
        if (cancel.signal.aborted) return
        const response = await fetch('/api/vibe-pay/', {
          method: verify ? 'POST' : 'GET', headers: { Authorization: `Bearer ${session.data.session.access_token}` },
          cache: 'no-store', signal: AbortSignal.any([cancel.signal, AbortSignal.timeout(35_000)]),
        })
        const value = await response.json()
        if (!response.ok) throw new Error(typeof value.error === 'string' ? value.error : '暂时无法读取支付宝状态。')
        if (!Array.isArray(value.tiers) || !value.tiers.length || !value.tiers.every(providerTier)) throw new Error('暂时无法读取支付宝状态。')
        if (!cancel.signal.aborted) setCheck({ status: 'ready', tiers: value.tiers })
      } catch (issue) {
        if (!cancel.signal.aborted) {
          const message = issue instanceof Error && !/fetch|timeout|abort/i.test(issue.message) ? issue.message : '查询超时，请重试。'
          setCheck({ status: 'error', message })
        }
      }
    })()
    return () => cancel.abort()
  }, [enabled, user?.id, verify, attempt])

  const retry = () => setAttempt(value => value + 1)
  const verifyPayment = () => { setVerifying(true); retry() }
  const selected = check.tiers?.find(item => item.tier === tier)
  const pro = check.tiers?.find(item => item.tier === 'pro')
  const active = tier ? (confirmed(selected) ? selected : null) : (confirmed(pro) ? pro : check.tiers?.find(confirmed))
  const sale = selected && 'decision' in selected && selected.decision === 'PURCHASE_REQUIRED' ? selected : null
  const signInFrom = returned ? (tier ? `checkout-return-${tier}` : 'checkout-return') : `checkout-${tier}`
  const heading = verify ? t('会员开通状态', 'Membership status') : tier ? t(`开通 ${names[tier]}`, `Get ${names[tier]}`) : t('会员付款', 'Membership checkout')
  const mainCheckout = `https://ecepaper.siyan.me/membership/checkout/${returned ? `?returned=1${tier ? `&plan=${tier}` : ''}` : tier ? `?plan=${tier}` : ''}`

  return <div className={styles.page}>
    <SiteHeader active="membership" hideRenewalReminder />
    <main id="main-content" tabIndex={-1} className={styles.main}>
      <Link href={plansUrl} className={styles.textLink}>{t('← 返回会员方案', '← Back to plans')}</Link>
      <header className={styles.heading}><h1>{heading}</h1></header>
      {!intent ? <p role="status">{t('正在读取付款页…', 'Loading checkout…')}</p>
        : staticSite ? <a className={styles.primary} href={mainCheckout}>{t('前往正式站', 'Go to the main site')}</a>
        : preview ? <div className={styles.state}><h2>{t('本地结账预览', 'Local checkout preview')}</h2><p>{t('登录正式站后可查看实时价格与支付宝付款入口。', 'Sign in on the main site for live prices and Alipay checkout.')}</p></div>
        : !enabled ? <div className={styles.state}><h2>{t('请选择会员方案', 'Choose a plan')}</h2><Link href={plansUrl} className={styles.primary}>{t('查看会员方案', 'View plans')}</Link></div>
        : !user ? <div className={styles.state}>
          {!syncReady && !syncError ? <p role="status">{t('正在确认登录状态…', 'Checking sign-in…')}</p> : <>
            <h2>{t('登录后继续', 'Sign in to continue')}</h2>
            <p>{t('请使用需要开通会员的本站账号。', 'Use the account that will receive the membership.')}</p>
            <Link href={`/settings/?from=${signInFrom}#account`} className={styles.primary}>{t('登录', 'Sign in')}</Link>
          </>}
        </div>
        : check.status === 'loading' || check.status === 'idle' ? <div className={styles.state} role="status"><p>{verify ? t('正在核对支付宝与本站权益…', 'Checking Alipay and account access…') : t('正在读取支付宝价格与付款入口…', 'Checking prices and checkout…')}</p></div>
        : check.status === 'error' ? <div className={styles.state} role="alert">
          <h2>{t('暂时无法查询', 'Temporarily unavailable')}</h2><p>{check.message}</p>
          <button type="button" className={styles.primary} onClick={retry}>{t('重新查询', 'Check again')}</button>
        </div>
        : active ? <div className={styles.state}>
          <h2>{t(`${names[active.tier]} 权益已开通`, `${names[active.tier]} access is active`)}</h2>
          <p>{t('有效期至', 'Expires')} {new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai' }).format(new Date(active.validUntil!))} {t('（北京时间）', '(Beijing time)')}</p>
          <Link href={benefitsUrl} className={styles.primary}>{t('查看我的权益', 'View my benefits')}</Link>
        </div>
        : verify ? <div className={styles.state} role="status">
          <h2>{t('尚未查到会员开通结果', 'Activation has not been confirmed')}</h2>
          <p>{t('如果你已经付款，可稍后重新查询。在支付宝账单里可查看交易结果。', 'If you have paid, check again shortly. You can review the transaction in Alipay.')}</p>
          <button type="button" className={styles.primary} onClick={retry}>{t('重新查询权益', 'Check access again')}</button>
        </div>
        : tier === 'plus' && confirmed(pro) ? <div className={styles.state}>
          <h2>{t('Pro 已包含 Plus 权益', 'Pro includes Plus')}</h2>
          <Link href={benefitsUrl} className={styles.primary}>{t('查看我的权益', 'View my benefits')}</Link>
        </div>
        : !sale || (!sale.purchaseUrl && !sale.purchaseQrCode) ? <div className={styles.state}>
          <h2>{t('当前无法开通这个方案', 'This plan is currently unavailable')}</h2>
          <p>{t('请重新查询。已经付款的用户可先查看支付宝账单。', 'Check again. If you have paid, first check your Alipay bill.')}</p>
          <button type="button" className={styles.primary} onClick={retry}>{t('重新查询', 'Check again')}</button>
        </div>
        : <div className={styles.checkout}>
          <section className={styles.summary} aria-labelledby="plan-caption">
            <h2 id="plan-caption">{names[sale.tier]} {t('会员', 'membership')}</h2>
            <p>{sale.tier === 'plus' ? t('完整阅读本期和往期研究周报。', 'Read current and past research digests in full.') : t('含完整周报权益，可持续追踪 3 个专题。', 'Full digests and tracking for three topics.')}</p>
            <dl className={styles.prices}>{sale.options.map(option => <div key={option.skuId}>
              <dt>{terms[option.durationPeriod]?.[zh ? 0 : 1] ?? option.displayName}</dt><dd>¥{option.price}</dd>
            </div>)}</dl>
            <p>{t('在支付宝选择开通时长。到期可手动续费。', 'Choose a term in Alipay. Renew manually when it expires.')}</p>
            {membership?.admin_access && <p className={styles.adminNote}>{t('当前账号已享有管理员 Pro 权益。', 'This administrator account already has Pro access.')}</p>}
          </section>
          <section className={styles.payment} aria-labelledby="pay-caption">
            <h2 id="pay-caption">{t('支付宝付款', 'Pay with Alipay')}</h2>
            {sale.purchaseQrCode && <div className={sale.purchaseUrl ? styles.desktopPayment : undefined}>
              <p>{t('用支付宝扫一扫，打开购买页。', 'Scan with Alipay to open the purchase page.')}</p>
              {brokenQr ? <p role="alert">{t('二维码加载失败。', 'The QR code could not load.')}</p> :
                <Image unoptimized referrerPolicy="no-referrer" width={256} height={256} className={styles.qr} src={sale.purchaseQrCode} onError={() => setBrokenQr(true)} alt={t(`支付宝 ${names[sale.tier]} 付款二维码`, `Alipay QR code for ${names[sale.tier]}`)} />}
              {brokenQr && <button type="button" className={styles.primary} onClick={retry}>{t('重新加载二维码', 'Reload QR code')}</button>}
            </div>}
            {sale.purchaseUrl && <div className={sale.purchaseQrCode ? styles.mobilePayment : undefined}>
              <a className={styles.primary} href={sale.purchaseUrl} referrerPolicy="no-referrer">{t('打开支付宝', 'Open Alipay')}</a>
            </div>}
            <button type="button" className={styles.textButton} onClick={verifyPayment}>{t('已付款，查看开通状态', 'I paid · Check access')}</button>
          </section>
        </div>}
    </main>
  </div>
}

'use client'

import Link from 'next/link'
import { formatCny, PLAN_CATALOG, type MembershipPlan } from '@/lib/commerce'
import { usePlanPreview } from './PlanPreviewProvider'
import { useSitePreferences } from './SitePreferences'
import styles from './AccountCenter.module.css'

const paidTiers = { weekly: 'plus', topic: 'pro' } as const
const isStaticSite = Boolean(process.env.NEXT_PUBLIC_BASE_PATH)

export default function VibePayPanel({ plan, adminAccess }: { plan?: MembershipPlan; adminAccess: boolean }) {
  const { enabled: preview, setPlan } = usePlanPreview()
  const { language } = useSitePreferences()
  const t = (cn: string, en: string) => language === 'zh' ? cn : en

  return <>
    <p className={styles.planIntro}>{t('选择阅读权益。付费会员到期可手动续费。', 'Choose access for your reading. Paid plans can be renewed manually when they expire.')}</p>
    {adminAccess && <p className={styles.planMember}>{t('你的管理员账号已包含全部 Pro 权益。', 'Your administrator account includes all Pro benefits.')}</p>}
    <div className={styles.plans}>{(['free', 'weekly', 'topic'] as const).map(value => {
      const tier = value === 'free' ? null : paidTiers[value]
      const { name, monthlyPriceCents } = PLAN_CATALOG[value]
      const checkout = `/membership/checkout/?plan=${tier}`
      return <article className={styles.plan} key={value} data-current={plan === value || undefined}>
        <div className={styles.sectionHeading}>
          <h3>{name}</h3>
          {plan === value && <span className={styles.badge}>{preview ? t('正在演示', 'Previewing') : t('当前可用', 'Current access')}</span>}
        </div>
        <p className={styles.price}>{tier ? <>{formatCny(monthlyPriceCents)}<span>{t(' / 月起', ' / month')}</span></> : t('免费', 'Free')}</p>
        <p>{value === 'free'
          ? t('浏览文献摘要、收藏和查阅公开全文。', 'Browse abstracts, save papers and open public full text.')
          : value === 'weekly'
            ? t('完整阅读本期和往期研究周报。', 'Read full current and past research digests.')
            : t('含 Plus 权益，可持续追踪 3 个自选专题。', 'Includes Plus and lets you follow three topics.')}</p>
        {preview ? (
          <button type="button" className={styles.secondary} onClick={() => setPlan(value)} disabled={plan === value}>{plan === value ? t('正在体验', 'Previewing') : t('切换体验', 'Preview this plan')}</button>
        ) : tier ? (
          <Link href={isStaticSite ? `https://ecepaper.siyan.me${checkout}` : checkout} className={adminAccess ? styles.secondary : styles.primary}>
            {adminAccess ? t(`查看 ${name} 结账`, `View ${name} checkout`) : t(`开通 ${name}`, `Choose ${name}`)}
          </Link>
        ) : <Link href="/browse/" className={styles.secondary}>{t('浏览文章', 'Browse articles')}</Link>}
      </article>
    })}</div>
  </>
}

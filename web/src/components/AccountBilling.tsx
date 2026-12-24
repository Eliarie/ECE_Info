'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { browserClient } from '@/lib/browserClient'
import { useAccount } from './AccountProvider'
import { usePlanPreview } from './PlanPreviewProvider'
import MembershipPayments from './MembershipPayments'
import SiteHeader from './SiteHeader'
import VibeAudit from './VibeAudit'
import styles from './VibeCheckout.module.css'

export default function AccountBilling() {
  const { user } = useAccount()
  const { enabled: preview } = usePlanPreview()
  const [adminUser, setAdminUser] = useState<string | null>(null)
  useEffect(() => {
    if (!user?.id || preview || !browserClient) return
    const id = user.id
    let cancelled = false
    const client = browserClient
    void (async () => {
      try {
        const result = await client.rpc('get_membership_payment_status')
        if (!cancelled && !result.error) setAdminUser(result.data?.admin === true ? id : null)
      } catch { if (!cancelled) setAdminUser(null) }
    })()
    return () => { cancelled = true }
  }, [user?.id, preview])
  return <div className={styles.page}>
    <SiteHeader active="account" />
    <main id="main-content" tabIndex={-1} className={styles.main}>
      <Link className={styles.textLink} href="/account/#account-benefits">← 返回我的权益</Link>
      <header className={styles.heading}><h1>账单与记录</h1></header>
      <section className={styles.state}>
        <h2>支付宝账单</h2>
        <p>已支付交易的金额、时间和交易号在支付宝账单中查询。</p>
        {!user && !preview && <Link className={styles.primary} href="/settings/?from=billing#account">登录查看本站记录</Link>}
      </section>
      {user && !preview && <div className={styles.history}>
        {adminUser === user.id && <VibeAudit key={user.id} />}
        <MembershipPayments key={user.id} onChanged={() => {}} />
      </div>}
    </main>
  </div>
}

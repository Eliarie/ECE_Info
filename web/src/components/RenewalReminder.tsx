'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { useAccount } from './AccountProvider'
import { reminderFor, LAST_PAID, DISMISSED, type Reminder } from '@/lib/renewalReminder'

// Alipay duration packs never auto-renew, so the site reminds members itself:
// 3 days before the end, and for 14 days after a paid membership lapses. The
// summary is the server-verified one AccountProvider already loads; the last
// paid expiry is remembered per browser only to word the "expired" reminder.
export default function RenewalReminder() {
  const { membership } = useAccount()
  const [reminder, setReminder] = useState<Reminder | null>(null)
  useEffect(() => {
    try {
      const storage = window.localStorage
      const paid = membership && membership.plan !== 'free' && membership.expires_at
        && !(membership.trial_expires_at && Date.parse(membership.trial_expires_at) === Date.parse(membership.expires_at))
      if (paid) storage.setItem(LAST_PAID, membership.expires_at!)
      const next = reminderFor(membership, storage.getItem(LAST_PAID))
      setReminder(next && storage.getItem(DISMISSED) !== next.key ? next : null)
    } catch { setReminder(reminderFor(membership, null)) }
  }, [membership])
  if (!reminder) return null
  return <div className="renewal-reminder" role="status">
    <p>{reminder.text}</p>
    <Link href="/account/#account-plans">{reminder.action}</Link>
    <button type="button" aria-label="关闭提醒" onClick={() => { try { window.localStorage.setItem(DISMISSED, reminder.key) } catch { /* Session-only dismissal. */ } setReminder(null) }}>×</button>
  </div>
}

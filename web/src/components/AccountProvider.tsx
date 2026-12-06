'use client'

import { createContext, useContext, useEffect, useState } from 'react'
import type { User } from '@supabase/supabase-js'
import { browserClient } from '@/lib/browserClient'
import { prepareAccountStorage } from '@/lib/accountStorage'
import { capturePendingInvite, initializeAccountMembership, type MembershipSummary } from '@/lib/membershipClient'
import { isLocalDesignPreview } from '@/lib/previewIsolation'

const AccountContext = createContext<{ user: User | null; membership: MembershipSummary | null; syncReady: boolean; syncError: boolean; recovery: boolean; finishRecovery: () => void }>({
  user: null, membership: null, syncReady: false, syncError: false, recovery: false, finishRecovery: () => {},
})
export const useAccount = () => useContext(AccountContext)

export default function AccountProvider({ children }: { children: React.ReactNode }) {
  const [syncReady, setSyncReady] = useState(!browserClient)
  const [user, setUser] = useState<User | null>(null)
  const [membership, setMembership] = useState<MembershipSummary | null>(null)
  const [recovery, setRecovery] = useState(false)
  const [syncError, setSyncError] = useState(false)

  useEffect(() => {
    if (isLocalDesignPreview()) { setSyncReady(true); return }
    try { capturePendingInvite(window.localStorage, window.location.search) } catch { /* Storage may be disabled. */ }
    const client = browserClient
    if (!client) return
    let cancelled = false
    let initialized = false
    let currentUserId: string | null = null
    const { data: { subscription } } = client.auth.onAuthStateChange((event, session) => {
      // Never await Supabase calls inside this callback (Auth holds a lock).
      if (event === 'PASSWORD_RECOVERY') setRecovery(true)
      if (initialized && (session?.user.id ?? null) !== currentUserId) {
        // A reload stops every old page's in-flight sync and applies the new
        // account's storage before mounting any data hooks, including other tabs.
        window.location.reload()
      }
    })
    void (async () => {
      try {
        const { data, error: authError } = await client.auth.getSession()
        if (authError) throw authError
        if (cancelled) return
        const account = data.session?.user ?? null
        currentUserId = account?.id ?? null
        initialized = true
        setUser(account)
        // Reading and sign-in stay available while independent account services load.
        if (data.session?.user.email_confirmed_at) {
          void initializeAccountMembership(data.session.access_token, window.localStorage)
            .then(summary => { if (!cancelled) setMembership(summary) })
            .catch(() => undefined)
        }
        await prepareAccountStorage(client, account)
        if (!cancelled) setSyncReady(true)
      } catch {
        if (!cancelled) setSyncError(true)
      }
    })()
    return () => { cancelled = true; subscription.unsubscribe() }
  }, [])

  return <AccountContext.Provider value={{ user, membership, syncReady, syncError, recovery, finishRecovery: () => setRecovery(false) }}>{children}</AccountContext.Provider>
}

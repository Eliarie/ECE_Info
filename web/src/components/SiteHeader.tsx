'use client'

import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { UI_TEXT } from '@/lib/i18n'
import { useAccount } from './AccountProvider'
import AccountButton from './AccountButton'
import RenewalReminder from './RenewalReminder'
import { START_PATHS, useSitePreferences } from './SitePreferences'

type Section = 'weekly' | 'articles' | 'favorites' | 'research' | 'settings' | 'membership' | 'account'
export default function SiteHeader({ active, bookmarkCount = 0, hideRenewalReminder = false }: {
  active: Section
  bookmarkCount?: number
  hideRenewalReminder?: boolean
}) {
  const { language, startPage } = useSitePreferences()
  const { user } = useAccount()
  const text = UI_TEXT[language]
  const zh = language === 'zh'
  const profileLabel = user ? (zh ? '我的' : 'Account') : (zh ? '登录' : 'Sign in')
  const profileCurrent = active === 'account' || active === 'membership' || active === 'settings'
  const [open, setOpen] = useState(false)
  const profile = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const dismiss = (event: PointerEvent) => {
      if (!profile.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setOpen(false); profile.current?.querySelector('button')?.focus() }
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape) }
  }, [open])
  const links = [
    { id: 'weekly', href: '/?view=weekly', name: zh ? '每周速览' : 'Weekly digest' },
    { id: 'articles', href: '/browse/', name: zh ? '全部文章' : 'All articles' },
    { id: 'favorites', href: '/favorites/', name: zh ? '我的收藏' : 'Favorites' },
    { id: 'research', href: '/research/', name: zh ? '专题研究' : 'Topic research' },
  ]
  return <header className="site-header">
    <a className="skip-to-content" href="#main-content" onClick={event => {
      const content = document.getElementById('main-content')
      if (!content) return
      event.preventDefault()
      content.focus()
      content.scrollIntoView({ block: 'start' })
    }}>{zh ? '跳到正文' : 'Skip to content'}</a>
    <div className="site-header-bar">
      <Link href={START_PATHS[startPage]} className="site-brand">{text.brand}</Link>
      <nav className="site-navigation" aria-label={text.mainNavigation}>
        {links.map((link) => <Link key={link.id} href={link.href} aria-current={active === link.id ? 'page' : undefined}>
          {link.name}
          {link.id === 'favorites' && bookmarkCount > 0 && <span className="navigation-count">{bookmarkCount > 99 ? '99+' : bookmarkCount}</span>}
        </Link>)}
      </nav>
      <div className="site-profile" ref={profile}>
        <button type="button" className="profile-trigger" data-current={profileCurrent || undefined} aria-label={profileLabel} aria-expanded={open} aria-controls="profile-links" onClick={() => setOpen(!open)}>
          <span className="profile-avatar"><svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="8" r="4" /><path d="M4 21v-2a8 8 0 0 1 16 0v2" /></svg></span>
          <span className="profile-label">{profileLabel}</span>
        </button>
        {open && <div id="profile-links" className="profile-dropdown">
          <p className="profile-identity">{user?.email ?? (zh ? '尚未登录' : 'Not signed in')}</p>
          <Link href="/settings/#account" onClick={() => setOpen(false)}>{zh ? (user ? '登录与安全' : '登录 / 注册') : (user ? 'Sign-in settings' : 'Sign in / Register')}</Link>
          <Link href="/account/" aria-current={active === 'account' || active === 'membership' ? 'page' : undefined} onClick={() => setOpen(false)}>{zh ? '个人中心' : 'My account'}</Link>
          <Link href="/settings/" aria-current={active === 'settings' ? 'page' : undefined} onClick={() => setOpen(false)}>{zh ? '偏好设置' : 'Preferences'}</Link>
        </div>}
      </div>
    </div>
    {zh && !hideRenewalReminder && <RenewalReminder />}
    <AccountButton language={language} recoveryOnly />
  </header>
}

'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { addPaperDraft, normalizePaper, paperServicePath, usePaperDrafts, type PaperSelection } from '@/lib/paperDrafts'
import type { DisplayLanguage } from '@/lib/types'
import { useAccount } from './AccountProvider'

export default function PaperRequestAction({ paper, language = 'zh' }: { paper: PaperSelection; language?: DisplayLanguage }) {
  const drafts = usePaperDrafts()
  const { syncReady } = useAccount()
  const [message, setMessage] = useState('')
  const item = normalizePaper(paper)
  const zh = language === 'zh'
  useEffect(() => {
    if (!message) return
    const timer = window.setTimeout(() => setMessage(''), 2300)
    return () => window.clearTimeout(timer)
  }, [message])
  if (!item) return null
  const saved = syncReady && drafts.some(draft => draft.key === item.key)
  const label = saved ? (zh ? '已存入，打开待申请' : 'Saved · Open pending papers') : (zh ? '存入待申请' : 'Save for request')
  return <span className="paper-request-action">
    {saved
      ? <Link href={paperServicePath} aria-label={label} title={label}><span aria-hidden="true">✓</span></Link>
      : <button type="button" aria-label={label} title={label} disabled={!syncReady} onClick={() => {
        const result = addPaperDraft(item)
        setMessage(result === 'full' ? (zh ? '待申请已满' : 'Pending papers are full') : (zh ? '已存入待申请' : 'Saved for request'))
      }}><span aria-hidden="true">+</span></button>}
    <span className={message ? 'paper-request-feedback' : 'sr-only'} role="status">{message}</span>
  </span>
}

'use client'

import Link from 'next/link'
import { useState } from 'react'
import { addPaperDraft, normalizePaper, paperServicePath, usePaperDrafts, type PaperSelection } from '@/lib/paperDrafts'
import type { DisplayLanguage } from '@/lib/types'

export default function PaperRequestAction({ paper, language = 'zh' }: { paper: PaperSelection; language?: DisplayLanguage }) {
  const drafts = usePaperDrafts()
  const [message, setMessage] = useState('')
  const item = normalizePaper(paper)
  const zh = language === 'zh'
  if (!item) return null
  return <span className="paper-request-action">
    {drafts.some(draft => draft.key === item.key)
      ? <Link href={paperServicePath}>{zh ? '已选 · 查看申请清单' : 'Selected · View list'}</Link>
      : <button type="button" onClick={() => {
        const status = addPaperDraft(item)
        setMessage(status === 'full' ? (zh ? '申请清单已满' : 'The list is full') : '')
      }}>{zh ? '加入论文申请' : 'Add to paper requests'}</button>}
    {message && <span role="status">{message}</span>}
  </span>
}

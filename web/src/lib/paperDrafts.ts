'use client'

import { useSyncExternalStore } from 'react'
import type { Region } from './types'

export type PaperSelection = { title: string; doi?: string | null; source?: string | null; region: Region }
export type PaperDraft = { key: string; title: string; doi: string | null; source: string | null; region: Region; translate: boolean }
export const paperServicePath = '/account/#account-deliveries'
const storageKey = 'ece-paper-drafts-v1'
const maxDrafts = 100
const empty: PaperDraft[] = []
const listeners = new Set<() => void>()
let drafts: PaperDraft[] | undefined

export function normalizePaper(input: PaperSelection, translate = false): PaperDraft | null {
  const title = input.title.trim().replace(/\s+/g, ' ').slice(0, 400)
  if (title.length < 3 || (input.region !== 'domestic' && input.region !== 'international')) return null
  const rawDoi = input.doi?.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
  const doi = rawDoi && rawDoi.length <= 200 && /^10\.[0-9]{4,9}\/\S+$/i.test(rawDoi) ? rawDoi : null
  const rawSource = input.source?.trim()
  let source: string | null = null
  if (rawSource && rawSource.length <= 2000 && /^https?:\/\//i.test(rawSource)) {
    try {
      const url = new URL(rawSource)
      if (!url.username && !url.password && url.href.length <= 2000) source = url.href
    } catch { /* The title and DOI still identify this paper. */ }
  }
  return { key: (doi || title).toLowerCase(), title, doi, source, region: input.region, translate }
}

function getDrafts() {
  if (drafts) return drafts
  if (typeof window === 'undefined') return empty
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(storageKey) ?? '[]')
    if (Array.isArray(saved)) {
      const valid = saved.slice(0, maxDrafts).flatMap(item => {
        if (typeof item?.title !== 'string') return []
        const paper = normalizePaper({ title: item.title, region: item.region, doi: typeof item.doi === 'string' ? item.doi : null, source: typeof item.source === 'string' ? item.source : null }, item.translate === true)
        return paper ? [paper] : []
      })
      return drafts = [...new Map(valid.map(item => [item.key, item])).values()]
    }
  } catch { /* A blocked or invalid store can fall back to this tab's memory. */ }
  return drafts = empty
}

function saveDrafts(next: PaperDraft[]) {
  drafts = next
  try { sessionStorage.setItem(storageKey, JSON.stringify(next)) } catch { /* Keep the draft in memory. */ }
  listeners.forEach(notify => notify())
}

function subscribe(notify: () => void) {
  listeners.add(notify)
  return () => { listeners.delete(notify) }
}

export function usePaperDrafts() {
  return useSyncExternalStore(subscribe, getDrafts, () => empty)
}

export function addPaperDraft(input: PaperSelection) {
  const paper = normalizePaper(input)
  if (!paper) return 'invalid'
  const current = getDrafts()
  if (current.some(item => item.key === paper.key)) return 'existing'
  if (current.length >= maxDrafts) return 'full'
  saveDrafts([...current, paper])
  return 'added'
}

export function setPaperTranslation(key: string, translate: boolean) {
  saveDrafts(getDrafts().map(item => item.key === key ? { ...item, translate } : item))
}

export function setPaperRegion(key: string, region: Region) {
  saveDrafts(getDrafts().map(item => item.key === key ? { ...item, region } : item))
}

export function removePaperDraft(key: string) {
  saveDrafts(getDrafts().filter(item => item.key !== key))
}

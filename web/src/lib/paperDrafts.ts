'use client'

import { useSyncExternalStore } from 'react'
import type { Region } from './types'

export type PaperSelection = { title: string; doi?: string | null; source?: string | null; region: Region }
export type PaperDraft = { key: string; title: string; doi: string | null; source: string | null; region: Region; translate: boolean; retrieveOriginal: boolean; selected: boolean }
export const paperServicePath = '/account/#account-deliveries'
export const PAPER_ARCHIVE_KEY = 'ece_pending_papers'
const legacyKey = 'ece-paper-drafts-v1'
const maxDrafts = 100
const empty: PaperDraft[] = []
const listeners = new Set<() => void>()
let drafts: PaperDraft[] | undefined
let cachedSource: string | null | undefined

export function normalizePaper(input: PaperSelection, translate = false, retrieveOriginal = true, selected = false): PaperDraft | null {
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
  return { key: (doi || title).toLowerCase(), title, doi, source, region: input.region, translate: translate || !retrieveOriginal, retrieveOriginal, selected }
}

function getDrafts() {
  if (typeof window === 'undefined') return empty
  try {
    const stored = localStorage.getItem(PAPER_ARCHIVE_KEY)
    const raw = stored ?? sessionStorage.getItem(legacyKey)
    if (cachedSource === raw && drafts) return drafts
    cachedSource = raw
    const saved: unknown = JSON.parse(raw ?? '[]')
    if (Array.isArray(saved)) {
      const valid = saved.slice(0, maxDrafts).flatMap(item => {
        if (typeof item?.title !== 'string') return []
        const paper = normalizePaper({ title: item.title, region: item.region, doi: typeof item.doi === 'string' ? item.doi : null, source: typeof item.source === 'string' ? item.source : null }, item.translate === true, item.retrieveOriginal !== false, stored === null || item.selected === true)
        return paper ? [paper] : []
      })
      return drafts = [...new Map(valid.map(item => [item.key, item])).values()]
    }
  } catch { return drafts ?? empty }
  return drafts = empty
}

function saveDrafts(next: PaperDraft[]) {
  drafts = next
  try {
    const serialized = JSON.stringify(next)
    localStorage.setItem(PAPER_ARCHIVE_KEY, serialized)
    cachedSource = serialized
    sessionStorage.removeItem(legacyKey)
  } catch { /* Keep the draft in memory. */ }
  listeners.forEach(notify => notify())
}

function subscribe(notify: () => void) {
  listeners.add(notify)
  const onStorage = (event: StorageEvent) => { if (!event.key || event.key === PAPER_ARCHIVE_KEY) notify() }
  window.addEventListener('storage', onStorage)
  return () => { listeners.delete(notify); window.removeEventListener('storage', onStorage) }
}

export function usePaperDrafts() {
  return useSyncExternalStore(subscribe, getDrafts, () => empty)
}

export function addPaperDraft(input: PaperSelection, selected = false) {
  const paper = normalizePaper(input, false, true, selected)
  if (!paper) return 'invalid'
  const current = getDrafts()
  if (current.some(item => item.key === paper.key)) return 'existing'
  if (current.length >= maxDrafts) return 'full'
  saveDrafts([...current, paper])
  return 'added'
}

export function setPaperSelection(key: string | null, selected: boolean) {
  saveDrafts(getDrafts().map(item => key === null || item.key === key ? { ...item, selected } : item))
}

export function setPaperTranslation(key: string, translate: boolean) {
  saveDrafts(getDrafts().map(item => item.key === key && item.retrieveOriginal ? { ...item, translate } : item))
}

export function setPaperRetrieval(key: string, retrieveOriginal: boolean) {
  saveDrafts(getDrafts().map(item => item.key === key ? { ...item, retrieveOriginal, translate: item.translate || !retrieveOriginal } : item))
}

export function setPaperRegion(key: string, region: Region) {
  saveDrafts(getDrafts().map(item => item.key === key ? { ...item, region } : item))
}

export function removePaperDraft(key: string) {
  saveDrafts(getDrafts().filter(item => item.key !== key))
}

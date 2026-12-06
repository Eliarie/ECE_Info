'use client'

import { isLocalDesignPreview, syncStorage } from './previewIsolation'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { useAccount } from '@/components/AccountProvider'

const BOOKMARK_DEVICE_KEY = 'bookmark_device_id'
const BOOKMARK_STORAGE_KEY = 'bookmarks'
// Local cache namespace; account login selects it before these hooks mount.
const BOOKMARK_SYNCED_DEVICE_KEY = 'bookmarks_synced_device'
export const INTEREST_SYNCED_DEVICE_KEY = 'digest_interests_synced_device'
export const RESEARCH_SYNCED_DEVICE_KEY = 'research_topics_synced_device'
const SYNCED_DEVICE_KEYS = [BOOKMARK_SYNCED_DEVICE_KEY, INTEREST_SYNCED_DEVICE_KEY, RESEARCH_SYNCED_DEVICE_KEY]
// 还没写进云端的收藏改动：文章 id → 收藏 / 取消收藏（离线或请求失败时留着，下次打开补传）
const BOOKMARK_PENDING_KEY = 'bookmarks_pending'
// 文章 id → 收藏时间（ISO）。云端有记录时以云端为准；新收藏先记本机时间
const BOOKMARK_SAVED_AT_KEY = 'bookmarks_saved_at'
const isMissingRpc = (error: { code?: string } | null) => error?.code === 'PGRST202'

type PendingChanges = Record<string, boolean>

const readJson = <T,>(key: string, fallback: T): T => {
  try {
    const saved = syncStorage.getItem(key)
    return saved ? (JSON.parse(saved) as T) : fallback
  } catch {
    return fallback
  }
}

const writeJson = (key: string, value: unknown) => {
  try { syncStorage.setItem(key, JSON.stringify(value)) } catch {}
}

export const getSyncedDeviceId = (key: string) => {
  try { return syncStorage.getItem(key) } catch { return null }
}

export const markSyncedDevice = (key: string, deviceId: string) => {
  try { syncStorage.setItem(key, deviceId) } catch {}
}

// Keep old anonymous links compatible. Signed-in accounts always retain their
// server-assigned namespace; account login is the only sync entry in the UI.
export const getBookmarkDeviceId = () => {
  const params = new URLSearchParams(window.location.search)
  const sharedId = isLocalDesignPreview() ? null : params.get('bookmark_sync')
  const owner = syncStorage.getItem('ece_data_owner')
  const signedIn = Boolean(owner && owner !== 'guest')
  if (!signedIn && sharedId && /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(sharedId)) {
    const previousId = syncStorage.getItem(BOOKMARK_DEVICE_KEY)
    if (previousId && previousId !== sharedId) {
      // 本机原来的数据属于旧同步码：记下来，收藏、兴趣和专题同步时会把它们并进新的同步组
      for (const key of SYNCED_DEVICE_KEYS) {
        if (!syncStorage.getItem(key)) syncStorage.setItem(key, previousId)
      }
    }
    syncStorage.setItem(BOOKMARK_DEVICE_KEY, sharedId)
    params.delete('bookmark_sync')
    const clean = `${window.location.pathname}${params.size ? `?${params}` : ''}${window.location.hash}`
    window.history.replaceState({}, '', clean)
  }
  let deviceId = syncStorage.getItem(BOOKMARK_DEVICE_KEY)
  if (!deviceId) {
    deviceId = crypto.randomUUID()
    syncStorage.setItem(BOOKMARK_DEVICE_KEY, deviceId)
  }
  return deviceId
}

// 速览页与全部文章页共用同一份收藏：本地立即生效，再与 Supabase 同步。
// 同步码对齐过之后以云端为准，这样在一台设备取消的收藏，另一台设备打开时也会消失；
// 只有第一次同步（含刚扫码加入）时，才把本机原有的收藏并进去。
export function useBookmarks(sourceClient: SupabaseClient | null) {
  const { syncReady } = useAccount()
  const client = isLocalDesignPreview() ? null : sourceClient
  const [bookmarks, setBookmarks] = useState<Set<string>>(new Set())
  const [savedAt, setSavedAt] = useState<Record<string, string>>({})
  const savedAtRef = useRef<Record<string, string>>({})
  const applySavedAt = useCallback((next: Record<string, string>) => {
    savedAtRef.current = next
    setSavedAt(next)
    writeJson(BOOKMARK_SAVED_AT_KEY, next)
  }, [])
  const bookmarksRef = useRef<Set<string>>(bookmarks)
  const deviceIdRef = useRef<string | null>(null)

  const applyBookmarks = useCallback((next: Set<string>) => {
    bookmarksRef.current = next
    setBookmarks(next)
    writeJson(BOOKMARK_STORAGE_KEY, Array.from(next))
  }, [])

  // 写一条改动到云端；成功且期间没被再次改动，才从待补传里移除
  const pushChange = useCallback(async (deviceId: string, articleId: string, saved: boolean) => {
    if (!client) return false
    const { error } = await client.rpc('set_article_saved', {
      p_device_id: deviceId,
      p_article_id: articleId,
      p_saved: saved,
    })
    if (error) {
      console.error('Supabase bookmark sync error:', error)
      return false
    }
    const pending = readJson<PendingChanges>(BOOKMARK_PENDING_KEY, {})
    if (pending[articleId] === saved) {
      delete pending[articleId]
      writeJson(BOOKMARK_PENDING_KEY, pending)
    }
    return true
  }, [client])

  useEffect(() => {
    if (!syncReady) return
    const localIds = readJson<string[]>(BOOKMARK_STORAGE_KEY, [])
    applyBookmarks(new Set(localIds))
    applySavedAt(readJson<Record<string, string>>(BOOKMARK_SAVED_AT_KEY, {}))

    let deviceId: string
    try {
      deviceId = getBookmarkDeviceId()
      deviceIdRef.current = deviceId
    } catch (error) {
      console.error('Bookmark device initialization error:', error)
      return
    }
    if (!client) return

    let cancelled = false
    const synchronizeBookmarks = async () => {
      try {
        const pending = readJson<PendingChanges>(BOOKMARK_PENDING_KEY, {})
        if (getSyncedDeviceId(BOOKMARK_SYNCED_DEVICE_KEY) !== deviceId) {
          // 第一次和这个同步码对齐：本机已有的收藏都要并进云端
          for (const id of localIds) if (!(id in pending)) pending[id] = true
          writeJson(BOOKMARK_PENDING_KEY, pending)
        }
        for (const [articleId, saved] of Object.entries(pending)) {
          if (cancelled) return
          await pushChange(deviceId, articleId, saved)
        }

        // 新接口带收藏时间；数据库还没升级时退回只读 id 的旧接口
        let rows: { article_id: string; saved_at?: string }[] | null = null
        const timed = await client.rpc('get_saved_articles_with_time', { p_device_id: deviceId })
        if (cancelled) return
        if (!timed.error) rows = timed.data ?? []
        else if (isMissingRpc(timed.error)) {
          const legacy = await client.rpc('get_saved_article_ids', { p_device_id: deviceId })
          if (cancelled) return
          if (legacy.error) { console.error('Supabase bookmark read error:', legacy.error); return }
          rows = legacy.data ?? []
        } else {
          console.error('Supabase bookmark read error:', timed.error)
          return
        }
        // 云端为准，再叠上还没补传成功的本地改动
        const next = new Set<string>((rows ?? []).map((row) => row.article_id))
        const times: Record<string, string> = {}
        for (const row of rows ?? []) {
          const time = row.saved_at ?? savedAtRef.current[row.article_id]
          if (time) times[row.article_id] = time
        }
        for (const [articleId, saved] of Object.entries(readJson<PendingChanges>(BOOKMARK_PENDING_KEY, {}))) {
          if (saved) next.add(articleId)
          else next.delete(articleId)
        }
        for (const id of next) if (!times[id] && savedAtRef.current[id]) times[id] = savedAtRef.current[id]
        applyBookmarks(next)
        applySavedAt(times)
        markSyncedDevice(BOOKMARK_SYNCED_DEVICE_KEY, deviceId)
      } catch (error) {
        console.error('Bookmark sync error:', error)
      }
    }
    void synchronizeBookmarks()
    return () => { cancelled = true }
  }, [syncReady, client, applyBookmarks, applySavedAt, pushChange])

  const toggleBookmark = useCallback((id: string) => {
    if (!syncReady) return
    const next = new Set(bookmarksRef.current)
    const shouldSave = !next.has(id)
    if (shouldSave) next.add(id)
    else next.delete(id)
    applyBookmarks(next)
    const times = { ...savedAtRef.current }
    if (shouldSave) times[id] = new Date().toISOString()
    else delete times[id]
    applySavedAt(times)

    const pending = readJson<PendingChanges>(BOOKMARK_PENDING_KEY, {})
    pending[id] = shouldSave
    writeJson(BOOKMARK_PENDING_KEY, pending)
    const deviceId = deviceIdRef.current
    if (deviceId) void pushChange(deviceId, id, shouldSave)
  }, [syncReady, applyBookmarks, applySavedAt, pushChange])

  // 批量取消收藏：本地立即生效；云端一次请求，失败的留在待补传里下次自动重试
  const removeBookmarks = useCallback(async (ids: string[]) => {
    if (!syncReady || ids.length === 0) return
    const next = new Set(bookmarksRef.current)
    const times = { ...savedAtRef.current }
    const pending = readJson<PendingChanges>(BOOKMARK_PENDING_KEY, {})
    for (const id of ids) { next.delete(id); delete times[id]; pending[id] = false }
    applyBookmarks(next)
    applySavedAt(times)
    writeJson(BOOKMARK_PENDING_KEY, pending)
    const deviceId = deviceIdRef.current
    if (!client || !deviceId) return
    for (let from = 0; from < ids.length; from += 500) {
      const chunk = ids.slice(from, from + 500)
      const { error } = await client.rpc('remove_saved_articles', { p_device_id: deviceId, p_article_ids: chunk })
      if (!error) {
        const latest = readJson<PendingChanges>(BOOKMARK_PENDING_KEY, {})
        for (const id of chunk) if (latest[id] === false) delete latest[id]
        writeJson(BOOKMARK_PENDING_KEY, latest)
      } else if (isMissingRpc(error)) {
        for (const id of chunk) await pushChange(deviceId, id, false)
      } else {
        console.error('Supabase bookmark batch remove error:', error)
      }
    }
  }, [syncReady, client, applyBookmarks, applySavedAt, pushChange])

  return { bookmarks, savedAt, toggleBookmark, removeBookmarks, syncReady }
}

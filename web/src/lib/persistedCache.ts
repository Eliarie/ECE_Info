// 首屏内容存一份在本机：再次打开先显示上次的内容，后台再取新的（数据库在境外，国内一趟要 1-3 秒）。
// 每个名字只存一份，带归属账号；换账号或退出后，第一次读取就把旧账号的内容删掉，绝不给别的账号看。
// 只是显示加速：权益仍以服务器为准，后台取回后立即替换。

const PREFIX = 'ece_page_cache:'
export const PERSISTED_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000

type Stored<T> = { owner: string; version: number; at: number; value: T }
type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

const defaultStorage = (): StorageLike | null => {
  try { return typeof localStorage === 'undefined' ? null : localStorage } catch { return null }
}

export function readPersisted<T>(name: string, owner: string, version: number,
  storage: StorageLike | null = defaultStorage(), now = Date.now()): T | undefined {
  if (!storage) return undefined
  try {
    const raw = storage.getItem(PREFIX + name)
    if (!raw) return undefined
    const stored = JSON.parse(raw) as Stored<T>
    if (stored?.owner !== owner || stored.version !== version || !(now - stored.at < PERSISTED_MAX_AGE_MS)) {
      storage.removeItem(PREFIX + name)
      return undefined
    }
    return stored.value
  } catch {
    try { storage.removeItem(PREFIX + name) } catch { /* ignore */ }
    return undefined
  }
}

export function writePersisted<T>(name: string, owner: string, version: number, value: T,
  storage: StorageLike | null = defaultStorage(), now = Date.now()): void {
  if (!storage) return
  const stored: Stored<T> = { owner, version, at: now, value }
  try { storage.setItem(PREFIX + name, JSON.stringify(stored)) }
  catch { try { storage.removeItem(PREFIX + name) } catch { /* quota or private mode: just skip */ } }
}

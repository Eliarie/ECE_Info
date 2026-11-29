// 页面之间共享的数据缓存（只在本次浏览的内存里，刷新页面即清空）。
// 数据库在境外，国内每个请求要 1-3 秒；切换栏目时先显示上次取到的结果，
// 再在后台刷新，避免每次点导航都从「加载中」开始等。

type Entry = { at: number; value?: unknown; promise?: Promise<unknown> }

const store = new Map<string, Entry>()

/** 已缓存的值（不论新旧），没有则 undefined。 */
export function peekCached<T>(key: string): T | undefined {
  return store.get(key)?.value as T | undefined
}

/** 缓存是否在 maxAgeMs 内取到过。 */
export function isFresh(key: string, maxAgeMs: number): boolean {
  const entry = store.get(key)
  return Boolean(entry && entry.value !== undefined && Date.now() - entry.at < maxAgeMs)
}

/** 取数据：同一个 key 同时只发一个请求；成功后写入缓存，失败不覆盖旧值。 */
export function loadCached<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
  const entry = store.get(key)
  if (entry?.promise) return entry.promise as Promise<T>
  const promise = fetcher().then(
    (value) => { store.set(key, { at: Date.now(), value }); return value },
    (error) => {
      const current = store.get(key)
      if (current?.promise === promise) store.set(key, { at: current.at, value: current.value })
      throw error
    },
  )
  store.set(key, { at: entry?.at ?? 0, value: entry?.value, promise })
  return promise
}

/** 空闲时预取，不影响当前页面。 */
export function prefetchCached<T>(key: string, fetcher: () => Promise<T>, maxAgeMs: number): void {
  if (isFresh(key, maxAgeMs) || store.get(key)?.promise) return
  const run = () => { loadCached(key, fetcher).catch(() => undefined) }
  const idle = (globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback
  if (idle) idle(run, { timeout: 3000 })
  else setTimeout(run, 1200)
}

export function clearCached(prefix = ''): void {
  for (const key of Array.from(store.keys())) if (key.startsWith(prefix)) store.delete(key)
}

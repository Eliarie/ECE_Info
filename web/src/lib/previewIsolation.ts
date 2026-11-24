import { isLocalPreviewHost } from './planExperience'

export const isLocalDesignPreview = () => typeof window !== 'undefined' && isLocalPreviewHost(window.location.hostname)
const keyFor = (key: string) => isLocalDesignPreview() ? `ece_design_preview:${key}` : key

/** Demonstration activity must never enter a real account's pending sync queue. */
export const syncStorage = {
  getItem: (key: string) => localStorage.getItem(keyFor(key)),
  setItem: (key: string, value: string) => localStorage.setItem(keyFor(key), value),
  removeItem: (key: string) => localStorage.removeItem(keyFor(key)),
}

export function allowsPreviewRequest(input: RequestInfo | URL, init?: RequestInit): boolean {
  try {
    const request = typeof Request !== 'undefined' && input instanceof Request ? input : null
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase()
    const url = new URL(request ? request.url : String(input))
    // RPC names cannot be used to infer safety; even get_* can initialize data.
    return ['GET', 'HEAD'].includes(method) && /^\/rest\/v1\/(articles|sources|weekly_digests)$/.test(url.pathname)
  } catch { return false }
}

export const previewReadOnlyFetch: typeof fetch = (input, init) => allowsPreviewRequest(input, init)
  ? fetch(input, init)
  : Promise.resolve(new Response(JSON.stringify({ message: '本地设计预览不会发送账号或数据变更。', code: 'LOCAL_PREVIEW_READ_ONLY' }), { status: 403, headers: { 'Content-Type': 'application/json' } }))

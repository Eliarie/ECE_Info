import { isLocalDesignPreview } from './previewIsolation'

export async function readPublicSnapshot<T>(section: 'articles' | 'weekly'): Promise<T | null> {
  if (typeof window === 'undefined' || isLocalDesignPreview() || process.env.NEXT_PUBLIC_BASE_PATH) return null
  try {
    const response = await fetch(`/api/public-reading/${section}/`, {
      credentials: 'omit',
      signal: AbortSignal.timeout(4_000),
    })
    return response.ok ? await response.json() as T : null
  } catch { return null }
}

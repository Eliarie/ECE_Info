import { createClient } from '@supabase/supabase-js'
import { isLocalDesignPreview, previewReadOnlyFetch } from './previewIsolation'

const url = process.env.NEXT_PUBLIC_SUPABASE_URL
const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY

// All pages and account controls share one session and refresh timer.
export const browserClient = url && key ? createClient(url, key, isLocalDesignPreview() ? {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  global: { fetch: previewReadOnlyFetch },
} : undefined) : null

// Public reads do not wait on authentication or use a signed-in user's token.
export const publicBrowserClient = isLocalDesignPreview() ? browserClient : url && key
  ? createClient(url, key, { accessToken: async () => null })
  : null

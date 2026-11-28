'use client'

import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { useSitePreferences } from './SitePreferences'
import { initialPreviewPlan, isLocalPreviewHost, isPreviewPlan, type PreviewPlan } from '@/lib/planExperience'

const STORAGE_KEY = 'ece_design_preview_plan'
type PreviewContext = { enabled: boolean; plan: PreviewPlan; setPlan: (plan: PreviewPlan) => void }
const Context = createContext<PreviewContext>({ enabled: false, plan: 'free', setPlan: () => {} })

export const usePlanPreview = () => useContext(Context)

export default function PlanPreviewProvider({ children }: { children: React.ReactNode }) {
  const { language } = useSitePreferences()
  const en = language === 'en'
  const [enabled, setEnabled] = useState(false)
  const [plan, updatePlan] = useState<PreviewPlan>('free')
  const [resolved, setResolved] = useState(false)

  useEffect(() => {
    if (!isLocalPreviewHost(window.location.hostname)) { setResolved(true); return }
    let saved: string | null = null
    try { saved = window.sessionStorage.getItem(STORAGE_KEY) } catch { /* Preview also works without storage. */ }
    const initial = initialPreviewPlan(window.location.search, saved)
    updatePlan(initial)
    setEnabled(true)
    setResolved(true)
    try { window.sessionStorage.setItem(STORAGE_KEY, initial) } catch { /* Keep the in-memory selection. */ }
  }, [])

  const setPlan = useCallback((next: PreviewPlan) => {
    if (!enabled || !isLocalPreviewHost(window.location.hostname) || !isPreviewPlan(next)) return
    updatePlan(next)
    try { window.sessionStorage.setItem(STORAGE_KEY, next) } catch { /* Keep the in-memory selection. */ }
  }, [enabled])

  return (
    <Context.Provider value={{ enabled, plan, setPlan }}>
      {resolved ? children : <div role="status" className="px-4 py-12 text-center text-sm text-gray-600">{en ? 'Loading…' : '正在加载…'}</div>}
    </Context.Provider>
  )
}

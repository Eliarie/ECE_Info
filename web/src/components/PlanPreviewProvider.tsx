'use client'

import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { useSitePreferences } from './SitePreferences'
import { initialPreviewPlan, isLocalPreviewHost, isPreviewPlan, PLAN_EXPERIENCE, PREVIEW_PLANS, type PreviewPlan } from '@/lib/planExperience'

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
      {enabled && (
        <aside aria-label={en ? 'Local identity preview' : '本地身份预览'} className="identity-preview-bar px-4 py-2" style={{ background: '#f7f7f7', borderColor: '#e5e5e5', color: '#262626' }}>
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-semibold">{en ? 'Local design preview' : '本地设计预览'}</p>
              <p className="identity-preview-description text-xs leading-relaxed" style={{ color: '#626262' }}>{en ? 'Switch the experience below. Your real account and membership are unaffected.' : '切换下方身份体验，不影响真实账号与会员权益。'}</p>
            </div>
            <div role="group" aria-label={en ? 'Preview identity' : '预览身份'} className="flex flex-wrap gap-2">
              {PREVIEW_PLANS.map((option) => (
                <button key={option} type="button" aria-pressed={plan === option} onClick={() => setPlan(option)}
                  className="min-h-[40px] rounded-full border px-3 py-2 text-xs font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-900"
                  style={{ background: plan === option ? '#292929' : '#ffffff', color: plan === option ? '#ffffff' : '#454545', borderColor: plan === option ? '#292929' : '#d8d8d8' }}>
                  {en ? PLAN_EXPERIENCE[option].nameEn : PLAN_EXPERIENCE[option].nameZh}
                  {option !== 'free' && <span className="ml-1 opacity-80">¥{(PLAN_EXPERIENCE[option].monthlyPriceCents / 100).toFixed(2)}{en ? '/mo' : '/月'}</span>}
                </button>
              ))}
            </div>
          </div>
        </aside>
      )}
      {resolved ? children : <div role="status" className="px-4 py-12 text-center text-sm text-gray-600">{en ? 'Loading…' : '正在加载…'}</div>}
    </Context.Provider>
  )
}

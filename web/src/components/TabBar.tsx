'use client'

import { getModuleLabel, getRegionLabel } from '@/lib/i18n'
import type { DisplayLanguage, Module, Region } from '@/lib/types'

const MODULES: Module[] = ['research_frontier', 'research_practice', 'policy']

const REGIONS: Region[] = ['international', 'domestic']

interface Props {
  module: Module
  region: Region
  language: DisplayLanguage
  onModuleChange: (m: Module) => void
  onRegionChange: (r: Region) => void
}

// One row, one visual language: content type on the left as text tabs, region
// on the right as a small segmented switch. No extra divider or pill styles.
export default function TabBar({ module, region, language, onModuleChange, onRegionChange }: Props) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="flex gap-1" role="group" aria-label={language === 'zh' ? '内容类型' : 'Content type'}>
        {MODULES.map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={module === m}
            onClick={() => onModuleChange(m)}
            className={`min-h-10 whitespace-nowrap rounded-lg px-2.5 text-sm transition-colors sm:px-3 ${
              module === m
                ? 'bg-gray-100 font-semibold text-gray-900'
                : 'text-gray-500 hover:text-gray-900'
            }`}
          >
            {getModuleLabel(m, language)}
          </button>
        ))}
      </div>
      <div className="flex flex-shrink-0 rounded-lg bg-gray-100 p-0.5" role="group" aria-label={language === 'zh' ? '地区' : 'Region'}>
        {REGIONS.map((r) => (
          <button
            key={r}
            type="button"
            aria-pressed={region === r}
            onClick={() => onRegionChange(r)}
            className={`min-h-9 rounded-md px-3 text-xs transition-colors ${
              region === r
                ? 'bg-white font-semibold text-gray-900 shadow-sm'
                : 'text-gray-500 hover:text-gray-900'
            }`}
          >
            {getRegionLabel(r, language)}
          </button>
        ))}
      </div>
    </div>
  )
}

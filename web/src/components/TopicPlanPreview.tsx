'use client'

import { useId, useState } from 'react'
import { usePlanPreview } from './PlanPreviewProvider'
import { useSitePreferences } from './SitePreferences'
import { hasTopicTracking, PLAN_EXPERIENCE } from '@/lib/planExperience'

const EXAMPLE_TOPICS = [
  { id: 'peers', zh: '游戏中的同伴互动', en: 'Peer interaction during play' },
  { id: 'outdoors', zh: '幼儿户外活动', en: 'Outdoor activity in early childhood' },
]
const buttonClass = 'min-h-[44px] rounded-full border px-4 py-2 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-900'

export default function TopicPlanPreview() {
  const { enabled, plan, setPlan } = usePlanPreview()
  const { language } = useSitePreferences()
  const en = language === 'en'
  const inputId = useId()
  const [topics, setTopics] = useState(EXAMPLE_TOPICS)
  const [draft, setDraft] = useState('')
  const [notice, setNotice] = useState('')
  const [reminderOpen, setReminderOpen] = useState(false)
  const limit = PLAN_EXPERIENCE.topic.topicLimit
  if (!enabled) return null

  const addTopic = (event: React.FormEvent) => {
    event.preventDefault()
    const title = draft.trim().replace(/\s+/g, ' ')
    if (!title) { setNotice(en ? 'Enter a topic first.' : '请先填写一个主题。'); return }
    if (topics.length >= limit) { setNotice(en ? 'All 3 example slots are occupied. Remove a topic to add another.' : '3 个示例位置已满，移除一个主题后即可添加。'); return }
    if (topics.some((topic) => topic.zh.toLocaleLowerCase() === title.toLocaleLowerCase() || topic.en.toLocaleLowerCase() === title.toLocaleLowerCase())) {
      setNotice(en ? 'This topic is already in the example list.' : '示例列表中已有这个主题。'); return
    }
    setTopics((current) => [...current, { id: `custom-${Date.now()}`, zh: title, en: title }])
    setDraft('')
    setNotice(en ? 'Example topic added.' : '已添加示例主题。')
  }

  return (
    <details className="topic-preview-card">
      <summary className="topic-preview-summary"><span><strong>{en ? 'Ongoing topic tracking' : '持续追踪研究问题'}</strong><span>{en ? 'Pro · up to 3 topics · local example' : 'Pro · 最多 3 个主题 · 本地示例'}</span></span><span className="topic-preview-action">{en ? 'View workspace' : '查看工作区'} <span aria-hidden="true">⌄</span></span></summary>
      <div className="topic-preview-body">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="mb-2 text-xs font-semibold" style={{ color: '#666666' }}>{en ? 'LOCAL EXAMPLE · TOPIC TRACKING' : '本地示例 · 持续追踪'}</p>
          <h2 id={`${inputId}-title`} className="text-xl font-semibold">{en ? 'My tracked topics' : '我的追踪主题'}</h2>
        </div>
        {hasTopicTracking(plan) && <span className="rounded-full border px-3 py-1 text-sm" style={{ borderColor: '#d8d8d8' }}>{en ? `${topics.length} / ${limit} example slots` : `${topics.length} / ${limit} 个示例位置`}</span>}
      </div>
      <p className="mt-3 text-sm leading-relaxed" style={{ color: '#5c5c5c' }}>{en ? 'Research search remains available to every reader. Pro adds up to 3 ongoing topics and weekly additions.' : '每位读者都可以使用研究检索。Pro 可持续追踪最多 3 个主题，查看每周增量。'}</p>
      {!hasTopicTracking(plan) ? (
        <div className="mt-5 rounded-xl border p-4" style={{ borderColor: '#e5e5e5', background: '#f8f8f8' }}>
          <p className="text-sm font-medium">{en ? 'Ongoing tracking is included with Pro' : '持续追踪属于 Pro 权益'}</p>
          <p className="mt-2 text-sm leading-relaxed" style={{ color: '#5c5c5c' }}>{en ? (plan === 'weekly' ? 'Plus includes full and past weekly reports. Preview Pro to try the three-topic workspace.' : 'Free reading includes abstracts, sources, favorites, and public full-text links. Preview Pro to try ongoing tracking.') : (plan === 'weekly' ? 'Plus 可阅读完整与历史周报。切换为 Pro，试试三个主题位置的使用方式。' : '免费阅读可查看摘要、来源、收藏及公开原文入口。切换为 Pro，试试持续追踪。')}</p>
          <button type="button" onClick={() => setPlan('topic')} className={`${buttonClass} mt-4`} style={{ background: '#292929', borderColor: '#292929', color: '#fff' }}>{en ? 'Preview Pro' : '预览 Pro'}</button>
        </div>
      ) : (
        <>
          <p className="mt-4 text-xs leading-relaxed" style={{ color: '#666666' }}>{en ? 'Example topics only. Changes stay in this page session; no real topics are saved and no literature updates are requested.' : '以下均为示例主题，操作仅在当前页面演示；不会保存真实主题，也不会请求论文更新。'}</p>
          {topics.length === 0 ? (
            <div className="mt-4 rounded-xl border border-dashed p-5 text-sm leading-relaxed" style={{ borderColor: '#d0d0d0' }}>{en ? 'Your example list is empty. Add a question you would like to keep following.' : '示例列表还没有主题。添加一个想持续了解的问题，看看它将如何呈现。'}</div>
          ) : (
            <ul className="mt-4 space-y-3">
              {topics.map((topic) => (
                <li key={topic.id} className="flex flex-wrap items-start justify-between gap-3 rounded-xl border p-4" style={{ borderColor: '#e5e5e5' }}>
                  <div className="min-w-0 flex-1 break-words">
                    <h3 className="font-medium">{en ? topic.en : topic.zh}</h3>
                    <p className="mt-1 text-xs leading-relaxed" style={{ color: '#666666' }}>{en ? 'Example · weekly additions would appear here' : '示例 · 每周新增资料将在这里汇总'}</p>
                  </div>
                  <button type="button" onClick={() => { setTopics((current) => current.filter((item) => item.id !== topic.id)); setNotice(en ? 'Example topic removed. A slot is available.' : '已移除示例主题，空出了一个位置。') }} aria-label={en ? `Remove example topic: ${topic.en}` : `移除示例主题：${topic.zh}`} className="min-h-[44px] shrink-0 rounded-lg px-3 text-sm underline underline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-gray-900">{en ? 'Remove' : '移除'}</button>
                </li>
              ))}
            </ul>
          )}
          <form onSubmit={addTopic} className="mt-5">
            <label htmlFor={inputId} className="block text-sm font-medium">{en ? 'Add an example topic' : '添加示例主题'}</label>
            <div className="mt-2 flex flex-wrap gap-2">
              <input id={inputId} value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={80} disabled={topics.length >= limit} placeholder={en ? 'A question you care about' : '写下你关心的研究问题'} className="min-h-[44px] min-w-0 flex-1 rounded-xl border bg-white px-3 py-2 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-gray-900 disabled:bg-gray-100" style={{ borderColor: '#d0d0d0', flexBasis: '220px' }} />
              <button type="submit" disabled={topics.length >= limit} className={`${buttonClass} disabled:cursor-not-allowed disabled:opacity-50`} style={{ background: '#292929', borderColor: '#292929', color: '#fff' }}>{en ? 'Add topic' : '添加主题'}</button>
            </div>
            {topics.length >= limit && <p className="mt-2 text-sm" style={{ color: '#555555' }}>{en ? 'All 3 slots are occupied. Remove a topic to make room.' : '3 个位置已满。移除一个主题后，可以添加新的主题。'}</p>}
            <p role="status" className="mt-2 min-h-[20px] text-xs leading-relaxed" style={{ color: '#5c5c5c' }}>{notice}</p>
          </form>
          <div className="mt-2 rounded-xl p-4" style={{ background: '#f5f5f5' }}>
            <button type="button" aria-expanded={reminderOpen} aria-controls={`${inputId}-reminder`} onClick={() => setReminderOpen((open) => !open)} className="min-h-[44px] text-left text-sm font-medium underline underline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-gray-900">{en ? 'See an example update reminder' : '查看新增资料提醒示例'}</button>
            {reminderOpen && <p id={`${inputId}-reminder`} className="mt-2 text-sm leading-relaxed" style={{ color: '#5c5c5c' }}>{en ? 'Example reminder: When new material is available, you can open the topic to see the additions and their sources. This is a demonstration, not a live update.' : '提醒示例：有新增资料时，可打开主题查看本周增量与文献来源。这是一条演示提醒，不代表已有真实更新。'}</p>}
          </div>
        </>
      )}
      </div>
    </details>
  )
}

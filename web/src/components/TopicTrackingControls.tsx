'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { browserClient } from '@/lib/browserClient'
import { useAccount } from './AccountProvider'
import { usePlanPreview } from './PlanPreviewProvider'

type Tracking = {
  topic: string; enabled: boolean; paused: boolean; last_checked_at: string | null
  next_check_at: string; last_new_count: number; last_error_code: string | null
}
type Summary = { active_count: number; limit: number; entitled: boolean; topics: Tracking[] }
const button = 'min-h-[44px] rounded-full border border-gray-300 px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-900 disabled:opacity-50'
const date = (value: string) => new Date(value).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

/** Preview never mounts the authenticated child or starts its requests. */
export default function TopicTrackingControls({ topic }: { topic?: string }) {
  const preview = usePlanPreview()
  return preview.enabled ? null : <AuthenticatedTracking topic={topic} />
}

function AuthenticatedTracking({ topic }: { topic?: string }) {
  const { user } = useAccount()
  const [summary, setSummary] = useState<Summary | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const reload = useCallback(async () => {
    if (!user || !browserClient) return
    setLoading(true)
    setError('')
    try {
      const result = await browserClient.rpc('list_my_topic_tracking')
      if (result.error) throw result.error
      setSummary(result.data as Summary)
    } catch { setError('暂时无法读取追踪状态，请重试。') }
    finally { setLoading(false) }
  }, [user])
  useEffect(() => { void reload() }, [reload])

  const toggle = async (name: string, enabled: boolean) => {
    if (!browserClient || busy) return
    setBusy(true)
    setError('')
    try {
      const result = await browserClient.rpc('set_topic_tracking', { p_topic: name, p_enabled: enabled })
      if (result.error) {
        const message = result.error.message
        if (message.includes('At most 3')) throw new Error('3 个追踪位置已满，请先停止一个主题。')
        if (message.includes('Save a research')) throw new Error('请先完成检索并等待主题保存到账号，再开启追踪。')
        if (message.includes('membership required')) throw new Error('开启追踪需要有效的 Pro 或最高档试用权益。')
        throw new Error('设置未能保存，请重试。')
      }
      setSummary(result.data as Summary)
    } catch (cause) { setError(cause instanceof Error ? cause.message : '设置未能保存，请重试。') }
    finally { setBusy(false) }
  }
  const rows = topic ? (summary?.topics.filter((row) => row.topic === topic) ?? []) : (summary?.topics ?? [])
  return (
    <section className="my-5 rounded-2xl border border-gray-200 bg-white p-5 text-gray-900" aria-label="持续追踪">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-semibold">持续追踪</h3>
        {summary && <span className="text-sm text-gray-600">{summary.active_count} / {summary.limit} 个位置</span>}
      </div>
      <p className="mt-2 text-sm leading-relaxed text-gray-600">每周沿用已保存的检索式查找新增文献。自动更新不生成翻译或综述，可在主题中手动补全。</p>
      {!user ? <p className="mt-3 text-sm"><Link href="/settings/" className="underline underline-offset-4">登录或注册账号</Link>后查看 Pro 与试用权益。</p> : <>
        {loading && <p role="status" className="mt-3 text-sm text-gray-600">正在读取追踪状态…</p>}
        {summary && !summary.entitled && <p className="mt-3 text-sm text-gray-600">持续追踪需要有效的 Pro 或最高档试用权益。到期后自动暂停，已保存的主题和文章仍可查看。</p>}
        {rows.length > 0 ? <ul className="mt-4 space-y-4">{rows.map((row) => <li key={row.topic} className="rounded-xl border border-gray-200 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 break-words">
              <p className="font-medium">{row.topic}</p>
              <p className="mt-1 text-sm text-gray-600">{row.paused ? '权益到期或服务暂停，自动更新已暂停' : row.enabled ? '正在追踪' : '已停止追踪'}</p>
            </div>
            <button type="button" className={button} disabled={busy || (!row.enabled && !summary?.entitled)} onClick={() => void toggle(row.topic, !row.enabled)}>{row.enabled ? '停止追踪' : '恢复追踪'}</button>
          </div>
          <p className="mt-3 text-xs leading-relaxed text-gray-600">{row.last_checked_at ? `上次成功检查 ${date(row.last_checked_at)} · 新增 ${row.last_new_count} 篇` : '尚未完成首次检查'}{row.enabled && !row.paused ? ` · 下次检查 ${date(row.next_check_at)} 起，由每日任务执行` : ''}</p>
          {row.last_error_code && <p role="status" className="mt-2 text-sm text-rose-700">{row.last_error_code === 'invalid_saved_search' ? '已保存的检索式无效，请重新检索并保存。' : '最近一次文献库检查失败，原有内容已保留。每日任务会重试。'}</p>}
        </li>)}</ul> : summary && <div className="mt-4">
          <p className="text-sm text-gray-600">{topic ? '此主题尚未开启持续追踪。' : '尚未追踪主题。请在专题研究中选择已保存的主题。'}</p>
          {topic && <button type="button" className={`${button} mt-3`} disabled={busy || !summary.entitled || summary.active_count >= summary.limit} onClick={() => void toggle(topic, true)}>每周追踪此主题</button>}
          {!topic && <Link href="/research/" className="mt-3 inline-block text-sm underline underline-offset-4">选择研究主题</Link>}
        </div>}
        {error && <p role="alert" className="mt-3 text-sm text-rose-700">{error}</p>}
        <button type="button" disabled={loading || busy} className={`${button} mt-4`} onClick={() => void reload()}>{error ? '重试读取状态' : '刷新状态'}</button>
      </>}
    </section>
  )
}

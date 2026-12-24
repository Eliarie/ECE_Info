'use client'

import Link from 'next/link'
import { createClient } from '@supabase/supabase-js'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { browserClient } from '@/lib/browserClient'
import { DOCUMENT_BUCKET, DOCUMENT_MAX_BYTES, canDownloadDocument, documentPath, documentServiceError, signedDocumentDownload, type DocumentKind, type DocumentRequest } from '@/lib/documentDelivery'
import { useAccount } from './AccountProvider'
import { usePlanPreview } from './PlanPreviewProvider'
import { removePaperDraft, usePaperDrafts, type PaperDraft } from '@/lib/paperDrafts'
import PaperApplicationList from './PaperApplicationList'
import styles from './DocumentServicePanel.module.css'

const statusLabels: Record<DocumentRequest['status'], string> = {
  submitted: '已申请 · 等待核验', processing: '查找 / 整理中',
  ready_awaiting_payment: '文件已备好 · 等待支付接入', ready: '可下载', failed: '未能交付',
}
const money = (cents: number) => `¥${(cents / 100).toFixed(2)}`

function AdminControls({ request, refresh, enabled }: { request: DocumentRequest; refresh: () => Promise<void>; enabled: boolean }) {
  const [free, setFree] = useState(request.free_original)
  const [waiver, setWaiver] = useState(request.fee_waiver)
  const [note, setNote] = useState(request.note)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { setFree(request.free_original); setWaiver(request.fee_waiver); setNote(request.note) }, [request.free_original, request.fee_waiver, request.note])
  const editable = ['submitted', 'processing', 'failed'].includes(request.status)
  async function action(name: string, args: Record<string, unknown>) {
    if (!browserClient || busy || !enabled) return
    setBusy(true); setError('')
    try {
      const result = await browserClient.rpc(name, { p_request_id: request.id, ...args })
      if (result.error) throw result.error
      await refresh()
    } catch (err) { setError(documentServiceError(err)) } finally { setBusy(false) }
  }
  async function upload(file: File | undefined, kind: DocumentKind) {
    if (!file || !browserClient || busy || !enabled) return
    const mime = kind === 'original' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    const extension = kind === 'original' ? '.pdf' : '.docx'
    if (!file.name.toLowerCase().endsWith(extension) || file.size === 0 || file.size > DOCUMENT_MAX_BYTES || (file.type && file.type !== mime)) {
      setError(`请选择非空的 ${extension} 文件，最大 8 MB。`); return
    }
    setBusy(true); setError('')
    try {
      const result = await browserClient.storage.from(DOCUMENT_BUCKET).upload(documentPath(request, kind), file, { contentType: mime, upsert: true, cacheControl: '0' })
      if (result.error) throw result.error
      await refresh()
    } catch (err) { setError(documentServiceError(err)) } finally { setBusy(false) }
  }
  return <div className={styles.admin} aria-label="管理员处理">
    <p className={styles.note}>账号 {request.owner_id} · 申请 {request.id}</p>
    {editable ? <>
      <label className={styles.checkbox}><input type="checkbox" checked={free} disabled={busy || !enabled} onChange={event => setFree(event.target.checked)} />已核实为免费公开原文（仅免原文获取费）</label>
      <label className={styles.checkbox}><input type="checkbox" checked={waiver} disabled={busy || !enabled} onChange={event => setWaiver(event.target.checked)} />站方明确免除本次全部费用</label>
      <label>处理说明（用户可见；免费或失败时请说明原因）<textarea maxLength={1000} value={note} disabled={busy || !enabled} onChange={event => setNote(event.target.value)} /></label>
      <button type="button" className={styles.button} disabled={busy || !enabled || ((free || waiver) && note.trim().length < 3)} onClick={() => void action('admin_prepare_document_request', { p_free_original: free, p_fee_waiver: waiver, p_note: note })}>开始处理 / 保存费用说明</button>
      {request.status === 'processing' && <>
        <p className={styles.note}>请先人工打开并核对原文与中文 Word。上传只检查类型与大小，不证明全文可读、翻译完整或版权许可。扫描件、复杂公式及超长文需另行核验。修改费用说明后先保存，再完成交付。</p>
        <label>原文 PDF · {request.original_ready ? '已上传' : '未上传'}<input type="file" accept=".pdf,application/pdf" disabled={busy || !enabled} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; void upload(file, 'original') }} /></label>
        {request.translate && <label>中文可编辑 Word · {request.translation_ready ? '已上传' : '未上传'}<input type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" disabled={busy || !enabled} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; void upload(file, 'translation') }} /></label>}
        <button type="button" className={styles.primary} disabled={busy || !enabled || !request.original_ready || (request.translate && !request.translation_ready) || free !== request.free_original || waiver !== request.fee_waiver || note.trim() !== request.note} onClick={() => void action('admin_finish_document_request', {})}>确认文件已核对，完成整理</button>
      </>}
      {request.status !== 'failed' && <button type="button" className={styles.button} disabled={busy || !enabled || note.trim().length < 3} onClick={() => void action('admin_fail_document_request', { p_note: note })}>记录未能交付（不扣费）</button>}
    </> : <p className={styles.note}>本申请已结束整理。收费文件继续保留，等待支付接入；这里没有确认收款或解锁付费文件的按钮。</p>}
    {busy && <p role="status" className={styles.note}>正在保存，请稍候…</p>}{error && <p role="alert" className={styles.error}>{error}</p>}
  </div>
}

function RequestItem({ request, admin, enabled, refresh }: { request: DocumentRequest; admin: boolean; enabled: boolean; refresh: () => Promise<void> }) {
  const [busy, setBusy] = useState<DocumentKind | null>(null)
  const [downloadLink, setDownloadLink] = useState<{ kind: DocumentKind; url: string } | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!downloadLink) return
    const timer = window.setTimeout(() => setDownloadLink(null), 60000)
    return () => window.clearTimeout(timer)
  }, [downloadLink])
  async function download(kind: DocumentKind) {
    if (!browserClient || busy || !enabled) return
    setBusy(kind); setError('')
    try {
      const url = await signedDocumentDownload(browserClient, request, kind)
      setDownloadLink({ kind, url })
    } catch (err) { setError(documentServiceError(err)) } finally { setBusy(null) }
  }
  return <article className={styles.item}>
    <div className={styles.heading}><span className={styles.status}>{statusLabels[request.status]}</span><span className={styles.meta}>{new Date(request.created_at).toLocaleDateString('zh-CN')}</span></div>
    <h4>{request.title}</h4>
    <p className={styles.note}>{request.region === 'domestic' ? '国内' : '国外'}原文{request.translate ? ' + 英文译中文 Word' : ''} · {request.status === 'ready' ? '本次免费交付' : `单篇参考 ${money(request.amount_cents)}`}</p>
    {request.doi && <p className={styles.note}>DOI：{request.doi}</p>}
    {request.source_url && /^https?:\/\//i.test(request.source_url) && <a href={request.source_url} target="_blank" rel="noopener noreferrer" className={styles.link}>打开原始来源</a>}
    {request.note && <p className={styles.note}>处理说明：{request.note}</p>}
    {request.status === 'ready_awaiting_payment' && <p className={styles.note}>文件已整理，收费部分等待支付接入。当前不会收款或扣除额度；{request.free_original ? '免费公开原文可直接下载，中文 Word 仍待支付接入。' : '付费文件尚不能下载。'}</p>}
    {request.status === 'failed' && <p className={styles.note}>未能交付，不收费、不扣额度。可核对资料后重新申请。</p>}
    <div className={styles.actions} style={{ marginTop: 12, justifyContent: 'flex-start' }}>
      {(['original', 'translation'] as const).filter(kind => canDownloadDocument(request, kind)).map(kind => <button type="button" className={styles.button} key={kind} disabled={!enabled || busy !== null} onClick={() => void download(kind)}>{busy === kind ? '正在获取下载…' : kind === 'original' ? '获取原文下载链接' : '获取 Word 下载链接'}</button>)}
    </div>
    {downloadLink && enabled && <p className={styles.note}><a className={styles.link} href={downloadLink.url} target="_blank" rel="noopener noreferrer">点击下载{downloadLink.kind === 'original' ? '原文 PDF' : '中文 Word'}（链接 60 秒内有效）</a></p>}
    <p className={styles.note}>申请编号 {request.id}</p>
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {admin && <AdminControls request={request} enabled={enabled} refresh={refresh} />}
  </article>
}

export default function DocumentServicePanel({ visible, credits, onPreviewSubmit, previewHistory }: { visible: boolean; credits?: { domestic: number; international: number }; onPreviewSubmit: (drafts: PaperDraft[]) => void; previewHistory: ReactNode }) {
  const { user } = useAccount()
  const preview = usePlanPreview()
  const drafts = usePaperDrafts()
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [enabled, setEnabled] = useState(false)
  const [isAdmin, setIsAdmin] = useState(false)
  const [view, setView] = useState<'select' | 'history' | 'admin'>('select')
  const adminView = view === 'admin'
  useEffect(() => {
    if (visible && new URLSearchParams(window.location.search).get('papers') === 'history') setView('history')
  }, [visible])
  const [requests, setRequests] = useState<DocumentRequest[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [errors, setErrors] = useState<{ title: string; reason: string }[]>([])
  const [submitted, setSubmitted] = useState(0)
  const loadVersion = useRef(0)
  const sending = useRef(false)

  const refresh = useCallback(async () => {
    if (!browserClient || !user || preview.enabled || !visible) return
    const version = ++loadVersion.current
    setState('loading')
    try {
      const [service, admin, list] = await Promise.all([
        browserClient.rpc('get_document_service_status'), browserClient.rpc('is_document_admin'),
        browserClient.rpc('list_document_requests', { p_admin: adminView }),
      ])
      if (service.error || admin.error || list.error || typeof service.data?.enabled !== 'boolean' || typeof admin.data !== 'boolean' || !Array.isArray(list.data)) throw new Error('Service unavailable')
      if (version !== loadVersion.current) return
      setEnabled(service.data.enabled)
      setIsAdmin(admin.data)
      setRequests(list.data as DocumentRequest[])
      setState('ready')
    } catch {
      if (version === loadVersion.current) setState('error')
    }
  }, [user, preview.enabled, adminView, visible])
  useEffect(() => { void refresh(); return () => { loadVersion.current++ } }, [refresh])

  const canSubmit = preview.enabled || (state === 'ready' && enabled && !!user?.email_confirmed_at)
  async function submit() {
    if (!canSubmit || sending.current || !drafts.length) return
    if (preview.enabled) {
      onPreviewSubmit(drafts)
      setSubmitted(drafts.length)
      setView('history')
      drafts.forEach(draft => removePaperDraft(draft.key))
      return
    }
    if (!browserClient || !user) return
    sending.current = true
    setSubmitting(true)
    setErrors([])
    setSubmitted(0)
    const failed: { title: string; reason: string }[] = []
    let complete = 0
    try {
      for (const draft of drafts) {
        try {
          const { data, error } = await browserClient.auth.getSession()
          if (error || data.session?.user.id !== user.id) {
            failed.push({ title: draft.title, reason: '登录已变化。请重新登录，再提交剩余论文。' })
            break
          }
          // Pin each submission to the checked account if another tab signs out.
          const token = data.session.access_token
          const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { accessToken: async () => token })
          const result = await client.rpc('create_document_request', {
            p_title: draft.title, p_doi: draft.doi, p_source_url: draft.source, p_region: draft.region, p_translate: draft.translate,
          }).abortSignal(AbortSignal.timeout(12000))
          if (result.error || typeof result.data !== 'string') throw result.error ?? new Error('Missing request ID')
          removePaperDraft(draft.key)
          complete++
        } catch (issue) {
          const reason = documentServiceError(issue)
          failed.push({ title: draft.title, reason })
          if (/最多|已达|暂未开放|登录/.test(reason)) break
        }
      }
      setErrors(failed)
      setSubmitted(complete)
      if (complete > 0 && !failed.length && complete === drafts.length) setView('history')
      await refresh()
    } finally {
      sending.current = false
      setSubmitting(false)
    }
  }
  const changeView = (next: typeof view) => {
    if (next === view) return
    if ((next === 'admin') !== adminView) { setState('loading'); setRequests([]) }
    setView(next)
  }
  return <div className={styles.panel}>
    <div className={styles.paperViews} role="group" aria-label="论文服务任务">
      <button type="button" aria-pressed={view === 'select'} disabled={submitting} onClick={() => changeView('select')}>选论文{drafts.length > 0 && `（${drafts.length}）`}</button>
      <button type="button" aria-pressed={view === 'history'} disabled={submitting} onClick={() => changeView('history')}>我的申请</button>
      {isAdmin && <button type="button" aria-pressed={adminView} disabled={submitting} onClick={() => changeView('admin')}>处理申请</button>}
    </div>
    {!preview.enabled && user && state === 'error' && <div role="alert" className={styles.paused}>
      <strong>暂时无法读取服务状态</strong><button type="button" className={styles.textAction} onClick={() => void refresh()}>重试</button>
    </div>}
    {view === 'select' ? <>
      {!preview.enabled && user && state === 'ready' && !enabled && <div className={styles.availability} role="status">
        <strong>按篇服务尚未开放</strong><p>人工获取原文和全文翻译目前可选篇、估价。公开全文可从文章来源直接阅读。</p>
      </div>}
      {!preview.enabled && user && state === 'ready' && enabled && !user.email_confirmed_at && <p className={styles.availability} role="status">验证注册邮箱后可提交申请。</p>}
      {!preview.enabled && user && state === 'loading' && <p className={styles.note} role="status">正在核对提交状态…</p>}
      <PaperApplicationList drafts={drafts} credits={credits} canSubmit={canSubmit} signIn={!preview.enabled && !user} submitting={submitting} onSubmit={() => void submit()} />
      {errors.length > 0 && <div role="alert" className={styles.error}>
        <p>未提交的论文仍在清单中。</p>
        <ul>{errors.map(item => <li key={item.title}>{item.title} · {item.reason}</li>)}</ul>
      </div>}
    </> : <section className={styles.history} aria-labelledby="paper-history-title">
      <div className={styles.heading}>
        <h3 id="paper-history-title">{adminView ? '处理论文申请' : '申请进度与文件'}</h3>
        {user && state === 'ready' && requests.length > 0 && <button type="button" className={styles.textAction} onClick={() => void refresh()}>刷新进度</button>}
      </div>
      {submitted > 0 && <p role="status" className={styles.note}>{preview.enabled ? `已加入 ${submitted} 篇演示申请。` : `已提交 ${submitted} 篇。`}</p>}
      {preview.enabled ? previewHistory
        : !user ? <Link href="/settings/?from=paper-history#account" className={styles.button}>登录查看申请</Link>
        : state === 'loading' ? <p role="status" className={styles.note}>正在读取申请…</p>
        : state === 'ready' && (requests.length === 0
          ? <div className={styles.historyEmpty}><p>{adminView ? '暂无待处理申请。' : '你还没有论文申请。'}</p>{!adminView && <button type="button" className={styles.textAction} onClick={() => changeView('select')}>去选论文</button>}</div>
          : requests.map(request => <RequestItem key={request.id} request={request} admin={adminView && isAdmin} enabled={enabled} refresh={refresh} />))}
    </section>}
  </div>
}

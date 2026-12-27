'use client'

import Link from 'next/link'
import { createClient } from '@supabase/supabase-js'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { browserClient } from '@/lib/browserClient'
import { canDownloadDocument, documentServiceError, signedDocumentDownload, signedRequestFile, startDocumentDownload, uploadRequestFile, type DocumentKind, type DocumentRequest } from '@/lib/documentDelivery'
import { PAPER_CHECKOUT_PATH, type PaperOrder } from '@/lib/paperCheckout'
import { paperPaymentAction, paperPaymentChannels } from '@/lib/paperCheckoutClient'
import { useAccount } from './AccountProvider'
import { usePlanPreview } from './PlanPreviewProvider'
import { removePaperDraft, usePaperDrafts, type PaperDraft } from '@/lib/paperDrafts'
import PaperApplicationList from './PaperApplicationList'
import styles from './DocumentServicePanel.module.css'

const statusLabels: Record<DocumentRequest['status'], string> = {
  submitted: '已申请 · 等待核验', processing: '查找 / 整理中',
  ready_awaiting_payment: '文件已备好 · 收费待开放', ready: '可下载', failed: '未能交付',
}
const money = (cents: number) => `¥${(cents / 100).toFixed(2)}`

function AdminControls({ request, refresh, enabled, paymentConnected }: { request: DocumentRequest; refresh: () => Promise<void>; enabled: boolean; paymentConnected: boolean }) {
  const [free, setFree] = useState(request.free_original)
  const [waiver, setWaiver] = useState(request.fee_waiver)
  const [note, setNote] = useState(request.note)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const retrieve = request.retrieve_original !== false
  const missingSource = !retrieve && !request.source_ready && !request.source_url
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
    setBusy(true); setError('')
    try {
      await uploadRequestFile(browserClient, request, kind, file)
      await refresh()
    } catch (err) { setError(documentServiceError(err)) } finally { setBusy(false) }
  }
  async function downloadSource() {
    if (!browserClient || busy || !enabled) return
    setBusy(true); setError('')
    try { startDocumentDownload(await signedRequestFile(browserClient, request, 'source')) }
    catch (err) { setError(documentServiceError(err)) } finally { setBusy(false) }
  }
  return <div className={styles.admin} aria-label="管理员处理">
    <p className={styles.note}>账号 {request.owner_id} · 申请 {request.id}</p>
    {editable ? <>
      {!retrieve && request.source_ready && <button type="button" className={styles.button} disabled={busy || !enabled} onClick={() => void downloadSource()}>下载申请人提供的 PDF</button>}
      {missingSource && <p className={styles.note}>等待申请人上传原文 PDF。</p>}
      {retrieve && <label className={styles.checkbox}><input type="checkbox" checked={free} disabled={busy || !enabled} onChange={event => setFree(event.target.checked)} />已核实为免费公开原文（仅免原文获取费）</label>}
      <label className={styles.checkbox}><input type="checkbox" checked={waiver} disabled={busy || !enabled} onChange={event => setWaiver(event.target.checked)} />站方明确免除本次全部费用</label>
      <label>处理说明（用户可见；免费或失败时请说明原因）<textarea maxLength={1000} value={note} disabled={busy || !enabled} onChange={event => setNote(event.target.value)} /></label>
      <button type="button" className={styles.button} disabled={busy || !enabled || missingSource || ((free || waiver) && note.trim().length < 3)} onClick={() => void action('admin_prepare_document_request', { p_free_original: free, p_fee_waiver: waiver, p_note: note })}>{request.status === 'processing' ? '保存费用与说明' : '开始处理'}</button>
      {request.status === 'processing' && <>
        <p className={styles.note}>请先人工打开并核对原文与中文 Word。上传只检查类型与大小，不证明全文可读、翻译完整或版权许可。扫描件、复杂公式及超长文需另行核验。修改费用说明后先保存，再完成交付。</p>
        {retrieve && <label>原文 PDF · {request.original_ready ? '已上传' : '未上传'}<input type="file" accept=".pdf,application/pdf" disabled={busy || !enabled} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; void upload(file, 'original') }} /></label>}
        {request.translate && <label>中文可编辑 Word · {request.translation_ready ? '已上传' : '未上传'}<input type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" disabled={busy || !enabled} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; void upload(file, 'translation') }} /></label>}
        <button type="button" className={styles.primary} disabled={busy || !enabled || (retrieve && !request.original_ready) || (request.translate && !request.translation_ready) || free !== request.free_original || waiver !== request.fee_waiver || note.trim() !== request.note} onClick={() => void action('admin_finish_document_request', {})}>确认文件并交付</button>
      </>}
      {request.status !== 'failed' && <button type="button" className={styles.button} disabled={busy || !enabled || note.trim().length < 3} onClick={() => void action('admin_fail_document_request', { p_note: note })}>记录未能交付（不扣费）</button>}
    </> : <p className={styles.note}>{request.status === 'ready' ? '文件已交付给申请人。' : paymentConnected ? '文件已核验，等申请人付款。' : '文件已核验，按篇收款待开放。'}</p>}
    {busy && <p role="status" className={styles.note}>正在保存，请稍候…</p>}{error && <p role="alert" className={styles.error}>{error}</p>}
  </div>
}

function RequestItem({ request, admin, enabled, refresh, paymentConnected, checkout, paid, select }: {
  request: DocumentRequest; admin: boolean; enabled: boolean; refresh: () => Promise<void>; paymentConnected: boolean
  checkout?: PaperOrder; paid?: boolean; select?: { checked: boolean; set: (checked: boolean) => void }
}) {
  const [busy, setBusy] = useState<DocumentKind | 'source' | null>(null)
  const [error, setError] = useState('')
  const retrieve = request.retrieve_original !== false
  const canUpload = !admin && !retrieve && request.status === 'submitted'
  const awaitingSource = canUpload && !request.source_url && !request.source_ready
  const readyFiles = (['original', 'translation'] as const).filter(kind => canDownloadDocument(request, kind))
  async function download(kind: DocumentKind) {
    if (!browserClient || busy || !enabled) return
    setBusy(kind); setError('')
    try {
      startDocumentDownload(await signedDocumentDownload(browserClient, request, kind))
    } catch (err) { setError(documentServiceError(err)) } finally { setBusy(null) }
  }
  async function uploadSource(file: File | undefined) {
    if (!file || !browserClient || busy || !enabled) return
    setBusy('source'); setError('')
    try { await uploadRequestFile(browserClient, request, 'source', file); await refresh() }
    catch (err) { setError(documentServiceError(err)) } finally { setBusy(null) }
  }
  return <article className={styles.item}>
    <div className={styles.heading}><span className={styles.status}>{awaitingSource ? '待上传原文' : paymentConnected && request.status === 'ready_awaiting_payment' ? '待付款' : statusLabels[request.status]}</span><time className={styles.meta} dateTime={request.created_at}>{new Date(request.created_at).toLocaleDateString('zh-CN')}</time></div>
    <h4>{request.title}</h4>
    <p className={styles.note}>{retrieve ? (request.translate ? '原文 PDF＋中文 Word' : '原文 PDF') : '仅中文 Word'} · {request.status === 'ready' ? (paid ? '已付款' : request.credit_used ? '已使用 1 篇原文额度' : admin ? '已交付' : '免费交付') : request.status === 'ready_awaiting_payment' ? `核验费用 ${money(request.amount_cents)}` : `参考费用 ${money(request.amount_cents)}`}</p>
    {request.doi && <p className={styles.note}>DOI：{request.doi}</p>}
    {request.source_url && /^https?:\/\//i.test(request.source_url) && <a href={request.source_url} target="_blank" rel="noopener noreferrer" className={styles.link}>打开原始来源</a>}
    {request.note && <p className={styles.note}>处理说明：{request.note}</p>}
    {request.status === 'ready_awaiting_payment' && <p className={styles.note}>
      {request.credit_used ? '原文已用额度交付。' : request.free_original ? '公开原文可以下载。' : ''}
      {paymentConnected ? '收费文件到账后开放下载。' : '收费部分待按篇支付开放后领取。'}
    </p>}
    {select && <label className={styles.checkoutSelect}><input type="checkbox" checked={select.checked} onChange={event => select.set(event.target.checked)} aria-label={`结算 ${request.title}`} />加入本次结算</label>}
    {checkout && <Link className={styles.textAction} href={`${PAPER_CHECKOUT_PATH}?order=${checkout.id}`}>{checkout.paid_at ? '查看结算详情' : '查看付款订单'}</Link>}
    {request.status === 'failed' && <p className={styles.note}>未能交付，不收费、不扣额度。可核对资料后重新申请。</p>}
    {readyFiles.length > 0 && <div className={styles.downloadActions}>
      {readyFiles.map(kind => <button type="button" className={styles.button} key={kind} disabled={!enabled || busy !== null} onClick={() => void download(kind)}>{busy === kind ? '正在下载…' : kind === 'original' ? '下载原文 PDF' : '下载中文 Word'}</button>)}
    </div>}
    {canUpload && <label className={styles.sourceInput}>{request.source_ready ? '原文已上传，可更换' : '上传已有原文 PDF'}
      <input type="file" accept=".pdf,application/pdf" disabled={!enabled || busy !== null} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; void uploadSource(file) }} />
    </label>}
    {busy === 'source' && <p role="status" className={styles.note}>正在上传原文…</p>}
    <details className={styles.requestDetails}><summary>申请详情</summary><p className={styles.note}>申请编号 {request.id}</p></details>
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {admin && <AdminControls request={request} enabled={enabled} refresh={refresh} paymentConnected={paymentConnected} />}
  </article>
}

export default function DocumentServicePanel({ visible, credits, onPreviewSubmit, previewHistory }: { visible: boolean; credits?: { domestic: number; international: number }; onPreviewSubmit: (drafts: PaperDraft[]) => void; previewHistory: ReactNode }) {
  const { user, syncReady } = useAccount()
  const preview = usePlanPreview()
  const archive = usePaperDrafts()
  const drafts = preview.enabled || syncReady ? archive : []
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [enabled, setEnabled] = useState(false)
  const [paymentConnected, setPaymentConnected] = useState(false)
  const [isAdmin, setIsAdmin] = useState(false)
  const [view, setView] = useState<'select' | 'history' | 'admin'>('select')
  const adminView = view === 'admin'
  useEffect(() => {
    if (visible && new URLSearchParams(window.location.search).get('papers') === 'history') setView('history')
  }, [visible])
  const [requests, setRequests] = useState<DocumentRequest[]>([])
  const [orders, setOrders] = useState<PaperOrder[]>([])
  const [checkoutIds, setCheckoutIds] = useState<string[]>([])
  const [checkoutError, setCheckoutError] = useState('')
  const [creatingCheckout, setCreatingCheckout] = useState(false)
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
      const [service, admin, list, channels, checkouts] = await Promise.all([
        browserClient.rpc('get_document_service_status'), browserClient.rpc('is_document_admin'),
        browserClient.rpc('list_document_requests', { p_admin: adminView }),
        paperPaymentChannels(), adminView ? Promise.resolve(null) : browserClient.rpc('list_my_paper_orders'),
      ])
      if (service.error || admin.error || list.error || typeof service.data?.enabled !== 'boolean' || typeof admin.data !== 'boolean' || !Array.isArray(list.data)) throw new Error('Service unavailable')
      if (version !== loadVersion.current) return
      if (channels.length && !adminView && (checkouts?.error || !Array.isArray(checkouts?.data))) throw new Error('Could not read payment orders')
      setEnabled(service.data.enabled)
      setPaymentConnected(channels.length > 0)
      setIsAdmin(admin.data)
      setRequests(list.data as DocumentRequest[])
      setOrders(Array.isArray(checkouts?.data) ? checkouts.data as PaperOrder[] : [])
      setState('ready')
    } catch {
      if (version === loadVersion.current) setState('error')
    }
  }, [user, preview.enabled, adminView, visible])
  useEffect(() => { void refresh(); return () => { loadVersion.current++ } }, [refresh])

  const canSubmit = preview.enabled || (syncReady && state === 'ready' && enabled && !!user?.email_confirmed_at)
  async function submit(useCredit: boolean) {
    const selected = drafts.filter(draft => draft.selected)
    if (!canSubmit || sending.current || !selected.length) return
    if (preview.enabled) {
      onPreviewSubmit(selected)
      setSubmitted(selected.length)
      setView('history')
      selected.forEach(draft => removePaperDraft(draft.key))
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
      for (const draft of selected) {
        try {
          const { data, error } = await browserClient.auth.getSession()
          if (error || data.session?.user.id !== user.id) {
            failed.push({ title: draft.title, reason: '登录已变化。请重新登录，再提交剩余论文。' })
            break
          }
          // Pin each submission to the checked account if another tab signs out.
          const token = data.session.access_token
          const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { accessToken: async () => token })
          const result = await client.rpc('submit_document_request', {
            p_title: draft.title, p_doi: draft.doi, p_source_url: draft.source, p_region: draft.region, p_translate: draft.translate,
            p_retrieve_original: draft.retrieveOriginal, p_use_credit: useCredit,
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
      if (complete > 0 && !failed.length && complete === selected.length) setView('history')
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
  const orderByRequest = new Map(orders.filter(order => !order.closed_at).flatMap(order => order.items.map(item => [item.id, order] as const)))
  const payable = paymentConnected && !adminView ? requests.filter(request => request.status === 'ready_awaiting_payment' && !orderByRequest.has(request.id)) : []
  const selectedForCheckout = payable.filter(request => checkoutIds.includes(request.id))
  async function createCheckout() {
    if (!user || creatingCheckout || !selectedForCheckout.length) return
    setCreatingCheckout(true)
    setCheckoutError('')
    try {
      const result = await paperPaymentAction(user.id, { op: 'create', ids: selectedForCheckout.map(request => request.id) })
      if (!result.id) throw new Error('暂时无法创建订单。')
      window.location.assign(`${PAPER_CHECKOUT_PATH}?order=${result.id}`)
    } catch (issue) {
      setCheckoutError(issue instanceof Error ? issue.message : '暂时无法创建订单。')
    } finally { setCreatingCheckout(false) }
  }
  return <div className={styles.panel}>
    <div className={styles.paperViews} role="group" aria-label="论文服务任务">
      <button type="button" aria-pressed={view === 'select'} disabled={submitting} onClick={() => changeView('select')}>待申请{drafts.length > 0 && `（${drafts.length}）`}</button>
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
      {!preview.enabled && user && state === 'ready' && enabled && !paymentConnected && <p className={styles.note}>免费文件和额度覆盖的原文，核验后可下载。收费部分暂未开放。</p>}
      {!preview.enabled && user && state === 'ready' && enabled && !user.email_confirmed_at && <p className={styles.availability} role="status">验证注册邮箱后可提交申请。</p>}
      {!preview.enabled && user && state === 'loading' && <p className={styles.note} role="status">正在核对提交状态…</p>}
      <PaperApplicationList drafts={drafts} credits={credits} canSubmit={canSubmit} signIn={!preview.enabled && !user} submitting={submitting} onSubmit={useCredit => void submit(useCredit)} />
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
          : <>
            {payable.length > 0 && <div className={styles.checkoutBar}>
              <div><strong>论文结算</strong><p className={styles.note}>{selectedForCheckout.length ? `已选 ${selectedForCheckout.length} 篇` : '勾选要一起付款的申请。'}</p></div>
              <button type="button" className={styles.primary} disabled={creatingCheckout || selectedForCheckout.length === 0} onClick={() => void createCheckout()}>确认结算</button>
              {checkoutError && <p role="alert" className={styles.error}>{checkoutError}</p>}
            </div>}
            {requests.map(request => <RequestItem key={request.id} request={request} admin={adminView && isAdmin} enabled={enabled} refresh={refresh}
              paymentConnected={paymentConnected} checkout={orderByRequest.get(request.id)} paid={!!orderByRequest.get(request.id)?.paid_at}
              select={payable.includes(request) ? {
                checked: checkoutIds.includes(request.id),
                set: checked => setCheckoutIds(current => checked ? [...new Set([...current, request.id])] : current.filter(id => id !== request.id)),
              } : undefined} />)}
          </>)}
    </section>}
  </div>
}

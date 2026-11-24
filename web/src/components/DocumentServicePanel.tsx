'use client'

import Link from 'next/link'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { browserClient } from '@/lib/browserClient'
import { DOCUMENT_BUCKET, DOCUMENT_MAX_BYTES, canDownloadDocument, documentPath, documentServiceError, signedDocumentDownload, type DocumentKind, type DocumentRequest } from '@/lib/documentDelivery'
import { useAccount } from './AccountProvider'
import { usePlanPreview } from './PlanPreviewProvider'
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

export default function DocumentServicePanel() {
  const { user } = useAccount()
  const preview = usePlanPreview()
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [enabled, setEnabled] = useState(false)
  const [isAdmin, setIsAdmin] = useState(false)
  const [adminView, setAdminView] = useState(false)
  const [requests, setRequests] = useState<DocumentRequest[]>([])
  const [title, setTitle] = useState('')
  const [doi, setDoi] = useState('')
  const [source, setSource] = useState('')
  const [region, setRegion] = useState<'domestic' | 'international'>('international')
  const [translate, setTranslate] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const loadVersion = useRef(0)
  const refresh = useCallback(async () => {
    if (!browserClient || !user || preview.enabled) return
    const version = ++loadVersion.current
    setState('loading')
    try {
      const [service, admin, list] = await Promise.all([
        browserClient.rpc('get_document_service_status'), browserClient.rpc('is_document_admin'),
        browserClient.rpc('list_document_requests', { p_admin: adminView }),
      ])
      if (service.error || admin.error || list.error || typeof service.data?.enabled !== 'boolean' || typeof admin.data !== 'boolean' || !Array.isArray(list.data)) throw new Error('Service unavailable')
      if (version !== loadVersion.current) return
      setEnabled(service.data.enabled); setIsAdmin(admin.data); setRequests(list.data as DocumentRequest[]); setState('ready')
    } catch { if (version === loadVersion.current) setState('error') }
  }, [user, preview.enabled, adminView])
  useEffect(() => { void refresh(); return () => { loadVersion.current++ } }, [refresh])
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!browserClient || !user || !enabled || submitting) return
    setSubmitting(true); setError(''); setSuccess('')
    try {
      const result = await browserClient.rpc('create_document_request', { p_title: title.trim(), p_doi: doi.trim() || null, p_source_url: source.trim() || null, p_region: region, p_translate: translate })
      if (result.error) throw result.error
      setTitle(''); setDoi(''); setSource(''); setSuccess(`申请已保存。编号 ${result.data}。相同申请会合并，不重复创建。`)
      await refresh()
    } catch (err) { setError(documentServiceError(err)) } finally { setSubmitting(false) }
  }
  if (preview.enabled) return null
  if (!user) return <div className={styles.notice}><p>登录后提交论文申请，在账号中查看进度与已交付文件。</p><Link href="/settings/#account" className={styles.link}>登录 / 注册</Link></div>
  return <div className={styles.panel}>
    <div className={styles.heading}><h3>我的论文申请</h3><button type="button" className={styles.button} disabled={state === 'loading'} onClick={() => void refresh()}>刷新进度</button></div>
    {isAdmin && <div className={styles.tabs} role="group" aria-label="申请范围"><button type="button" className={!adminView ? styles.primary : styles.button} aria-pressed={!adminView} onClick={() => setAdminView(false)}>我的申请</button><button type="button" className={adminView ? styles.primary : styles.button} aria-pressed={adminView} onClick={() => setAdminView(true)}>管理全部申请</button></div>}
    {state === 'loading' && <p role="status" className={styles.note}>正在读取申请与服务状态…</p>}
    {state === 'error' && <div role="alert" className={styles.notice}><p>论文服务暂时无法连接，已有记录没有被删除。</p><button type="button" className={styles.button} onClick={() => void refresh()}>重试</button></div>}
    {state === 'ready' && <>
      {!enabled && <p className={styles.notice}>论文服务暂未开放。现有记录保留，申请与私有文件下载会在服务开放后恢复。</p>}
      {!adminView && enabled && <form className={styles.form} onSubmit={submit}>
        <h3>申请查找论文 / 中文 Word</h3>
        <label>论文标题<input required minLength={3} maxLength={400} value={title} onChange={event => setTitle(event.target.value)} /></label>
        <div className={styles.fields}><label>DOI（选填）<input maxLength={200} value={doi} onChange={event => setDoi(event.target.value)} placeholder="10.1234/example" pattern="10\.[0-9]{4,9}/\S+" /></label><label>来源链接（选填）<input type="url" pattern="https?://.+" maxLength={2000} value={source} onChange={event => setSource(event.target.value)} placeholder="https://…" /></label></div>
        <label>论文来源<select value={region} onChange={event => setRegion(event.target.value as typeof region)}><option value="domestic">国内论文</option><option value="international">国外论文</option></select></label>
        <label className={styles.checkbox}><input type="checkbox" checked={translate} onChange={event => setTranslate(event.target.checked)} />本篇为英文，同时申请中文可编辑 Word（加 ¥1.00）</label>
        <p className={styles.note}>单篇参考 {money((region === 'domestic' ? 99 : 199) + (translate ? 100 : 0))}。国内原文 ¥0.99，国外原文 ¥1.99；公开全文免获取费。实际费用待核验，同一订单获取付费论文满 2 篇可九折，翻译不打折。此处按篇提交申请，不生成多篇结算订单。</p>
        <p className={styles.note}>成功找到并核验文件后才进入收款环节；支付尚未接入，当前不收款、不扣额度。Word 为 AI 翻译，不含人工逐句校对，当前由站方整理上传，并非提交后自动生成。最多同时 3 篇待处理，每日最多申请 10 篇。</p>
        <button type="submit" className={styles.primary} disabled={submitting || title.trim().length < 3}>{submitting ? '正在提交…' : '提交申请（不收费）'}</button>
      </form>}
      {requests.length === 0 ? <p className={styles.notice}>{adminView ? '目前没有待查看的论文申请。' : '你还没有论文申请。可以填写上方表单，公开来源仍可免费查阅。'}</p> : requests.map(request => <RequestItem key={request.id} request={request} admin={adminView && isAdmin} enabled={enabled} refresh={refresh} />)}
    </>}
    {error && <p role="alert" className={styles.error}>{error}</p>}{success && <p role="status" className={styles.note}>{success}</p>}
    <p className={styles.note}>显示最近 100 条申请。文件仅向申请账号授权，下载链接有效 60 秒。重复下载不计费、不扣额度。公开论文来源链接仍可直接访问。</p>
  </div>
}

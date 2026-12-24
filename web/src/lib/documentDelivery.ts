import type { SupabaseClient } from '@supabase/supabase-js'

export const DOCUMENT_BUCKET = 'ece-documents'
export const DOCUMENT_MAX_BYTES = 8 * 1024 * 1024
export type DocumentKind = 'original' | 'translation'
type DocumentFile = DocumentKind | 'source'
const fileNames = { original: 'original.pdf', translation: 'translation.docx', source: 'source.pdf' }
export type DocumentRequest = {
  id: string; owner_id: string; title: string; doi: string | null; source_url: string | null
  region: 'domestic' | 'international'; translate: boolean
  status: 'submitted' | 'processing' | 'ready_awaiting_payment' | 'ready' | 'failed'
  free_original: boolean; fee_waiver: boolean; amount_cents: number; note: string; created_at: string
  original_ready: boolean; translation_ready: boolean; retrieve_original?: boolean; source_ready?: boolean; credit_used?: boolean; use_credit?: boolean; updated_at?: string
}
export function documentPath(request: Pick<DocumentRequest, 'id' | 'owner_id'>, kind: DocumentFile): string {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  if (!uuid.test(request.id) || !uuid.test(request.owner_id) || !Object.hasOwn(fileNames, kind)) throw new Error('Invalid document path')
  return `${request.owner_id}/${request.id}/${fileNames[kind]}`
}
export function canDownloadDocument(request: DocumentRequest, kind: DocumentKind): boolean {
  const prepared = request.status === 'ready' && request.amount_cents === 0
  if (kind === 'original') return request.retrieve_original !== false && request.original_ready && (prepared || (request.status === 'ready_awaiting_payment' && (request.free_original || request.credit_used === true)))
  return request.translate && request.translation_ready && prepared
}
export async function signedDocumentDownload(client: Pick<SupabaseClient, 'storage'>, request: DocumentRequest, kind: DocumentKind): Promise<string> {
  if (!canDownloadDocument(request, kind)) throw new Error('Document is not authorized for delivery')
  return signedRequestFile(client, request, kind)
}
export async function signedRequestFile(client: Pick<SupabaseClient, 'storage'>, request: DocumentRequest, kind: DocumentFile): Promise<string> {
  const title = request.title?.replace(/[<>:"/\\|?*\p{Cc}]/gu, ' ').trim()
  const safe = title ? Array.from(title).slice(0, 70).join('') : ''
  const suffix = kind === 'translation' ? '中文译文.docx' : kind === 'source' ? '申请人原文.pdf' : '原文.pdf'
  const { data, error } = await client.storage.from(DOCUMENT_BUCKET).createSignedUrl(documentPath(request, kind), 60, {
    download: safe ? `${safe} - ${suffix}` : fileNames[kind],
  })
  if (error || !data?.signedUrl) throw error ?? new Error('Download unavailable')
  return data.signedUrl
}
export async function uploadRequestFile(client: Pick<SupabaseClient, 'storage'>, request: DocumentRequest, kind: DocumentFile, file: File): Promise<void> {
  const pdf = kind !== 'translation'
  const extension = pdf ? '.pdf' : '.docx'
  const mime = pdf ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  if (!file.name.toLowerCase().endsWith(extension) || !file.size || file.size > DOCUMENT_MAX_BYTES || (file.type && file.type !== mime)) {
    throw new Error(`Use a non-empty ${extension} file up to 8 MB`)
  }
  const header = new Uint8Array(await file.slice(0, pdf ? 5 : 4).arrayBuffer())
  const signature = pdf ? [37, 80, 68, 70, 45] : [80, 75, 3, 4]
  if (!signature.every((byte, index) => header[index] === byte)) throw new Error(`The ${extension} file header is invalid`)
  const result = await client.storage.from(DOCUMENT_BUCKET).upload(documentPath(request, kind), file, { contentType: mime, upsert: true, cacheControl: '0' })
  if (result.error) throw result.error
}
export function startDocumentDownload(url: string): void {
  const download = document.createElement('a')
  download.href = url
  download.rel = 'noreferrer'
  document.body.append(download)
  download.click()
  download.remove()
}
export function documentServiceError(error: unknown): string {
  const message = typeof error === 'object' && error !== null && 'message' in error ? String(error.message) : ''
  if (message.includes('At most 3')) return '最多同时保留 3 篇待处理申请，请等已有申请处理后再提交。'
  if (message.includes('Daily request limit')) return '今日申请已达 10 篇，请明天再试。'
  if (message.includes('disabled')) return '论文服务暂未开放。已有申请记录仍会保留。'
  if (message.includes('Verified sign in')) return '请先验证邮箱并登录，再提交申请。'
  if (message.includes('Invalid DOI')) return '请填写 DOI 本身，例如 10.1234/example，不含网址。'
  if (message.includes('Invalid source')) return '来源链接须以 http:// 或 https:// 开头。'
  if (message.includes('up to 8 MB')) return message.includes('.docx') ? '请选择 8 MB 以内的中文 Word 文件。' : '请选择 8 MB 以内的原文 PDF。'
  if (message.includes('file header is invalid')) return '文件格式有误。请打开原文件核对后重新上传。'
  if (message.includes('Source PDF or source URL')) return '请先提供可读的全文链接或原文 PDF。'
  return '暂时无法完成，请重试。若持续失败，请保留申请编号联系站方。'
}

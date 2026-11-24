import type { SupabaseClient } from '@supabase/supabase-js'

export const DOCUMENT_BUCKET = 'ece-documents'
export const DOCUMENT_MAX_BYTES = 8 * 1024 * 1024
export type DocumentKind = 'original' | 'translation'
export type DocumentRequest = {
  id: string; owner_id: string; title: string; doi: string | null; source_url: string | null
  region: 'domestic' | 'international'; translate: boolean
  status: 'submitted' | 'processing' | 'ready_awaiting_payment' | 'ready' | 'failed'
  free_original: boolean; fee_waiver: boolean; amount_cents: number; note: string; created_at: string
  original_ready: boolean; translation_ready: boolean
}
export function documentPath(request: Pick<DocumentRequest, 'id' | 'owner_id'>, kind: DocumentKind): string {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  if (!uuid.test(request.id) || !uuid.test(request.owner_id) || !['original', 'translation'].includes(kind)) throw new Error('Invalid document path')
  return `${request.owner_id}/${request.id}/${kind === 'original' ? 'original.pdf' : 'translation.docx'}`
}
export function canDownloadDocument(request: DocumentRequest, kind: DocumentKind): boolean {
  const prepared = request.status === 'ready' && request.amount_cents === 0
  if (kind === 'original') return request.original_ready && (prepared || (request.status === 'ready_awaiting_payment' && request.free_original))
  return request.translate && request.translation_ready && prepared
}
export async function signedDocumentDownload(client: Pick<SupabaseClient, 'storage'>, request: DocumentRequest, kind: DocumentKind): Promise<string> {
  if (!canDownloadDocument(request, kind)) throw new Error('Document is not authorized for delivery')
  const { data, error } = await client.storage.from(DOCUMENT_BUCKET).createSignedUrl(documentPath(request, kind), 60, {
    download: kind === 'original' ? 'original.pdf' : 'translation.docx',
  })
  if (error || !data?.signedUrl) throw error ?? new Error('Download unavailable')
  return data.signedUrl
}
export function documentServiceError(error: unknown): string {
  const message = typeof error === 'object' && error !== null && 'message' in error ? String(error.message) : ''
  if (message.includes('At most 3')) return '最多同时保留 3 篇待处理申请，请等已有申请处理后再提交。'
  if (message.includes('Daily request limit')) return '今日申请已达 10 篇，请明天再试。'
  if (message.includes('disabled')) return '论文服务暂未开放。已有申请记录仍会保留。'
  if (message.includes('Verified sign in')) return '请先验证邮箱并登录，再提交申请。'
  if (message.includes('Invalid DOI')) return '请填写 DOI 本身，例如 10.1234/example，不含网址。'
  if (message.includes('Invalid source')) return '来源链接须以 http:// 或 https:// 开头。'
  return '暂时无法完成，请重试。若持续失败，请保留申请编号联系站方。'
}

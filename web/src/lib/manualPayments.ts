export const PAYMENT_CONTACT = 'siyan5492@gmail.com'
export type PaymentChannel = 'alipay' | 'wechat'
export type PaymentStatus = 'awaiting_payment' | 'submitted' | 'approved' | 'rejected' | 'cancelled'
export type MembershipPayment = {
  id: string; plan: 'weekly' | 'topic'; amount_cents: number; channel: PaymentChannel; status: PaymentStatus;
  claimed_reference: string | null; verified_reference: string | null; note: string; created_at: string;
  submitted_at: string | null; reviewed_at: string | null; paid_at: string | null;
  previous_expires_at: string | null; benefit_starts_at: string | null; benefit_ends_at: string | null;
  account_email: string | null; reviewer_email: string | null;
  fulfilled_at: string | null;
}
export function paymentError(error: unknown): string {
  const message = typeof error === 'object' && error && 'message' in error ? String(error.message) : ''
  if (/23505|duplicate key|unique constraint/.test(message) || (error as { code?: string })?.code === '23505') return '这笔到账交易已核验过，请先查询原记录，勿重复开通。'
  if (/Verified|privilege|permission|42501/.test(message)) return '请使用已验证的账号操作；收款核验仅限管理员。'
  if (/disabled/.test(message)) return '扫码购买暂未开放，请稍后刷新。'
  if (/Too many/.test(message)) return '待处理申请过多，请先处理或取消未付款申请。'
  if (/exact received|Actual transaction|payment time/.test(message)) return '请核对实际交易号、实收金额和账单付款时间。'
  if (/closed|submitted before/.test(message)) return '这条记录的状态已更新，请刷新后查看。'
  return '操作未完成，请刷新记录后重试。如已付款，请保留交易号联系站方。'
}
// Prevent spreadsheet formula interpretation in a private reconciliation export.
export function paymentCsv(rows: MembershipPayment[]): string {
  const escape = (value: unknown) => {
    let text = String(value ?? '')
    if (/^[\s]*[=+\-@]/.test(text) || /^\d{12,}$/.test(text)) text = "'" + text
    return '"' + text.replaceAll('"', '""') + '"'
  }
  const columns: (keyof MembershipPayment)[] = ['id','account_email','plan','amount_cents','channel','status','claimed_reference','verified_reference','paid_at','created_at','submitted_at','reviewer_email','reviewed_at','previous_expires_at','benefit_starts_at','benefit_ends_at','fulfilled_at','note']
  return '\uFEFF' + [columns.map(escape).join(','), ...rows.map(row => columns.map(key => escape(row[key])).join(','))].join('\r\n')
}

import { browserClient } from './browserClient'
import type { PaperChannel } from './paperCheckout'

type PaymentAction = { op: 'create'; ids: string[] } | { op: 'verify'; id: string } | { op: 'pay'; id: string; channel: PaperChannel }
export async function paperPaymentChannels(): Promise<PaperChannel[]> {
  if (process.env.NEXT_PUBLIC_BASE_PATH) return []
  try {
    const result = await fetch('/api/paper-service/payment/', { cache: 'no-store', signal: AbortSignal.timeout(8000) })
    const data = await result.json()
    return result.ok && Array.isArray(data.channels) ? data.channels.filter((item: unknown) => item === 'desktop' || item === 'mobile') : []
  } catch { return [] }
}

export async function paperPaymentAction(userId: string, action: PaymentAction): Promise<{ id?: string; url?: string; status?: 'paid' | 'pending' | 'closed' }> {
  const session = await browserClient?.auth.getSession()
  if (!session?.data.session || session.data.session.user.id !== userId) throw new Error('请重新登录。')
  try {
    const response = await fetch('/api/paper-service/payment/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.data.session.access_token}` },
      body: JSON.stringify(action), cache: 'no-store', signal: AbortSignal.timeout(35_000),
    })
    const result = await response.json()
    if (response.ok) return result
    if (typeof result.error === 'string') throw new Error(result.error)
  } catch (error) {
    if (error instanceof Error && !/timeout|fetch|JSON|abort/i.test(error.message)) throw error
  }
  throw new Error('暂时无法查询，请稍后重试。')
}

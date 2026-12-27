import type { Metadata } from 'next'
import PaperCheckout from '@/components/PaperCheckout'

export const metadata: Metadata = { title: '论文结算 · 学前教育前沿' }
export default function Page() {
  return <PaperCheckout />
}

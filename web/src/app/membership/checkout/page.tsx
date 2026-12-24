import type { Metadata } from 'next'
import VibeCheckout from '@/components/VibeCheckout'

export const metadata: Metadata = { title: '会员付款 · 学前教育前沿' }

export default function CheckoutPage() {
  return <VibeCheckout />
}

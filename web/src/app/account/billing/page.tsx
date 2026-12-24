import type { Metadata } from 'next'
import AccountBilling from '@/components/AccountBilling'

export const metadata: Metadata = { title: '账单与记录 · 学前教育前沿' }

export default function BillingPage() {
  return <AccountBilling />
}

import type { Metadata } from 'next'
import AccountCenter from '@/components/AccountCenter'

export const metadata: Metadata = {
  title: '个人中心 · 学前教育前沿',
  description: '统一查看会员权益、论文服务与交付文件。',
}

export default function AccountPage() {
  return <AccountCenter />
}

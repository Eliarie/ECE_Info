import type { Metadata } from 'next'
import MembershipPanel from '@/components/MembershipPanel'

export const metadata: Metadata = {
  title: '会员与论文服务 · 学前教育前沿',
  description: '免费文献浏览、会员方案与论文服务费用说明。会员及论文服务准备中。',
}

export default function MembershipPage() {
  return <MembershipPanel />
}

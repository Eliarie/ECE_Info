'use client'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { browserClient } from '@/lib/browserClient'
import { quotePaperService, formatCny, type MembershipPlan } from '@/lib/commerce'
import type { PaperDraft } from '@/lib/paperDrafts'
import { requestMembership, type MembershipSummary } from '@/lib/membershipClient'
import { useAccount } from './AccountProvider'
import { useSitePreferences } from './SitePreferences'
import { usePlanPreview } from './PlanPreviewProvider'
import SiteHeader from './SiteHeader'
import DocumentServicePanel from './DocumentServicePanel'
import TopicTrackingControls from './TopicTrackingControls'
import VibePayPanel from './VibePayPanel'
import styles from './AccountCenter.module.css'

type Delivery = { id: string; title: string; doi?: string; region: 'domestic' | 'international'; translation: boolean; state: 'checking' | 'pdf' | 'word'; cents: number; submitted?: boolean }
const samples: Delivery[] = [
  { id: 'sample-pdf', title: 'PDF 文件交付格式示例', region: 'domestic', translation: false, state: 'pdf', cents: 99 },
  { id: 'sample-word', title: '中文 Word 文件交付格式示例', region: 'international', translation: true, state: 'word', cents: 299 },
  { id: 'sample-check', title: '论文申请进度示例', region: 'international', translation: false, state: 'checking', cents: 199 },
]
const isStaticSite = Boolean(process.env.NEXT_PUBLIC_BASE_PATH)

export default function AccountCenter() {
  const { language } = useSitePreferences()
  const { user } = useAccount()
  const { enabled: preview, plan: previewPlan, setPlan } = usePlanPreview()
  const zh = language === 'zh'
  const t = (cn: string, en: string) => zh ? cn : en
  const [snapshot, setSnapshot] = useState<{ owner: string; value: MembershipSummary } | null>(null)
  const summary = user && snapshot?.owner === user.id ? snapshot.value : null
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null)
  const [deliveries, setDeliveries] = useState<Delivery[]>([])
  const [activeSection, setActiveSection] = useState('account-benefits')
  useEffect(() => {
    const sync = () => {
      if (new URLSearchParams(window.location.search).get('vibe_return') === '1') {
        window.location.replace(`${process.env.NEXT_PUBLIC_BASE_PATH || ''}/membership/checkout/?returned=1`)
        return
      }
      const id = window.location.hash.slice(1)
      setActiveSection(['account-benefits', 'account-deliveries', 'account-plans', 'account-invite'].includes(id) ? id : 'account-benefits')
    }
    sync()
    window.addEventListener('hashchange', sync)
    window.addEventListener('popstate', sync)
    return () => { window.removeEventListener('hashchange', sync); window.removeEventListener('popstate', sync) }
  }, [])
  useEffect(() => { document.title = t('个人中心 · 学前教育前沿', 'My account · ECE Frontier') }, [zh]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setSnapshot(null); setFailed(false); setLoading(false); setCopied(null)
    if (preview || !user || !browserClient || isStaticSite) return
    let cancelled = false
    const owner = user.id
    setLoading(true)
    void (async () => {
      try {
        const { data, error } = await browserClient!.auth.getSession()
        if (error || !data.session || data.session.user.id !== owner) throw new Error('Session unavailable')
        const value = await requestMembership(data.session.access_token)
        if (!cancelled) setSnapshot({ owner, value })
      } catch { if (!cancelled) setFailed(true) }
      finally { if (!cancelled) setLoading(false) }
    })()
    return () => { cancelled = true }
  }, [user, attempt, preview])
  const plan = preview ? previewPlan : summary?.plan
  const adminAccess = !preview && summary?.admin_access === true
  const referralLink = summary?.referral_code && typeof window !== 'undefined'
    ? `${window.location.origin}${process.env.NEXT_PUBLIC_BASE_PATH || ''}/?invite=${encodeURIComponent(summary.referral_code)}` : ''
  const planName = (value: MembershipPlan) => value === 'topic' ? t('Pro', 'Pro') : value === 'weekly' ? t('Plus', 'Plus') : t('Free', 'Free')
  const date = (value: string) => new Date(value).toLocaleDateString(zh ? 'zh-CN' : 'en-GB')
  const displayDeliveries = preview ? [...deliveries, ...samples] : []
  const recordPreview = (papers: PaperDraft[]) => {
    const entries: Delivery[] = papers.map((paper, index) => ({
      id: `local-${Date.now()}-${index}`, title: paper.title, doi: paper.doi ?? undefined,
      region: paper.region, translation: paper.translate, state: 'checking', submitted: true,
      cents: quotePaperService({ domestic: Number(paper.retrieveOriginal && paper.region === 'domestic'), international: Number(paper.retrieveOriginal && paper.region === 'international'), translations: Number(paper.translate) }).totalCents,
    }))
    setDeliveries(items => [...entries, ...items])
  }
  const previewHistory = displayDeliveries.length ? <div className={styles.deliveries}>{displayDeliveries.map(item => <details className={styles.delivery} key={item.id}><summary><div><span className={styles.badge}>{item.submitted ? t('本页演示申请', 'Local demo request') : t('示例交付', 'Example delivery')}</span><h3>{item.submitted || zh ? item.title : item.state === 'pdf' ? 'PDF delivery format example' : item.state === 'word' ? 'Chinese Word delivery format example' : 'Request progress example'}</h3><p>{item.region === 'domestic' ? t('国内论文', 'Domestic paper') : t('国外论文', 'International paper')}{item.translation ? t(' · 含中文 Word', ' · Chinese Word included') : ''}</p></div><span className={styles.deliveryState}>{item.state === 'checking' ? t('核验中（示例）', 'Checking (example)') : item.state === 'pdf' ? t('PDF 示例可下载', 'PDF sample available') : t('Word 示例可下载', 'Word sample available')}<span className={styles.detailHint}>{t('展开详情', 'View details')} ↓</span></span></summary><div className={styles.deliveryDetail}>{item.doi && <p>DOI: {item.doi}</p>}<ol className={styles.progress}><li>{t('已记录申请（示例）', 'Request recorded (example)')}</li><li>{item.state === 'checking' ? t('正在检查全文可读性（示例）', 'Checking readable full text (example)') : t('文件格式核验完成（示例）', 'File format checked (example)')}</li><li>{item.state === 'checking' ? t('待核验后确认费用；此演示不会继续处理', 'Price confirmation follows checking; this demo does not process requests') : t('可查看与下载自拟示例文件', 'View or download the authored sample file')}</li></ol><p className={styles.note}>{t('示例报价', 'Example quote')} {formatCny(item.cents)} · {t('未收款，未产生真实订单', 'No payment or real order')}</p>{item.state !== 'checking' && <div className={styles.actions}><a className={styles.secondary} href={`${process.env.NEXT_PUBLIC_BASE_PATH || ''}${item.state === 'pdf' ? '/demo/paper-delivery-sample.pdf' : '/demo/paper-translation-sample.docx'}`} download>{item.state === 'pdf' ? t('下载 PDF 示例文件', 'Download sample PDF') : t('下载 Word 示例文件', 'Download sample Word')}</a></div>}</div></details>)}</div> : null
  const previewPlanButton = (value: MembershipPlan, label: string) => <button type="button" className={styles.secondary} onClick={() => setPlan(value)}>{label}</button>
  return <div className={styles.page}>
    <SiteHeader active="account" />
    <main className={styles.main} id="main-content" tabIndex={-1}>
      <header className={`page-heading ${styles.intro}`}>
        <div><h1>{t('个人中心', 'My account')}</h1>{user && <p className={styles.identity}>{user.email}</p>}</div>
        {user && <Link className={styles.secondary} href="/settings/#account">{t('管理账号', 'Account settings')}</Link>}
      </header>
      {preview && <p className={styles.previewNote}>{t('本地演示 · 权益与交付均为示例，不会收费或改变真实账号。', 'Local preview · example benefits and files, without charges or changes to your account.')}</p>}
      <div className={styles.workspace}>
        <nav className={styles.sectionNav} aria-label={t('个人中心分区', 'Account sections')}>
          {[
            ['account-benefits', t('我的权益', 'Benefits')],
            ['account-deliveries', t('论文与交付', 'Papers & files')],
            ['account-plans', t('会员方案', 'Plans')],
            ['account-invite', t('邀请同行', 'Invitations')],
          ].map(([id, label]) => <a key={id} href={`#${id}`} aria-current={activeSection === id ? 'location' : undefined} onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
            event.preventDefault()
            setActiveSection(id)
            window.history.pushState(window.history.state, '', `#${id}`)
          }}>{label}</a>)}
        </nav>
        <div className={styles.content}>
          <section className={styles.section} id="account-benefits" hidden={activeSection !== 'account-benefits'} aria-labelledby="benefits-title">
            <div className={styles.sectionHeading}><h2 id="benefits-title">{t('我的权益', 'My benefits')}</h2>{preview ? <span className={styles.badge}>{t('示例权益', 'Example benefits')}</span> : user && <Link className={styles.textLink} href="/account/billing/">{t('账单与记录', 'Billing & records')} →</Link>}</div>
            {!preview && !user ? <div className={styles.empty}><h3>{t('登录查看你的会员权益', 'Sign in to see your benefits')}</h3><p>{t('文献浏览、基本筛选与收藏免费。新账号可试用 Pro 3 天，包含完整周报和专题追踪。', 'Browsing, basic filters and favorites are free. New accounts can try full digests and topic tracking with a 3-day Pro trial.')}</p><Link href="/settings/#account" className={styles.primary}>{t('登录查看权益', 'Sign in to view benefits')}</Link></div>
              : !preview && (failed || isStaticSite) ? <div className={styles.empty} role="alert"><h3>{t('暂时无法确认账号权益', 'Could not confirm your benefits')}</h3><p>{t('权益服务尚未连接或查询失败。这里不会将未知权益与下载额度显示为零。', 'The membership service is unavailable. Unknown benefits and credits are not shown as zero.')}</p><button className={styles.secondary} type="button" onClick={() => setAttempt(value => value + 1)}>{t('重新查询', 'Try again')}</button></div>
              : !preview && (loading || !summary) ? <p role="status" className={styles.muted}>{t('正在查询真实账号权益…', 'Checking your account benefits…')}</p>
              : plan && <>
                <div className={styles.benefitOverview}>
                  <div>
                    <p className={styles.muted}>{t('当前身份', 'Current identity')}</p>
                    <h3>{adminAccess ? t('管理员', 'Administrator') : planName(plan)}</h3>
                    {adminAccess ? <p className={styles.expiry}>{t('长期享有全部 Pro 会员权益', 'Pro benefits without an expiry date')}</p> : <>
                      <p className={styles.expiry}>{preview ? (plan === 'free' ? t('长期免费 · 演示身份', 'Free access · preview identity') : t('示例有效期：从今天起 30 天（非真实生效）', 'Example term: 30 days from today (not activated)')) : summary?.expires_at ? `${t('有效期至', 'Expires')} ${date(summary.expires_at)}` : t('无付费有效期', 'No paid expiry')}</p>
                      {!preview && summary?.trial_expires_at && <p className={styles.muted}>{t('试用截止', 'Trial ends')} {date(summary.trial_expires_at)}</p>}
                    </>}
                  </div>
                </div>
                {(summary || preview) && <section className={styles.creditPanel} aria-labelledby="paper-credits-title">
                  <div className={styles.creditHeader}>
                    <h3 id="paper-credits-title">{t('论文额度', 'Paper credits')}</h3>
                    <a className={styles.secondary} href="#account-deliveries">{t('去选论文', 'Choose papers')}</a>
                  </div>
                  <dl className={styles.creditBalances}>
                    <div><dt>{t('国内', 'Domestic')}</dt><dd>{summary?.domestic_credits ?? 0}<span>{t('篇', 'papers')}</span></dd></div>
                    <div><dt>{t('国外', 'International')}</dt><dd>{summary?.international_credits ?? 0}<span>{t('篇', 'papers')}</span></dd></div>
                    <div><dt>{t('自选', 'Choice')}</dt><dd>{summary?.choice_credits ?? 0}<span>{t('篇', 'papers')}</span></dd></div>
                  </dl>
                </section>}
                <div className={styles.benefitGrid}>
                  <article className={styles.benefit}><h3>{t('文献与个人收藏', 'Papers & favorites')}</h3><p>{t('浏览文献摘要、筛选资料，保存值得继续读的研究。', 'Browse abstracts, filter papers and save research to read later.')}</p><Link href="/browse/" className={styles.textLink}>{t('去浏览文献', 'Browse papers')} →</Link></article>
                  <article className={styles.benefit}><h3>{t('完整与历史周报', 'Full digests & archive')}</h3><p>{plan === 'free' ? t('免费身份可读本期导读；完整内容与历史周报属于 Plus 权益。', 'Read this week’s introduction; full digests and the archive are Plus benefits.') : t('完整阅读每期研究速览，回看历史周报。', 'Read each full digest and explore past editions.')}</p><Link href="/?view=weekly" className={styles.textLink}>{plan === 'free' ? t('查看周报导读', 'See digest introduction') : t('阅读完整周报', 'Read the full digest')} →</Link>{preview && plan === 'free' && previewPlanButton('weekly', t('预览 Plus', 'Preview Plus'))}</article>
                  <article className={styles.benefit}><h3>{t('我的追踪主题', 'My tracked topics')}</h3><p>{plan === 'topic' ? (preview ? t('可持续追踪 3 个主题，按周查看新增资料。', 'Continuously follow 3 topics and see new sources each week.') : `${t('已使用', 'Used')} ${summary?.tracking_count ?? '—'} / ${summary?.tracking_limit ?? '—'} ${t('个主题', 'topics')}`) : t('Pro 可持续追踪 3 个问题；当前身份尚未包含此权益。', 'Pro members can follow 3 questions continuously. This benefit is locked for this identity.')}</p><Link href="/research/" className={styles.textLink}>{plan === 'topic' ? t('选择追踪主题', 'Choose topics') : t('了解主题追踪', 'Explore topic tracking')} →</Link>{preview && plan !== 'topic' && previewPlanButton('topic', t('预览 Pro', 'Preview Pro'))}</article>
                </div>
                <p className={styles.note}>{t('3 天最高档试用不包含论文下载。会员到期后，个人收藏与保存记录仍保留。按篇论文服务不区分会员身份，费用另计。', 'The 3-day Pro trial excludes paper downloads. Favorites and saved records remain after expiry. Per-paper services have the same eligibility for every identity and are billed separately.')}</p>
              </>}
            <TopicTrackingControls />
          </section>
          <section className={styles.section} id="account-deliveries" hidden={activeSection !== 'account-deliveries'} aria-labelledby="deliveries-title">
            <div className={styles.sectionHeading}><div><h2 id="deliveries-title">{t('论文与交付', 'Papers & files')}</h2><p className={styles.muted}>{t('按篇选择原文或中文 Word，在对应申请里查看进度和文件。', 'Choose originals or Chinese Word translations by paper, then follow each request.')}</p></div></div>
            <DocumentServicePanel key={user?.id ?? 'guest'} visible={activeSection === 'account-deliveries'} credits={summary ? { domestic: summary.domestic_credits, international: summary.international_credits } : undefined} onPreviewSubmit={recordPreview} previewHistory={previewHistory} />
          </section>
          <section className={styles.section} id="account-plans" hidden={activeSection !== 'account-plans'} aria-labelledby="plans-title">
            <div className={styles.sectionHeading}><h2 id="plans-title">{t('会员方案', 'Membership plans')}</h2></div>
            <VibePayPanel plan={plan} adminAccess={adminAccess} />
          </section>
          <section className={styles.section} id="account-invite" hidden={activeSection !== 'account-invite'} aria-labelledby="invite-title"><div className={styles.sectionHeading}><h2 id="invite-title">{t('邀请同行', 'Invite a colleague')}</h2><span className={styles.badge}>{!preview && summary?.enabled && summary.referral_enabled ? t('已开放', 'Available') : t('准备中', 'In preparation')}</span></div><p className={styles.muted}>{t('邀请同行注册，符合条件时可获得以下奖励。', 'Invite a colleague to sign up and earn rewards when the conditions below are met.')}</p><ol className={styles.inviteRules}><li>{t('受邀新账号完成邮箱验证并首次真实使用后，邀请人获 3 天 Pro。', 'After a new invitee verifies their email and first uses the service, the inviter gets 3 days of Pro.')}</li><li>{t('受邀账号首次付费后，邀请人再获 1 篇国内或国外自选下载额度。', 'After the invitee’s first payment, the inviter gets 1 domestic or international paper credit.')}</li><li>{t('每位邀请人每月最多奖励 5 位有效受邀人；不重复发奖，自邀无效，不能更换邀请人。', 'At most 5 valid invitees are rewarded each month. Duplicate and self-invites are excluded; the inviter cannot be changed.')}</li></ol>{!preview && summary?.enabled && summary.referral_enabled && summary.referral_code && <div className={styles.referral}><code>{referralLink}</code><button type="button" className={styles.secondary} onClick={async () => { try { await navigator.clipboard.writeText(referralLink); setCopied('yes') } catch { setCopied('no') } }}>{t('复制邀请链接', 'Copy invitation link')}</button>{copied && <p role="status">{copied === 'yes' ? t('已复制邀请链接。', 'Invitation link copied.') : t('复制失败，可选中上方文字手动复制。', 'Copy failed. Select the code above to copy manually.')}</p>}</div>}</section>
        </div>
      </div>
    </main>
  </div>
}

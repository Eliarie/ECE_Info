'use client'

import Link from 'next/link'
import { useEffect, useState, type FormEvent } from 'react'
import { browserClient } from '@/lib/browserClient'
import { PLAN_CATALOG, quotePaperService, formatCny, type MembershipPlan } from '@/lib/commerce'
import { requestMembership, type MembershipSummary } from '@/lib/membershipClient'
import { useAccount } from './AccountProvider'
import { useSitePreferences } from './SitePreferences'
import { usePlanPreview } from './PlanPreviewProvider'
import SiteHeader from './SiteHeader'
import DocumentServicePanel from './DocumentServicePanel'
import TopicTrackingControls from './TopicTrackingControls'
import MembershipPayments from './MembershipPayments'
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
  const [formOpen, setFormOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [doi, setDoi] = useState('')
  const [region, setRegion] = useState<'domestic' | 'international'>('international')
  const [translation, setTranslation] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [counts, setCounts] = useState({ domestic: '1', international: '0', translations: '0' })
  const [quoteCredits, setQuoteCredits] = useState(false)
  const [activeSection, setActiveSection] = useState('account-benefits')
  useEffect(() => {
    const sync = () => {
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
    setSnapshot(null); setFailed(false); setLoading(false); setCopied(null); setQuoteCredits(false)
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
  const formQuote = quotePaperService({ domestic: region === 'domestic' ? 1 : 0, international: region === 'international' ? 1 : 0, translations: translation ? 1 : 0 })
  const countsValid = Object.values(counts).every(value => /^\d+$/.test(value) && Number(value) <= 100) && Number(counts.domestic) + Number(counts.international) <= 100
  const estimate = countsValid ? quotePaperService({ domestic: Number(counts.domestic), international: Number(counts.international), translations: Number(counts.translations),
    domesticCredits: !preview && quoteCredits ? summary?.domestic_credits : 0, internationalCredits: !preview && quoteCredits ? summary?.international_credits : 0 }) : null
  const displayedDeliveries = preview ? [...deliveries, ...samples] : []
  const createPreview = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!preview || !title.trim()) return
    setDeliveries(items => [{ id: `local-${Date.now()}`, title: title.trim(), doi: doi.trim(), region, translation, state: 'checking', cents: formQuote.totalCents, submitted: true }, ...items])
    setTitle(''); setDoi(''); setSubmitted(true); setFormOpen(false)
  }
  const previewPlanButton = (value: MembershipPlan, label: string) => <button type="button" className={styles.secondary} onClick={() => setPlan(value)}>{label}</button>

  return <div className={styles.page}>
    <SiteHeader active="account" />
    <main className={styles.main} id="account-main">
      <header className={styles.intro}>
        <div><h1>{t('个人中心', 'My account')}</h1><p className={styles.identity}>{user?.email ?? t('尚未登录', 'Not signed in')}</p></div>
        <Link className={styles.secondary} href="/settings/#account">{user ? t('管理账号', 'Account settings') : t('登录 / 注册', 'Sign in / Register')}</Link>
      </header>
      {preview && <p className={styles.previewNote}>{t('本地演示 · 权益与交付均为示例，不会收费或改变真实账号。', 'Local preview · example benefits and files, without charges or changes to your account.')}</p>}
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

      <section className={styles.section} id="account-benefits" hidden={activeSection !== 'account-benefits'} aria-labelledby="benefits-title">
        <div className={styles.sectionHeading}><h2 id="benefits-title">{t('我的权益', 'My benefits')}</h2>{preview && <span className={styles.badge}>{t('示例权益', 'Example benefits')}</span>}</div>
        {!preview && !user ? <div className={styles.empty}><h3>{t('从 Free 开始积累', 'Start with a free account')}</h3><p>{t('文献浏览、基本筛选与收藏免费。新用户方案为 3 天 Pro 试用，不包含论文下载；真实试用状态以登录后的查询结果为准。', 'Browsing, basic filters and favorites are free. The new-user offer is a 3-day Pro trial without paper downloads; check your actual status after signing in.')}</p><Link href="/settings/#account" className={styles.primary}>{t('登录查看权益', 'Sign in to view benefits')}</Link></div>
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
              {!adminAccess && <div className={styles.planPrice}>{formatCny(PLAN_CATALOG[plan].monthlyPriceCents)}<span>{plan === 'free' ? t('永久免费', 'Free access') : t('每月 · 首批试行价', 'per month · introductory')}</span></div>}
            </div>
            <div className={styles.benefitGrid}>
              <article className={styles.benefit}><h3>{t('文献与个人收藏', 'Papers & favorites')}</h3><p>{t('浏览文献摘要、筛选资料，保存值得继续读的研究。', 'Browse abstracts, filter papers and save research to read later.')}</p><Link href="/browse/" className={styles.textLink}>{t('去浏览文献', 'Browse papers')} →</Link></article>
              <article className={styles.benefit}><h3>{t('完整与历史周报', 'Full digests & archive')}</h3><p>{plan === 'free' ? t('免费身份可读本期导读；完整内容与历史周报属于 Plus 权益。', 'Read this week’s introduction; full digests and the archive are Plus benefits.') : t('完整阅读每期研究速览，回看历史周报。', 'Read each full digest and explore past editions.')}</p><Link href="/?view=weekly" className={styles.textLink}>{plan === 'free' ? t('查看周报导读', 'See digest introduction') : t('阅读完整周报', 'Read the full digest')} →</Link>{preview && plan === 'free' && previewPlanButton('weekly', t('预览 Plus', 'Preview Plus'))}</article>
              <article className={styles.benefit}><h3>{t('我的追踪主题', 'My tracked topics')}</h3><p>{plan === 'topic' ? (preview ? t('可持续追踪 3 个主题，按周查看新增资料。', 'Continuously follow 3 topics and see new sources each week.') : `${t('已使用', 'Used')} ${summary?.tracking_count ?? '—'} / ${summary?.tracking_limit ?? '—'} ${t('个主题', 'topics')}`) : t('Pro 可持续追踪 3 个问题；当前身份尚未包含此权益。', 'Pro members can follow 3 questions continuously. This benefit is locked for this identity.')}</p><Link href="/research/" className={styles.textLink}>{plan === 'topic' ? t('选择追踪主题', 'Choose topics') : t('了解主题追踪', 'Explore topic tracking')} →</Link>{preview && plan !== 'topic' && previewPlanButton('topic', t('预览 Pro', 'Preview Pro'))}</article>
            </div>
            {!preview && summary && <div className={styles.creditLine}><span>{t('已确认论文额度', 'Confirmed paper credits')}</span><strong>{t('国内', 'Domestic')} {summary.domestic_credits} · {t('国外', 'International')} {summary.international_credits} · {t('自选', 'Choice')} {summary.choice_credits}</strong></div>}
            <p className={styles.note}>{t('3 天最高档试用不包含论文下载。会员到期后，个人收藏与保存记录仍保留。按篇论文服务不区分会员身份，费用另计。', 'The 3-day Pro trial excludes paper downloads. Favorites and saved records remain after expiry. Per-paper services have the same eligibility for every identity and are billed separately.')}</p>
          </>}
        <TopicTrackingControls />
      </section>

      <section className={styles.section} id="account-deliveries" hidden={activeSection !== 'account-deliveries'} aria-labelledby="deliveries-title">
        <div className={styles.sectionHeading}><div><h2 id="deliveries-title">{t('论文与交付', 'Papers & files')}</h2><p className={styles.muted}>{t('申请、进度与文件，放在同一个地方。', 'Requests, progress and delivered files in one place.')}</p></div>{preview ? <button type="button" className={styles.primary} onClick={() => { setFormOpen(value => !value); setSubmitted(false) }} aria-expanded={formOpen} aria-controls="demo-request-form">{formOpen ? t('收起申请', 'Close form') : t('试填论文申请', 'Try a paper request')}</button> : <span className={styles.badge}>{t('按篇服务', 'Per-paper service')}</span>}</div>
        {preview && <p className={styles.note}>{t('示例交付 · 文件为自拟格式演示，不是真实论文或译文。试填申请仅保留在此页，不发送服务端，不扣额度、不收费。', 'Example deliveries · files demonstrate the format and are not real papers or translations. Requests stay on this page; nothing is sent, charged or deducted.')}</p>}
        {submitted && <p role="status" className={styles.notice}>{t('已加入本页演示列表。真实申请尚未提交，离开页面后清除。', 'Added to this page’s preview list. No real request was submitted; it clears when you leave.')}</p>}
        {preview && formOpen && <form id="demo-request-form" className={styles.form} onSubmit={createPreview}><h3>{t('本地演示申请', 'Local demo request')}</h3><label>{t('论文标题', 'Paper title')}<input required maxLength={250} value={title} onChange={event => setTitle(event.target.value)} placeholder={t('填写你想查找的论文标题', 'Enter the paper title')} /></label><label>{t('DOI（选填）', 'DOI (optional)')}<input maxLength={200} value={doi} onChange={event => setDoi(event.target.value)} placeholder="10.xxxx/…" /></label><label>{t('论文来源', 'Paper source')}<select value={region} onChange={event => { setRegion(event.target.value as typeof region); if (event.target.value === 'domestic') setTranslation(false) }}><option value="domestic">{t('国内论文 · ¥0.99', 'Domestic paper · ¥0.99')}</option><option value="international">{t('国外论文 · ¥1.99', 'International paper · ¥1.99')}</option></select></label>{region === 'international' && <label className={styles.checkbox}><input type="checkbox" checked={translation} onChange={event => setTranslation(event.target.checked)} />{t('英文全文译为中文 Word（加 ¥1）', 'English full text to Chinese Word (+¥1)')}</label>}<div className={styles.formFooter}><p>{t('本次示例报价', 'Example quote')} <strong>{formatCny(formQuote.totalCents)}</strong></p><button type="submit" className={styles.primary}>{t('加入演示列表', 'Add to demo list')}</button></div><p className={styles.note}>{t('先核验可读全文，成功交付才收费。此按钮不会创建真实订单。', 'Readable full text must be verified first; only successful delivery is charged. This creates no real order.')}</p></form>}
        {displayedDeliveries.length ? <div className={styles.deliveries}>{displayedDeliveries.map(item => <details className={styles.delivery} key={item.id}><summary><div><span className={styles.badge}>{item.submitted ? t('本页演示申请', 'Local demo request') : t('示例交付', 'Example delivery')}</span><h3>{item.submitted || zh ? item.title : item.state === 'pdf' ? 'PDF delivery format example' : item.state === 'word' ? 'Chinese Word delivery format example' : 'Request progress example'}</h3><p>{item.region === 'domestic' ? t('国内论文', 'Domestic paper') : t('国外论文', 'International paper')}{item.translation ? t(' · 含中文 Word', ' · Chinese Word included') : ''}</p></div><span className={styles.deliveryState}>{item.state === 'checking' ? t('核验中（示例）', 'Checking (example)') : item.state === 'pdf' ? t('PDF 示例可下载', 'PDF sample available') : t('Word 示例可下载', 'Word sample available')}<span className={styles.detailHint}>{t('展开详情', 'View details')} ↓</span></span></summary><div className={styles.deliveryDetail}>{item.doi && <p>DOI: {item.doi}</p>}<ol className={styles.progress}><li>{t('已记录申请（示例）', 'Request recorded (example)')}</li><li>{item.state === 'checking' ? t('正在检查全文可读性（示例）', 'Checking readable full text (example)') : t('文件格式核验完成（示例）', 'File format checked (example)')}</li><li>{item.state === 'checking' ? t('待核验后确认费用；此演示不会继续处理', 'Price confirmation follows checking; this demo does not process requests') : t('可查看与下载自拟示例文件', 'View or download the authored sample file')}</li></ol><p className={styles.note}>{t('示例报价', 'Example quote')} {formatCny(item.cents)} · {t('未收款，未产生真实订单', 'No payment or real order')}</p>{item.state !== 'checking' && <div className={styles.actions}><a className={styles.secondary} href={`${process.env.NEXT_PUBLIC_BASE_PATH || ''}${item.state === 'pdf' ? '/demo/paper-delivery-sample.pdf' : '/demo/paper-translation-sample.docx'}`} download>{item.state === 'pdf' ? t('下载 PDF 示例文件', 'Download sample PDF') : t('下载 Word 示例文件', 'Download sample Word')}</a></div>}</div></details>)}</div> : <DocumentServicePanel />}
        <details className={styles.rules}><summary>{t('查看费用规则与试算', 'Pricing rules & cost estimate')}</summary><p>{t('公开全文与原文链接免费。国内 ¥0.99 / 篇，国外 ¥1.99 / 篇；同一订单付费论文满 2 篇九折，即付原价 90%，整单四舍五入到分。赠送额度抵扣的篇数不计入优惠门槛。', 'Public full text and source links are free. Domestic retrieval is ¥0.99 per paper; international is ¥1.99. At least 2 payable papers in one order receive 10% off, rounded to cents. Credit-covered papers do not count toward the threshold.')}</p><p>{t('英文全文译成可编辑中文 Word，每篇另加 ¥1，不参与九折。AI 翻译不含人工逐句校对；扫描件、长文与复杂公式需先核验。查找失败不扣额度，同一订单重复取文件不重复计费。', 'Editable Chinese Word translation adds ¥1 per English paper, without the multi-paper discount. AI translation excludes human proofreading; scans, long papers and complex formulas need checking. Failed retrievals consume no credits; downloading an order again is not charged.')}</p><div className={styles.quantityGrid}>{([{ key: 'domestic', label: t('国内论文', 'Domestic papers') }, { key: 'international', label: t('国外论文', 'International papers') }, { key: 'translations', label: t('英文译中文 Word', 'Chinese Word translations') }] as const).map(field => <label key={field.key}>{field.label}<input type="number" min="0" max="100" step="1" value={counts[field.key]} onChange={event => setCounts(current => ({ ...current, [field.key]: event.target.value }))} /></label>)}</div>{!preview && summary && <label className={styles.checkbox}><input type="checkbox" checked={quoteCredits} onChange={event => setQuoteCredits(event.target.checked)} />{t('试算时使用已确认的国内 / 国外额度（自选额度不抵扣）', 'Apply confirmed domestic / international credits (choice credits excluded)')}</label>}<div className={styles.quote} aria-live="polite">{estimate ? <><span>{t('论文费用', 'Paper fee')} {formatCny(estimate.subtotalCents)} − {t('多篇优惠', 'discount')} {formatCny(estimate.discountCents)} + Word {formatCny(estimate.translationCents)}</span><strong>{t('预计', 'Estimate')} {formatCny(estimate.totalCents)}</strong></> : <p role="alert">{t('请填写 0–100 的整数，国内和国外合计不超过 100 篇。', 'Enter whole counts from 0–100; combined retrievals must not exceed 100.')}</p>}</div><p className={styles.note}>{t('仅为费用试算，不创建订单或扣款。默认不抵扣未确认的赠送额度。', 'Estimate only. No order or charge. Unconfirmed credits are not applied.')}</p></details>
      </section>

      <section className={styles.section} id="account-plans" hidden={activeSection !== 'account-plans'} aria-labelledby="plans-title"><div className={styles.sectionHeading}><h2 id="plans-title">{t('适合你的阅读节奏', 'Choose your research rhythm')}</h2><span className={styles.muted}>{t('首批用户试行价', 'Introductory pricing')}</span></div><div className={styles.plans}>{(['free', 'weekly', 'topic'] as const).map(value => <article className={styles.plan} key={value} data-current={plan === value || undefined}><div className={styles.sectionHeading}><h3>{planName(value)}</h3>{plan === value && <span className={styles.badge}>{preview ? t('当前演示', 'Previewing') : (adminAccess ? t('已含此权益', 'Included') : t('当前方案', 'Current'))}</span>}</div><p className={styles.price}>{formatCny(PLAN_CATALOG[value].monthlyPriceCents)}<span>{value === 'free' ? t(' / 免费', ' / free') : t(' / 月', ' / month')}</span></p><p>{value === 'free' ? t('文献浏览、基本筛选、个人收藏与公开全文入口。', 'Paper browsing, basic filters, favorites and public full-text links.') : value === 'weekly' ? t('包含免费功能，完整阅读本期和历史周报。', 'Free features plus full current and archived digests.') : t('包含周报权益，持续追踪 3 个自选主题与每周增量。', 'Weekly benefits plus 3 tracked topics and weekly updates.')}</p>{preview && <button type="button" className={styles.secondary} onClick={() => setPlan(value)} disabled={previewPlan === value}>{previewPlan === value ? t('正在体验', 'Previewing') : t('切换体验', 'Preview this identity')}</button>}</article>)}</div><VibePayPanel key={user?.id ?? 'signed-out'} adminAccess={adminAccess} onChanged={() => setAttempt(value => value + 1)} /><MembershipPayments onChanged={() => setAttempt(value => value + 1)} /></section>

      <section className={styles.section} id="account-invite" hidden={activeSection !== 'account-invite'} aria-labelledby="invite-title"><div className={styles.sectionHeading}><h2 id="invite-title">{t('邀请同行', 'Invite a colleague')}</h2><span className={styles.badge}>{!preview && summary?.enabled && summary.referral_enabled ? t('已开放', 'Available') : t('准备中', 'In preparation')}</span></div><p className={styles.muted}>{t('把好用的阅读方式分享给同行。以下奖励须由服务端核验，演示不会发放奖励。', 'Share your reading workflow with a colleague. Rewards require server verification; previews issue no rewards.')}</p><ol className={styles.inviteRules}><li>{t('受邀新账号完成邮箱验证并首次真实使用后，邀请人获 3 天 Pro。', 'After a new invitee verifies their email and first uses the service, the inviter gets 3 days of Pro.')}</li><li>{t('受邀账号首次付费后，邀请人再获 1 篇国内或国外自选下载额度。', 'After the invitee’s first payment, the inviter gets 1 domestic or international paper credit.')}</li><li>{t('每位邀请人每月最多奖励 5 位有效受邀人；不重复发奖，自邀无效，不能更换邀请人。', 'At most 5 valid invitees are rewarded each month. Duplicate and self-invites are excluded; the inviter cannot be changed.')}</li></ol>{!preview && summary?.enabled && summary.referral_enabled && summary.referral_code && <div className={styles.referral}><code>{referralLink}</code><button type="button" className={styles.secondary} onClick={async () => { try { await navigator.clipboard.writeText(referralLink); setCopied('yes') } catch { setCopied('no') } }}>{t('复制邀请链接', 'Copy invitation link')}</button>{copied && <p role="status">{copied === 'yes' ? t('已复制邀请链接。', 'Invitation link copied.') : t('复制失败，可选中上方文字手动复制。', 'Copy failed. Select the code above to copy manually.')}</p>}</div>}</section>
      <footer className={styles.footer}><Link href="/favorites/">{t('查看我的收藏', 'View favorites')} →</Link><Link href="/settings/">{t('偏好设置', 'Preferences')} →</Link></footer>
    </main>
  </div>
}

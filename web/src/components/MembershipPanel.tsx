'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { browserClient } from '@/lib/browserClient'
import { PLAN_CATALOG, quotePaperService, formatCny } from '@/lib/commerce'
import { useAccount } from './AccountProvider'
import { useSitePreferences } from './SitePreferences'
import SiteHeader from './SiteHeader'

type MembershipSummary = {
  enabled: boolean
  paper_service_enabled: boolean
  referral_enabled: boolean
  plan: 'free' | 'weekly' | 'topic'
  expires_at: string | null
  trial_expires_at: string | null
  domestic_credits: number
  international_credits: number
  choice_credits: number
  referral_code: string | null
}
type LoadState = 'loading' | 'ready' | 'error'
const isStaticSite = Boolean(process.env.NEXT_PUBLIC_BASE_PATH)
const primarySite = 'https://ecepaper.siyan.me/membership/'
const isNullableDate = (value: unknown): value is string | null => value === null || (typeof value === 'string' && Number.isFinite(Date.parse(value)))
const isCredit = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0
function readSummary(value: unknown): MembershipSummary {
  const data = value as Partial<MembershipSummary> | null
  if (!data || typeof data.enabled !== 'boolean' || typeof data.paper_service_enabled !== 'boolean'
    || !['free', 'weekly', 'topic'].includes(data.plan ?? '')
    || !isNullableDate(data.expires_at) || !isNullableDate(data.trial_expires_at)
    || !isCredit(data.domestic_credits) || !isCredit(data.international_credits)
    || (data.choice_credits !== undefined && !isCredit(data.choice_credits))) throw new Error('Invalid membership summary')
  return { ...data, referral_enabled: data.referral_enabled === true, choice_credits: data.choice_credits ?? 0,
    referral_code: typeof data.referral_code === 'string' && data.referral_code.trim() ? data.referral_code : null } as MembershipSummary
}

export default function MembershipPanel() {
  const { language } = useSitePreferences()
  const { user } = useAccount()
  const zh = language === 'zh'
  const [accountSummary, setSummary] = useState<MembershipSummary | null>(null)
  const [summaryOwner, setSummaryOwner] = useState<string | null>(null)
  const summary = user && summaryOwner === user.id ? accountSummary : null
  const [loadState, setLoadState] = useState<LoadState>('loading')
  const [attempt, setAttempt] = useState(0)
  const [domestic, setDomestic] = useState('1')
  const [international, setInternational] = useState('0')
  const [translations, setTranslations] = useState('0')
  const [copyState, setCopyState] = useState<'copied' | 'error' | null>(null)
  useEffect(() => {
    document.title = zh ? '会员与论文服务 · 学前教育前沿' : 'Membership and papers · ECE Frontier'
  }, [zh])
  useEffect(() => {
    setSummary(null)
    setSummaryOwner(null)
    if (isStaticSite || !user || !browserClient) return
    const controller = new AbortController()
    let cancelled = false
    const timeout = setTimeout(() => controller.abort(), 12000)
    setLoadState('loading')
    setSummary(null)
    void (async () => {
      try {
        const { data, error } = await browserClient!.auth.getSession()
        if (error || !data.session?.access_token) throw new Error('Session unavailable')
        const response = await fetch('/api/membership/', {
          headers: { Authorization: `Bearer ${data.session.access_token}` }, cache: 'no-store', signal: controller.signal,
        })
        if (!response.ok) throw new Error('Membership unavailable')
        const snapshot = readSummary(await response.json())
        if (!cancelled) { setSummary(snapshot); setSummaryOwner(user.id); setLoadState('ready') }
      } catch {
        if (!cancelled) setLoadState('error')
      } finally { clearTimeout(timeout) }
    })()
    return () => { cancelled = true; clearTimeout(timeout); controller.abort() }
  }, [user, attempt])

  const planName = (plan: MembershipSummary['plan']) => plan === 'topic' ? (zh ? '主题会员' : 'Topic membership') : plan === 'weekly' ? (zh ? '周报会员' : 'Weekly membership') : (zh ? '免费账号' : 'Free account')
  const dateText = (value: string) => new Date(value).toLocaleDateString(zh ? 'zh-CN' : 'en-GB', { year: 'numeric', month: 'short', day: 'numeric' })
  const countIsValid = (value: string) => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) <= 100
  const validCounts = countIsValid(domestic) && countIsValid(international) && countIsValid(translations) && Number(domestic) + Number(international) <= 100
  const quote = validCounts ? quotePaperService({ domestic: Number(domestic), international: Number(international), translations: Number(translations),
    domesticCredits: summary?.domestic_credits ?? 0, internationalCredits: summary?.international_credits ?? 0 }) : null
  const plans = [
    { id: 'free' as const, title: zh ? '免费浏览' : 'Free access', note: zh ? '现在就能用' : 'Available now', features: zh ? ['查看文献摘要与来源', '基本筛选与个人收藏', '打开原始来源和公开全文链接'] : ['Read abstracts and source details', 'Basic filters and personal favorites', 'Open original sources and free full text'] },
    { id: 'weekly' as const, title: zh ? '周报会员' : 'Weekly membership', note: zh ? '准备中' : 'In preparation', features: zh ? ['包含免费浏览的全部功能', '完整周报与历史周报', '按周集中了解研究动态'] : ['Everything in free access', 'Full weekly digests and their archive', 'A weekly view of research updates'] },
    { id: 'topic' as const, title: zh ? '主题会员' : 'Topic membership', note: zh ? '准备中' : 'In preparation', features: zh ? ['包含周报会员权益', '持续追踪 3 个自选主题', '每周查看主题新增资料'] : ['Everything in weekly membership', 'Continuously follow 3 chosen topics', 'Weekly updates for your topics'] },
  ]

  return <div className="membership-page">
    <SiteHeader active="membership" />
    <main className="membership-main" id="membership-main">
      <header className="membership-intro">
        <p className="membership-eyebrow">{zh ? '阅读与研究支持' : 'Support for reading and research'}</p>
        <h1>{zh ? '会员与论文服务' : 'Membership and paper services'}</h1>
        <p className="membership-lead">{zh ? '公开资料免费查阅，需要持续跟进时，再选择适合自己的支持。' : 'Explore public sources for free, with planned options to support ongoing research.'}</p>
        <div className="membership-actions"><Link href="/browse/" className="membership-button">{zh ? '免费浏览文献' : 'Browse papers for free'}</Link><a href="#membership-plans" className="membership-text-link">{zh ? '了解会员方案' : 'Compare plans'}</a></div>
      </header>

      <section className="membership-notice" aria-labelledby="membership-status-title">
        <h2 id="membership-status-title">{zh ? '会员服务准备中' : 'Membership services are in preparation'}</h2>
        <p>{zh ? '会员开通、主题持续追踪与论文交付尚未开放。这里先公开方案和费用规则；现有免费阅读、收藏及原文入口继续可用。' : 'Membership purchases, continuous topic tracking, and paper delivery are not open yet. The plans and pricing below are a preview. Free reading, favorites, and source links remain available.'}</p>
      </section>

      <section className="membership-account membership-section" aria-labelledby="membership-account-title">
        <div className="membership-section-heading"><h2 id="membership-account-title">{zh ? '我的权益' : 'My membership'}</h2>{user && !isStaticSite && <Link href="/settings/#account" className="membership-text-link">{zh ? '账号设置' : 'Account settings'}</Link>}</div>
        {isStaticSite ? <p className="membership-body">{zh ? '备用站展示方案和费用试算。账号权益查询及后续服务请前往主站。' : 'This backup site provides plan information and cost estimates. Visit the main site for account membership and future services.'} <a className="membership-text-link" href={primarySite}>{zh ? '前往主站' : 'Open main site'}</a></p>
          : !user ? <div className="membership-account-empty"><p>{zh ? '登录后可查询账号权益。正式开放后的新用户试用为 3 天主题会员，不含论文下载；试用结束后，收藏与保存记录仍然保留。' : 'Sign in to check your membership. Once launched, new accounts will receive a 3-day topic trial without paper downloads. Favorites and saved records remain after the trial.'}</p><Link href="/settings/#account" className="membership-secondary-button">{zh ? '登录 / 注册' : 'Sign in / Register'}</Link></div>
          : loadState === 'loading' ? <p className="membership-body" role="status">{zh ? '正在查询账号权益…' : 'Checking membership…'}</p>
          : loadState === 'error' || !summary ? <div className="membership-account-empty"><p className="membership-error" role="alert">{zh ? '暂时无法确认账号权益和下载额度。请重试，费用试算暂按未使用赠送额度计算。' : 'Membership and download credits could not be confirmed. Try again. Estimates below do not apply unconfirmed credits.'}</p><button className="membership-secondary-button" type="button" onClick={() => setAttempt(attempt + 1)}>{zh ? '重新查询' : 'Try again'}</button></div>
          : <div className="membership-account-details">
            <dl className="membership-facts"><div><dt>{zh ? '当前方案' : 'Current plan'}</dt><dd>{planName(summary.plan)}</dd></div>
              <div><dt>{zh ? '有效期' : 'Membership expiry'}</dt><dd>{summary.expires_at ? dateText(summary.expires_at) : (zh ? '无付费有效期' : 'No paid expiry')}</dd></div>
              {summary.trial_expires_at && <div><dt>{zh ? '试用截止' : 'Trial expiry'}</dt><dd>{dateText(summary.trial_expires_at)}</dd></div>}
              <div><dt>{zh ? '国内论文额度' : 'Domestic paper credits'}</dt><dd>{summary.domestic_credits} {zh ? '篇' : 'papers'}</dd></div>
              <div><dt>{zh ? '国外论文额度' : 'International paper credits'}</dt><dd>{summary.international_credits} {zh ? '篇' : 'papers'}</dd></div>
              {summary.choice_credits > 0 && <div><dt>{zh ? '待选择下载额度' : 'Unassigned paper credits'}</dt><dd>{summary.choice_credits} {zh ? '篇（国内或国外任选）' : 'papers (domestic or international)'}</dd></div>}
            </dl>
            <p className="membership-note">{zh ? '试用不包含论文下载。到期后，个人收藏与保存记录仍可查看。' : 'Trials do not include paper downloads. Favorites and saved records remain available after expiry.'}</p>
          </div>}
      </section>

      <section id="membership-plans" className="membership-section" aria-labelledby="membership-plans-title">
        <div className="membership-section-heading"><h2 id="membership-plans-title">{zh ? '选择怎样跟进研究' : 'Ways to follow research'}</h2><p>{zh ? '首批用户试行价 · 人民币 / 月' : 'Introductory pricing · CNY / month'}</p></div>
        <div className="membership-plans">{plans.map((plan) => <article key={plan.id} className="membership-plan" aria-labelledby={`plan-${plan.id}`}>
          <div className="membership-plan-heading"><h3 id={`plan-${plan.id}`}>{plan.title}</h3><span className="membership-tag">{plan.note}</span></div>
          <p className="membership-price">{formatCny(PLAN_CATALOG[plan.id].monthlyPriceCents)}<span>{plan.id === 'free' ? (zh ? ' / 长期免费' : ' / free access') : (zh ? ' / 月' : ' / month')}</span></p>
          <ul>{plan.features.map((feature) => <li key={feature}>{feature}</li>)}</ul>
          <p className="membership-plan-footer">{plan.id === 'free' ? (zh ? '公开全文链接不收费。' : 'No fee for links to public full text.') : (zh ? '开放时间与开通方式将在此说明。' : 'Launch details will be announced here.')}</p>
        </article>)}</div>
        <p className="membership-note">{zh ? '付费方案是开放后的权益说明，目前不会限制现有公开周报。AI 综述的使用次数仍在评估，不作无限次承诺。会员价格不含按篇论文服务费。' : 'Paid benefits describe the planned service; existing public digests remain accessible. AI review limits are still being assessed. Membership does not include per-paper service fees.'}</p>
      </section>

      <section className="membership-section membership-paper" aria-labelledby="paper-service-title">
        <div className="membership-section-heading"><h2 id="paper-service-title">{zh ? '论文查找与交付' : 'Paper finding and delivery'}</h2><span className="membership-tag">{zh ? '交付服务准备中' : 'Delivery service in preparation'}</span></div>
        <p className="membership-body">{zh ? '先查公开全文。需要额外查找时，计划在文件找到并核验后，再由你确认费用和付款，文件交付到账号。' : 'Check for free full text first. For additional finding support, the planned flow is to locate and verify a file, ask you to confirm the price and pay, then deliver it to your account.'}</p>
        <ul className="membership-rules"><li>{zh ? '国内论文 ¥0.99 / 篇，国外论文 ¥1.99 / 篇。公开全文与原文链接免费。' : 'Domestic papers: ¥0.99 each. International papers: ¥1.99 each. Public full text and source links are free.'}</li><li>{zh ? '同一订单付费论文满 2 篇九折，即支付原价的 90%；赠送额度抵扣的篇数不计入门槛。' : 'Orders with at least 2 payable papers receive 10% off (pay 90%). Papers covered by credits do not count toward the threshold.'}</li><li>{zh ? '只对成功交付收费；查找失败不扣额度，同一订单重复取文件不重复计费。' : 'Only successful delivery is charged. Failed requests do not consume credits. Re-downloading the same order is not charged again.'}</li></ul>
        <p className="membership-body">{zh ? '英文全文译成可编辑中文 Word，试行每篇加 ¥1，翻译费单独计算、不参与九折，也不由下载额度抵扣。可只翻译已有的英文全文。AI 机器翻译不含人工逐句校对；扫描件、超长文献及复杂表格公式需先检查。' : 'English full text to editable Chinese Word: an introductory ¥1 per paper, billed separately without a multi-paper discount or download-credit deduction. Existing English full text can be translated on its own. AI translation is not human proofreading; scans, long documents and complex layouts need checking first.'}</p>
        <div className="membership-calculator">
          <div className="membership-calculator-inputs"><h3>{zh ? '费用试算' : 'Estimate the cost'}</h3><p id="paper-estimate-help" className="membership-note">{zh ? '只作费用试算，不会扣款。获取论文合计最多 100 篇，英文翻译最多 100 篇，均填写整数。' : 'An estimate only; no payment is taken. Enter whole counts; at most 100 retrievals and 100 translations.'}</p>
            <div className="membership-quantity-fields">{[{ id: 'domestic', value: domestic, set: setDomestic, label: zh ? '国内论文篇数' : 'Domestic papers' }, { id: 'international', value: international, set: setInternational, label: zh ? '国外论文篇数' : 'International papers' }, { id: 'translations', value: translations, set: setTranslations, label: zh ? '英文全文译成中文 Word' : 'English full-text to Chinese Word' }].map((field) => <label key={field.id} htmlFor={`paper-${field.id}`}><span>{field.label}</span><input id={`paper-${field.id}`} type="number" min="0" max="100" step="1" inputMode="numeric" value={field.value} aria-describedby={`paper-estimate-help${!countIsValid(field.value) ? ' paper-estimate-error' : ''}`} aria-invalid={!countIsValid(field.value)} onChange={(event) => field.set(event.target.value)} /></label>)}</div>
            {!validCounts && <p id="paper-estimate-error" role="alert" className="membership-error">{zh ? '每项需为 0–100 的整数，国内和国外获取篇数合计不能超过 100。' : 'Use whole counts from 0 to 100; combined retrievals cannot exceed 100.'}</p>}
          </div>
          <div className="membership-estimate" aria-live="polite" aria-atomic="true">{quote ? <><dl><div><dt>{zh ? '应付篇数原价' : 'Payable papers before discount'}</dt><dd>{formatCny(quote.subtotalCents)}</dd></div><div><dt>{zh ? '多篇优惠' : 'Multi-paper discount'}</dt><dd>−{formatCny(quote.discountCents)}</dd></div><div><dt>{zh ? '中文 Word 翻译附加费' : 'Chinese Word translation'}</dt><dd>{formatCny(quote.translationCents)}</dd></div><div className="membership-estimate-total"><dt>{zh ? '预计费用' : 'Estimated total'}</dt><dd>{formatCny(quote.totalCents)}</dd></div></dl><p className="membership-note">{summary ? (zh ? '已按账号确认的国内、国外赠送额度试算；待选择额度未抵扣。' : 'Applies confirmed domestic and international credits; unassigned credits are excluded.') : (zh ? '未使用赠送额度试算。实际费用在服务开放后确认。' : 'Estimated without download credits. Final fees will be confirmed when the service opens.')}</p></> : <p className="membership-note">{zh ? '修正篇数后显示费用。' : 'Correct the counts to see an estimate.'}</p>}</div>
        </div>
      </section>

      <section className="membership-section membership-payment" aria-labelledby="membership-payment-title"><h2 id="membership-payment-title">{zh ? '付款与文件接收' : 'Payment and receiving files'}</h2><p className="membership-body">{zh ? '计划在文件核验后确认费用，付款完成后到账号的“我的订单”下载原文及中文 Word。付款方式尚未接入，目前不会收款或扣费。' : 'The planned flow is to verify files, confirm the fee, then make the original and translated Word available in your account after payment. Payment is not connected; no money is collected.'}</p><button type="button" className="membership-secondary-button" disabled>{zh ? '支付接入中' : 'Payment coming later'}</button></section>

      <section className="membership-section membership-referral" aria-labelledby="membership-referral-title"><div className="membership-section-heading"><h2 id="membership-referral-title">{zh ? '邀请同行' : 'Invite a colleague'}</h2><span className="membership-tag">{summary?.enabled && summary.referral_enabled ? (zh ? '已开放' : 'Available') : (zh ? '准备中' : 'In preparation')}</span></div>
        <p className="membership-body">{zh ? '计划为有效邀请提供以下奖励，正式开放后由系统核验生效。' : 'The planned rewards below will require server verification after launch.'}</p>
        <ol className="membership-rules"><li>{zh ? '新账号完成邮箱验证并首次真实使用后，邀请人获 3 天主题会员。' : 'After a new account verifies its email and first uses the service, the inviter receives 3 days of topic membership.'}</li><li>{zh ? '受邀账号首次付费后，邀请人再获 1 篇国内或国外自选下载额度。' : 'After the invited account’s first paid order, the inviter receives 1 paper credit, domestic or international.'}</li><li>{zh ? '每位邀请人每月最多奖励 5 位有效受邀人；同一账号不重复发奖，自邀无效。' : 'Rewards are limited to 5 valid invitees per inviter each month. Duplicate or self-invites do not qualify.'}</li></ol>
        {summary?.enabled && summary.referral_enabled && summary.referral_code && <div className="membership-referral-code"><p>{zh ? '你的邀请码' : 'Your referral code'} <code>{summary.referral_code}</code></p><button className="membership-secondary-button" type="button" onClick={async () => { try { await navigator.clipboard.writeText(summary.referral_code!); setCopyState('copied') } catch { setCopyState('error') } }}>{zh ? '复制邀请码' : 'Copy code'}</button>{copyState && <p role="status" className="membership-note">{copyState === 'copied' ? (zh ? '邀请码已复制。' : 'Code copied.') : (zh ? '无法复制，请选中邀请码手动复制。' : 'Could not copy. Select the code and copy it manually.')}</p>}</div>}
      </section>
      <footer className="membership-footer"><Link href="/browse/" className="membership-text-link">{zh ? '继续免费浏览文献' : 'Continue browsing free papers'} <span aria-hidden="true">→</span></Link></footer>
    </main>
  </div>
}

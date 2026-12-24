'use client'

import Link from 'next/link'
import { useState, type FormEvent } from 'react'
import { formatCny, PAPER_PRICES, quotePaperService } from '@/lib/commerce'
import { addPaperDraft, normalizePaper, removePaperDraft, setPaperRegion, setPaperRetrieval, setPaperSelection, setPaperTranslation, type PaperDraft } from '@/lib/paperDrafts'
import type { Region } from '@/lib/types'
import { useSitePreferences } from './SitePreferences'
import styles from './DocumentServicePanel.module.css'

const translationPrice = quotePaperService({ domestic: 0, international: 0, translations: 1 }).totalCents

export default function PaperApplicationList({ drafts, credits, canSubmit, signIn, submitting, onSubmit }: {
  drafts: PaperDraft[]; credits?: { domestic: number; international: number }; canSubmit: boolean; signIn: boolean; submitting: boolean; onSubmit: (useCredit: boolean) => void
}) {
  const { language } = useSitePreferences()
  const t = (cn: string, en: string) => language === 'zh' ? cn : en
  const [entryOpen, setEntryOpen] = useState(false)
  const [entryError, setEntryError] = useState('')
  const [applyCredits, setApplyCredits] = useState(false)
  const canEstimateCredits = !!credits && credits.domestic + credits.international > 0
  const selection = drafts.filter(draft => draft.selected)
  const originals = selection.filter(draft => draft.retrieveOriginal)
  const domestic = originals.filter(draft => draft.region === 'domestic').length
  const { originalCents, translationCents, creditValueCents } = quotePaperService({
    domestic, international: originals.length - domestic, translations: selection.filter(draft => draft.translate).length,
    domesticCredits: applyCredits ? credits?.domestic : 0, internationalCredits: applyCredits ? credits?.international : 0,
  })

  function addManual(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    const input = { title: String(data.get('title') ?? ''), doi: String(data.get('doi') ?? ''), source: String(data.get('source') ?? ''), region: data.get('region') as Region }
    const normalized = normalizePaper(input)
    if ((input.doi.trim() && normalized && !normalized.doi) || (input.source.trim() && normalized && !normalized.source)) {
      setEntryError(t('请核对 DOI 和原文链接。', 'Check the DOI and source URL.'))
      return
    }
    const result = normalized ? addPaperDraft(normalized, true) : 'invalid'
    if (result === 'added') {
      form.reset()
      setEntryError('')
      setEntryOpen(false)
    } else setEntryError(result === 'existing' ? t('这篇论文已在清单中。', 'This paper is already on the list.') : result === 'full' ? t('申请清单已满。', 'The list is full.') : t('请填写完整的论文标题。', 'Enter the complete paper title.'))
  }

  return <section className={styles.application} aria-labelledby="paper-application-title">
    <div className={drafts.length ? styles.heading : styles.applicationStart}>
      <div>
        <h3 id="paper-application-title">{t('待申请论文', 'Pending papers')}</h3>
        <p className={styles.note}>{drafts.length ? t('勾选这次要申请的论文。', 'Select the papers you want to request.') : t('在文章标题旁点加号，先把想申请的论文存到这里。', 'Use the plus beside a paper title to save it here.')}</p>
      </div>
      <div className={styles.actions}>
        <Link className={drafts.length ? styles.button : styles.primary} href="/browse/">{t('从文章库选论文', 'Choose papers from the library')}</Link>
        <button type="button" className={styles.textAction} disabled={submitting} aria-controls="manual-paper-entry" aria-expanded={entryOpen} onClick={() => { setEntryOpen(!entryOpen); setEntryError('') }}>{t('手动添加', 'Add manually')}</button>
      </div>
    </div>
    <form id="manual-paper-entry" className={styles.form} hidden={!entryOpen} onSubmit={addManual}>
      <label>{t('论文标题', 'Paper title')}<input required name="title" minLength={3} maxLength={400} /></label>
      <div className={styles.fields}>
        <label>{t('DOI（选填）', 'DOI (optional)')}<input name="doi" maxLength={200} placeholder="10.1234/example" /></label>
        <label>{t('原文链接（选填）', 'Source URL (optional)')}<input type="url" name="source" maxLength={2000} /></label>
      </div>
      <label>{t('论文来源', 'Paper region')}<select name="region" defaultValue="international"><option value="domestic">{t('国内论文', 'Domestic')}</option><option value="international">{t('国外论文', 'International')}</option></select></label>
      <div className={styles.actions}><button type="submit" className={styles.button} disabled={submitting}>{t('加入申请清单', 'Add to request list')}</button></div>
      {entryError && <p role="alert" className={styles.error}>{entryError}</p>}
    </form>
    {drafts.length > 0 && <div className={styles.quoteLayout}>
      <ul className={styles.drafts}>
        <li className={styles.selectionHeader}>
          <label className={styles.checkbox}><input type="checkbox" checked={selection.length === drafts.length} disabled={submitting} onChange={event => setPaperSelection(null, event.target.checked)} />{t('全选', 'Select all')}</label>
          <span>{t(`已选 ${selection.length} 篇`, `${selection.length} selected`)}</span>
        </li>
        {drafts.map(draft => <li key={draft.key} className={styles.draft}>
          <div className={styles.heading}>
            <h4><label className={styles.checkbox}><input type="checkbox" checked={draft.selected} disabled={submitting} aria-label={`${t('选择', 'Select')} ${draft.title}`} onChange={event => setPaperSelection(draft.key, event.target.checked)} />{draft.title}</label></h4>
            <button type="button" className={styles.textAction} aria-label={`${t('移除', 'Remove')} ${draft.title}`} disabled={submitting} onClick={() => removePaperDraft(draft.key)}>{t('移除', 'Remove')}</button>
          </div>
          <p className={styles.meta}>{t(draft.region === 'domestic' ? '国内论文' : '国外论文', draft.region === 'domestic' ? 'Domestic paper' : 'International paper')}{draft.doi && <span>DOI {draft.doi}</span>}{draft.source && <a className={styles.link} href={draft.source} target="_blank" rel="noopener noreferrer">{t('打开来源', 'Open source')}</a>}</p>
          {draft.selected && <div className={styles.draftService}>
            {draft.retrieveOriginal && <>
              <span>{t('查找原文 PDF', 'Find original PDF')}</span>
              <select aria-label={`${t('论文来源', 'Paper region')} · ${draft.title}`} value={draft.region} disabled={submitting} onChange={event => setPaperRegion(draft.key, event.target.value as Region)}><option value="domestic">{t('国内', 'Domestic')}</option><option value="international">{t('国外', 'International')}</option></select>
              <label className={styles.checkbox}><input type="checkbox" checked={draft.translate} disabled={submitting} aria-label={`${t('英文译中文 Word', 'Chinese Word translation')} · ${draft.title}`} onChange={event => setPaperTranslation(draft.key, event.target.checked)} />{t('加译中文 Word', 'Add Chinese Word translation')}</label>
            </>}
            <label className={styles.checkbox}><input type="checkbox" checked={!draft.retrieveOriginal} disabled={submitting} aria-label={`${t('已有原文，只译中文 Word', 'Translate the original I have')} · ${draft.title}`} onChange={event => setPaperRetrieval(draft.key, !event.target.checked)} />{t('已有原文，只译中文 Word', 'Translate the original I have')}</label>
          </div>}
          {draft.selected && !draft.retrieveOriginal && <p className={styles.note}>{t('提交后可在「我的申请」上传原文 PDF。可读的全文链接也可以。', 'After submitting, upload the original PDF in My requests or supply a readable full-text link.')}</p>}
        </li>)}
      </ul>
      {selection.length > 0 && <div className={styles.quoteSummary}>
        <section className={styles.estimate} aria-labelledby="paper-estimate-title">
          <div><h4 id="paper-estimate-title">{t('预计费用', 'Estimated cost')}</h4><p className={styles.note}>{t('原文', 'Originals')} {formatCny(originalCents)} · {t('翻译', 'Translations')} {formatCny(translationCents)}{creditValueCents > 0 && <> · {t('额度试算', 'Estimated credits')} −{formatCny(creditValueCents)}</>}</p></div>
          <output aria-live="polite" aria-labelledby="paper-estimate-title">{formatCny(originalCents + translationCents - creditValueCents)}</output>
          {canEstimateCredits && originals.length > 0 && <label className={`${styles.checkbox} ${styles.estimateHelp}`}><input type="checkbox" checked={applyCredits} onChange={event => setApplyCredits(event.target.checked)} />{t('使用已确认的原文额度', 'Use confirmed original-paper credits')}</label>}
          <p className={styles.estimateHelp}>{t('公开全文免原文获取费，实际费用以逐篇核验为准。', 'Open-access originals are free. Final costs are confirmed per paper.')}</p>
        </section>
        <div className={styles.submitRow}>
          {canSubmit ? <button className={styles.primary} type="button" onClick={() => onSubmit(applyCredits && canEstimateCredits)} disabled={submitting}>{submitting ? t('正在提交…', 'Submitting…') : t(`提交 ${selection.length} 篇申请`, `Submit ${selection.length} requests`)}</button>
            : signIn && <Link className={styles.primary} href="/settings/?from=papers#account">{t('登录查看服务状态', 'Sign in to check availability')}</Link>}
          <span className={styles.note}>{t('待申请保存在此浏览器。', 'Pending papers are saved in this browser.')}</span>
        </div>
      </div>}
    </div>}
    <details className={styles.pricingRules}>
      <summary>{t('费用与交付规则', 'Pricing and delivery rules')}</summary>
      <ul>
        <li>{t(`国内原文 ${formatCny(PAPER_PRICES.domestic)}/篇，国外原文 ${formatCny(PAPER_PRICES.international)}/篇。公开全文免获取费。`, `Domestic originals ${formatCny(PAPER_PRICES.domestic)} each, international originals ${formatCny(PAPER_PRICES.international)} each. Open-access originals are free.`)}</li>
        <li>{t(`英文全文译为可编辑中文 Word，每篇加 ${formatCny(translationPrice)}。使用 AI 翻译，扫描件和复杂版式需先核验。`, `Editable Chinese Word translation adds ${formatCny(translationPrice)} per English paper. AI translation requires checks for scans and complex layouts.`)}</li>
        <li>{t('清单按篇提交。支持合并结算时，同一订单内两篇及以上需付费获取的论文，原文费用按九折计算。', 'Requests are submitted per paper. Where combined checkout is available, two or more payable originals in one order receive 10% off originals.')}</li>
        <li>{t('同时最多有 3 篇待处理申请。查找失败不收费，重新下载同一文件不重复计费。', 'Up to three requests can be pending. Failed requests are free, and downloading the same file again is not charged.')}</li>
      </ul>
    </details>
  </section>
}

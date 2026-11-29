// 从公开摘要里挑两句：研究了什么（核心）+ 发现了什么（结论），各自截短。
// 用于免费可读的论文卡片：让读者几秒内判断要不要点开原文，不整段贴摘要。

const CLIP = 72

const AIM_ZH = /本研究|本文|该研究|这项研究|研究(考察|探讨|检验|分析|评估|调查)|旨在|我们(考察|探讨|检验|分析|评估|调查)/
const FINDING_ZH = /结果(显示|表明|发现)|研究发现|发现|表明|显示|提示|证实/
const AIM_EN = /\b(this (study|paper|article)|we (examine|investigate|explore|test|analy[sz]e|assess)|aim(s|ed)? to|purpose)\b/i
const FINDING_EN = /\b(results?|findings?|we found|found that|show(ed|s)? that|suggest|indicate|reveal)\b/i

const clip = (text: string) => (text.length > CLIP ? `${text.slice(0, CLIP).replace(/[，,；;、\s]+$/, '')}…` : text)

export function condenseAbstract(abstract: string | null | undefined): { core: string; result: string | null } | null {
  const text = (abstract ?? '').replace(/\s+/g, ' ').trim()
  if (!text) return null
  const language = /[\u4e00-\u9fa5]/.test(text) ? 'zh' : 'en'
  const sentences = (language === 'zh' ? text.split(/(?<=[。！？])/) : text.split(/(?<=[.!?])\s+(?=[A-Z])/))
    .map((s) => s.trim())
    .filter((s) => s.length >= 8)
  if (sentences.length === 0) return { core: clip(text), result: null }
  const aimPattern = language === 'zh' ? AIM_ZH : AIM_EN
  const findingPattern = language === 'zh' ? FINDING_ZH : FINDING_EN
  const aimIndex = sentences.findIndex((s) => aimPattern.test(s))
  const core = sentences[aimIndex >= 0 ? aimIndex : 0]
  const finding = sentences.find((s, i) => i > Math.max(aimIndex, 0) && findingPattern.test(s))
  return { core: clip(core), result: finding ? clip(finding) : null }
}

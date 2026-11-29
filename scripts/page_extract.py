"""从政策/机构网站的详情页中提取发布日期和摘要。

只用纯函数，便于离线测试。抓取逻辑在 fetch_policy.py。

取值顺序依据各类站点的实际页面：
- 国内政务站（TRS/Hanweb/UCAP 等 CMS）普遍带 <meta name="PubDate">、
  <meta name="ArticleTitle">，正文在 .TRS_UEDITOR / #zoom / UCAPCONTENT 等容器里；
  其 description 常是整站简介，不能当摘要。
- 国际机构站（WordPress + Yoast 等）带 og:description 和 JSON-LD datePublished。
"""

from __future__ import annotations

import json
import re
from urllib.parse import urlparse

from bs4 import BeautifulSoup

DATE_META_NAMES = (
    "pubdate", "publishdate", "firstpublishedtime", "article:published_time",
    "og:article:published_time", "dc.date", "dc.date.issued", "date",
    "citation_publication_date",
)

# 国内政务 CMS 常见正文容器，按命中率排序
BODY_SELECTORS = (
    "#UCAP-CONTENT", "ucapcontent", ".trs_editor_view", ".TRS_UEDITOR", ".TRS_Editor",
    "#downloadContent", "#zoomcon", "#zoom", ".pages_content", ".article_content",
    ".article-content", ".xxgk_content", ".content_text", ".zw", ".view", ".article",
    "article .entry-content", ".entry-content", ".wysiwyg", "article",
)

BOILERPLATE_MARKERS = (
    "门户网站", "主办单位", "版权所有", "ICP备", "网站标识码", "公网安备", "承办单位",
    "All rights reserved", "Copyright",
)

DOC_NUMBER_RE = re.compile(r"[一-龥]{1,12}[〔\[［(（]\s*(?:19|20)\d{2}\s*[〕\]］)）]\s*\d{1,4}\s*号")
SALUTATION_RE = re.compile(r"^各[^。]{2,120}[：:]$")
SENTENCE_END_RE = re.compile(r"[。！？；.!?]")
ATTACHMENT_RE = re.compile(r"\.(?:pdf|docx?|xlsx?|wps|ofd|zip|rar)\s*$", re.IGNORECASE)
CJK_GAP_RE = re.compile(r"(?<=[一-龥，。、；：《》（）“”])\s+(?=[一-龥，。、；：《》（）“”])")
# 规范性文件页头的信息栏：「规范性文件统一编号：… 有效性：有效 政策解读：…」
METADATA_LINE_RE = re.compile(r"统一编号|有效性\s*[：:]|索引号\s*[：:]|主题分类\s*[：:]|发布机构\s*[：:]|成文日期\s*[：:]|政策解读\s*[：:]|图解解读\s*[：:]")
MAX_ABSTRACT_CHARS = 320


def normalize_date(raw: str | None) -> str | None:
    """将常见日期格式归一为 YYYY-MM-DD。"""
    if not raw:
        return None
    text = raw.strip()
    m = re.search(r"((?:19|20)\d{2})[./年-](\d{1,2})[./月-](\d{1,2})", text)
    if not m:
        return None
    y, mo, d = (int(x) for x in m.groups())
    if not (1 <= mo <= 12 and 1 <= d <= 31):
        return None
    return f"{y:04d}-{mo:02d}-{d:02d}"


def parse_english_date(raw: str | None) -> str | None:
    """解析 'October 30, 2026' 这类英文日期。"""
    if not raw:
        return None
    months = {m: i for i, m in enumerate(
        ["january", "february", "march", "april", "may", "june", "july",
         "august", "september", "october", "november", "december"], start=1)}
    m = re.search(r"([A-Za-z]+)\.?\s+(\d{1,2}),?\s+((?:19|20)\d{2})", raw)
    if not m:
        return normalize_date(raw)
    name, day, year = m.groups()
    month = months.get(name.lower()) or next(
        (v for k, v in months.items() if k.startswith(name.lower()[:3])), None)
    if not month:
        return None
    return f"{int(year):04d}-{month:02d}-{int(day):02d}"


def clean_text(text: str | None) -> str:
    if not text:
        return ""
    text = text.replace("　", " ").replace("\xa0", " ")
    text = re.sub(r"\s+", " ", text).strip()
    # 政务站正文常被 <span> 切碎，get_text 会在汉字之间留下空格
    return CJK_GAP_RE.sub("", text)


def _meta(soup: BeautifulSoup, *names: str) -> str | None:
    wanted = {n.lower() for n in names}
    for tag in soup.find_all("meta"):
        key = (tag.get("name") or tag.get("property") or tag.get("itemprop") or "").lower()
        if key in wanted and tag.get("content"):
            return tag["content"].strip()
    return None


def _jsonld_values(soup: BeautifulSoup, key: str) -> list[str]:
    values: list[str] = []

    def walk(node):
        if isinstance(node, dict):
            if isinstance(node.get(key), str):
                values.append(node[key])
            for v in node.values():
                walk(v)
        elif isinstance(node, list):
            for v in node:
                walk(v)

    for script in soup.find_all("script", type="application/ld+json"):
        try:
            walk(json.loads(script.string or script.get_text() or ""))
        except (ValueError, TypeError):
            continue
    return values


def extract_published_date(soup: BeautifulSoup, url: str = "") -> str | None:
    for name in DATE_META_NAMES:
        date = normalize_date(_meta(soup, name))
        if date:
            return date
    for value in _jsonld_values(soup, "datePublished"):
        date = normalize_date(value)
        if date:
            return date
    time_tag = soup.find("time", attrs={"datetime": True})
    if time_tag:
        date = normalize_date(time_tag["datetime"])
        if date:
            return date
    # 正文头部常见「发布时间：2026-08-12」「时间：2026-09-02 19:36」
    head_text = clean_text(soup.get_text(" ", strip=True))[:4000]
    m = re.search(r"(?:发布时间|发布日期|成文日期|日期|时间)\s*[:：]\s*((?:19|20)\d{2}[-./年]\d{1,2}[-./月]\d{1,2})", head_text)
    if m:
        return normalize_date(m.group(1))
    # 政务站 URL 常含 t20260701_ 这样的发布日期
    m = re.search(r"/t((?:19|20)\d{2})(\d{2})(\d{2})_", url)
    if m:
        return normalize_date("-".join(m.groups()))
    return None


def is_boilerplate(text: str) -> bool:
    return any(marker in text for marker in BOILERPLATE_MARKERS)


def _paragraphs_of(container) -> list[str]:
    paras = [clean_text(p.get_text(" ", strip=True)) for p in container.find_all(["p", "div"], recursive=True)
             if p.name == "p" or not p.find(["p", "div"])]
    paras = [p for p in paras if p]
    if not paras:
        paras = [clean_text(line) for line in container.get_text("\n", strip=True).split("\n")]
        paras = [p for p in paras if p]
    return paras


def extract_body_paragraphs(soup: BeautifulSoup) -> list[str]:
    for tag in soup(["script", "style", "noscript", "nav", "header", "footer", "form"]):
        tag.decompose()
    for selector in BODY_SELECTORS:
        for container in soup.select(selector):
            paras = _paragraphs_of(container)
            if sum(len(p) for p in paras) >= 40 and not is_boilerplate(" ".join(paras[:3])):
                return paras
    # 回退：哪个父节点下 <p> 文本最多就取哪个
    totals: dict[int, tuple[int, object]] = {}
    for p in soup.find_all("p"):
        parent = p.parent
        text = clean_text(p.get_text(" ", strip=True))
        if not text or is_boilerplate(text):
            continue
        count, _ = totals.get(id(parent), (0, parent))
        totals[id(parent)] = (count + len(text), parent)
    if not totals:
        return []
    _, best = max(totals.values(), key=lambda item: item[0])
    return [p for p in _paragraphs_of(best) if not is_boilerplate(p)]


def _norm_title(text: str) -> str:
    return re.sub(r"[\s《》“”\"'（）()、，,：:·—\-]", "", text or "")


def _trim_doc_number(raw: str) -> str:
    num = re.sub(r"\s+", "", raw)
    # 正则前缀可能吞进标题尾巴：「…的通知教督〔2023〕5号」→「教督〔2023〕5号」
    return re.sub(r"^.*(?:通知|意见|办法|方案|决定|公告|公示|规定|细则|指南|的|》|」)", "", num)


def find_doc_number(paragraphs: list[str], title: str = "", leading_ok: bool = False) -> str | None:
    """只认单独成行的文号，或紧跟在标题后面的文号。

    正文里「各地应按闽财教〔2020〕7号文件…」「根据《…》（教基〔2025〕1号）」这类引用不算。
    leading_ok 用于附件名：「晋教师〔2026〕4号山西省教育厅关于…」。
    """
    title_clean = clean_text(title)
    for p in paragraphs[:8]:
        after_title = False
        if title_clean and p.startswith(title_clean):
            p = p[len(title_clean):].lstrip(" ，,")
            after_title = True
        m = DOC_NUMBER_RE.match(p)
        if not m:
            continue
        standalone = len(p) - m.end() <= 2
        if standalone or after_title or leading_ok:
            num = _trim_doc_number(m.group(0))
            if DOC_NUMBER_RE.fullmatch(num):
                return num
    return None


def summarize_paragraphs(paragraphs: list[str], title: str = "") -> str | None:
    """取正文开头的实质段落作摘要：跳过标题、文号、主送机关、附件和落款。"""
    title_key = _norm_title(title)
    picked: list[str] = []
    total = 0
    title_clean = clean_text(title)
    for p in paragraphs:
        # 正文首段常把标题和文号连在一起：「…的通知教基厅函〔2025〕12号 为做好…」
        after_title = False
        if title_clean and p.startswith(title_clean) and len(p) > len(title_clean) + 8:
            p = p[len(title_clean):].lstrip(" ，,")
            after_title = True
        lead = DOC_NUMBER_RE.match(p)
        # 只去掉紧跟标题的本文文号；「各地应按闽财教〔2020〕7号文件…」是正文引用，保留
        if lead and len(p) > lead.end() + 8 and (after_title or p[lead.end()] in " ，,"):
            p = p[lead.end():].lstrip(" ，,")
        key = _norm_title(p)
        if not key or len(p) < 8:
            continue
        if title_key and (key == title_key or key in title_key or (len(key) > 6 and title_key in key and len(p) < len(title) + 12)):
            continue
        doc_in_p = DOC_NUMBER_RE.search(p)
        if doc_in_p and len(p) - len(doc_in_p.group(0)) <= 2:
            continue
        if SALUTATION_RE.match(p) or p.startswith(("附件", "相关附件", "附：")) or ATTACHMENT_RE.search(p):
            continue
        if re.fullmatch(r"[一-龥（）()]{2,30}(?:厅|部|委员会|局|办公室|办公厅|处|中心|政府)", p):
            continue  # 落款机关
        if normalize_date(p) and len(p) <= 20:
            continue  # 落款日期
        if is_boilerplate(p) or METADATA_LINE_RE.search(p):
            continue
        if not SENTENCE_END_RE.search(p) and len(p) < 40:
            continue  # 小标题、附件名一类的短行
        picked.append(p)
        total += len(p)
        if total >= 120:
            break
    if not picked:
        return None
    text = " ".join(picked)
    if len(text) > MAX_ABSTRACT_CHARS:
        cut = text[:MAX_ABSTRACT_CHARS]
        last = max(cut.rfind("。"), cut.rfind(". "), cut.rfind("；"))
        text = (cut[: last + 1] if last >= 80 else cut.rstrip()) + ("" if last >= 80 else "…")
    return text


def looks_like_byline(text: str | None) -> bool:
    """列表页里被误当摘要的作者名/日期：短、无句读。"""
    if not text:
        return False
    t = clean_text(text)
    return len(t) < 60 and not SENTENCE_END_RE.search(t)


def extract_detail(html: str | bytes, url: str = "", title: str = "") -> dict:
    """返回 {published_at, abstract, doc_number, page_title}；取不到的字段为 None。"""
    soup = BeautifulSoup(html, "html.parser")
    page_title = _meta(soup, "ArticleTitle", "og:title") or (soup.title.get_text(strip=True) if soup.title else None)
    published = extract_published_date(soup, url)
    description = clean_text(_meta(soup, "og:description", "description", "twitter:description"))
    is_chinese_site = urlparse(url).netloc.endswith(".cn") or bool(re.search(r"[一-龥]", title or ""))

    attachment_texts = [clean_text(a.get_text(" ", strip=True)) for a in soup.find_all("a", href=True)
                        if ATTACHMENT_RE.search(a["href"])]
    paragraphs = extract_body_paragraphs(soup)
    # 正文只有 PDF 附件时，文号常写在附件名里：「晋教师〔2026〕4号山西省教育厅关于…」
    doc_number = find_doc_number(paragraphs, title or page_title or "") or find_doc_number(attachment_texts, leading_ok=True)
    body_summary = summarize_paragraphs(paragraphs, title or page_title or "")

    usable_description = (
        description
        and len(description) >= 30
        and not is_boilerplate(description)
        and _norm_title(description) != _norm_title(title or page_title or "")
        and not looks_like_byline(description)
    )
    if is_chinese_site:
        abstract = body_summary or (description if usable_description else None)
    else:
        abstract = (description if usable_description else None) or body_summary
    return {
        "published_at": published,
        "abstract": abstract,
        "doc_number": doc_number,
        "page_title": clean_text(page_title) or None,
    }
